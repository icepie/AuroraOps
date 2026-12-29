import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { FormField, SingleSelect } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Checkbox,
  Icon,
  Input,
  SegmentedControl,
} from '../../components/ui';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';

export interface SoftwareArtifact {
  id: number;
  packageId: number;
  platform: string;
  arch: string;
  version: string;
  filename: string;
  size: number;
  sha256: string;
  installPreset: string;
  installArgs: string;
  createdAt?: string;
}

export interface PlatformScript {
  platform: string;
  arch: string;
  shell: string;
  prepare?: string;
  preInstall?: string;
  script?: string;
  postInstall?: string;
  verify?: string;
  preRemove?: string;
  postRemove?: string;
}

export interface SoftwarePackage {
  id: number;
  name: string;
  version: string;
  category: string;
  description: string;
  iconData?: string;
  platform: string;
  arch: string;
  filename: string;
  size: number;
  sha256: string;
  installPreset: string;
  installArgs: string;
  installScripts?: PlatformScript[];
  artifacts?: SoftwareArtifact[];
  autoInstallOnEnroll: boolean;
  autoInstallOnOnline: boolean;
  createdBy: string;
  createdAt: string;
}

interface PendingArtifact {
  localId: string;
  file?: File;
  serverFilePath?: string;
  filename: string;
  size: number;
  platform: string;
  arch: string;
  version: string;
  installPreset: string;
  installArgs: string;
  inspecting?: boolean;
}

export const SOFTWARE_CATEGORIES = [
  '办公软件',
  '安全防护',
  '开发工具',
  '浏览器与插件',
  '驱动与运行库',
  '系统工具',
  '运维脚本',
  '其他',
] as const;

const PLATFORM_OPTIONS = [
  { value: 'all', label: '全平台' },
  { value: 'windows', label: 'Windows' },
  { value: 'linux', label: 'Linux / 信创' },
  { value: 'macos', label: 'macOS' },
];

const ARCH_OPTIONS = [
  { value: 'all', label: '全架构' },
  { value: 'amd64', label: 'amd64 (x86_64)' },
  { value: 'arm64', label: 'arm64 (aarch64)' },
  { value: 'loong64', label: 'loong64 (龙芯)' },
  { value: '386', label: '386 (x86)' },
];

const PRESET_OPTIONS = [
  { value: 'exe_nsis', label: 'Windows EXE (NSIS /S)' },
  { value: 'exe_inno', label: 'Windows EXE (Inno /VERYSILENT)' },
  { value: 'msi', label: 'Windows MSI (/qn /norestart)' },
  { value: 'deb', label: 'Linux DEB (dpkg -i)' },
  { value: 'rpm', label: 'Linux RPM (rpm -Uvh)' },
  { value: 'shell', label: 'Shell 脚本 (bash)' },
  { value: 'custom', label: '自定义命令 / 纯脚本' },
];

const SHELL_OPTIONS = [
  { value: 'bash', label: 'bash' },
  { value: 'sh', label: 'sh' },
  { value: 'powershell', label: 'PowerShell' },
];

function formatSize(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

export function SoftwareEditorDialog({
  token,
  editing,
  onClose,
  onSaved,
}: {
  token: string;
  editing?: SoftwarePackage | null;
  onClose(): void;
  onSaved(pkg: SoftwarePackage): void;
}) {
  const isEdit = Boolean(editing);
  const [activeTab, setActiveTab] = useState<'app' | 'artifacts' | 'scripts'>('app');

  // App-level metadata
  const [name, setName] = useState(editing?.name ?? '');
  const [version, setVersion] = useState(editing?.version ?? '');
  const [category, setCategory] = useState(editing?.category || '系统工具');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [iconData, setIconData] = useState(editing?.iconData ?? '');
  const [autoInstallOnEnroll, setAutoInstallOnEnroll] = useState(
    Boolean(editing?.autoInstallOnEnroll),
  );
  const [autoInstallOnOnline, setAutoInstallOnOnline] = useState(
    Boolean(editing?.autoInstallOnOnline),
  );

  // 1:N Artifacts (existing in edit mode + pending in create mode)
  const [artifacts, setArtifacts] = useState<SoftwareArtifact[]>(editing?.artifacts ?? []);
  const [pendingArtifacts, setPendingArtifacts] = useState<PendingArtifact[]>([]);
  const [uploadingArt, setUploadingArt] = useState(false);
  const [artServerPickerOpen, setArtServerPickerOpen] = useState(false);
  const [reinspecting, setReinspecting] = useState(false);

  // PKGBUILD Lifecycle Scripts
  const [scripts, setScripts] = useState<PlatformScript[]>(editing?.installScripts ?? []);

  const iconInputRef = useRef<HTMLInputElement>(null);
  const artUploadRef = useRef<HTMLInputElement>(null);

  const inspectAndStageLocalFiles = async (files: File[]) => {
    for (const f of files) {
      if (isEdit && editing) {
        await uploadArtifactImmediate(f);
        continue;
      }
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const initial: PendingArtifact = {
        localId,
        file: f,
        filename: f.name,
        size: f.size,
        platform: 'all',
        arch: 'all',
        version: '',
        installPreset: 'custom',
        installArgs: '',
        inspecting: true,
      };
      setPendingArtifacts((prev) => [...prev, initial]);

      try {
        const form = new FormData();
        form.set('file', f);
        const res = await fetch('/admin/opsSoftware/inspect', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
          credentials: 'same-origin',
        });
        const json = (await res.json()) as {
          code: number;
          data?: {
            name?: string;
            version?: string;
            platform?: string;
            arch?: string;
            installPreset?: string;
            category?: string;
            description?: string;
            iconData?: string;
          };
        };
        if (res.ok && json.code === 0 && json.data) {
          const d = json.data;
          setPendingArtifacts((prev) =>
            prev.map((item) =>
              item.localId === localId
                ? {
                    ...item,
                    platform: d.platform || item.platform,
                    arch: d.arch || item.arch,
                    version: d.version || item.version,
                    installPreset: d.installPreset || item.installPreset,
                    inspecting: false,
                  }
                : item,
            ),
          );
          if (d.name) setName((cur) => cur || d.name || '');
          if (d.version) setVersion((cur) => cur || d.version || '');
          if (d.category) setCategory((cur) => (cur === '系统工具' && d.category ? d.category : cur));
          if (d.description) setDescription((cur) => cur || d.description || '');
          if (d.iconData) setIconData((cur) => cur || d.iconData || '');
        } else {
          setPendingArtifacts((prev) =>
            prev.map((item) => (item.localId === localId ? { ...item, inspecting: false } : item)),
          );
        }
      } catch {
        setPendingArtifacts((prev) =>
          prev.map((item) => (item.localId === localId ? { ...item, inspecting: false } : item)),
        );
      }
    }
  };

  const archiveToServerSoftwareDir = async (f: File) => {
    try {
      const sf = new FormData();
      sf.set('path', '软件');
      sf.set('file', f);
      await fetch('/admin/serverFiles/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: sf,
        credentials: 'same-origin',
      });
    } catch {
      // Best-effort sync to Server Files "软件/" directory
    }
  };

  const uploadArtifactImmediate = async (f: File) => {
    if (!editing) return;
    setUploadingArt(true);
    try {
      const form = new FormData();
      form.set('file', f);
      const res = await fetch(`/admin/opsSoftware/packages/${editing.id}/artifacts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as { code: number; message?: string; data?: SoftwareArtifact };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '添加安装包失败');
      }
      void archiveToServerSoftwareDir(f);
      setArtifacts((prev) => [...prev, json.data!]);
      appToast.success(`已挂载安装包 ${json.data.filename} 并归档至服务端「软件/」目录`);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '添加安装包失败');
    } finally {
      setUploadingArt(false);
    }
  };

  const addArtifactFromServer = async (entry: { path: string; name: string; size: number }) => {
    setArtServerPickerOpen(false);
    if (isEdit && editing) {
      setUploadingArt(true);
      try {
        const art = await createApiClient(window.location.href)<SoftwareArtifact>(
          `/opsSoftware/packages/${editing.id}/artifacts/from-server-file`,
          { method: 'POST', token, body: { serverFilePath: entry.path } },
        );
        setArtifacts((prev) => [...prev, art]);
        appToast.success(`已挂载 ${art.filename} (${art.platform}/${art.arch})`);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '挂载安装包失败');
      } finally {
        setUploadingArt(false);
      }
      return;
    }

    // Create mode: stage server file path (server will auto-inspect when saving)
    const lower = entry.name.toLowerCase();
    const guessedPlat = lower.endsWith('.deb') || lower.endsWith('.rpm') || lower.endsWith('.sh')
      ? 'linux'
      : lower.endsWith('.exe') || lower.endsWith('.msi')
        ? 'windows'
        : 'all';
    const guessedArch = lower.includes('arm64') || lower.includes('aarch64')
      ? 'arm64'
      : lower.includes('amd64') || lower.includes('x86_64') || lower.includes('x64')
        ? 'amd64'
        : lower.includes('loong')
          ? 'loong64'
          : 'all';
    const guessedPreset = lower.endsWith('.deb')
      ? 'deb'
      : lower.endsWith('.rpm')
        ? 'rpm'
        : lower.endsWith('.msi')
          ? 'msi'
          : lower.endsWith('.exe')
            ? 'exe_nsis'
            : 'custom';
    setPendingArtifacts((prev) => [
      ...prev,
      {
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        serverFilePath: entry.path,
        filename: entry.name,
        size: entry.size,
        platform: guessedPlat,
        arch: guessedArch,
        version: '',
        installPreset: guessedPreset,
        installArgs: '',
      },
    ]);
    if (!name.trim()) {
      setName(entry.name.replace(/\.[^.]+$/, ''));
    }
  };

  const removeArtifactImmediate = async (artifactId: number) => {
    if (!editing) return;
    try {
      await createApiClient(window.location.href)(
        `/opsSoftware/packages/${editing.id}/artifacts/${artifactId}/delete`,
        { method: 'POST', token },
      );
      setArtifacts((prev) => prev.filter((a) => a.id !== artifactId));
      appToast.success('已移除该安装包');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '移除安装包失败');
    }
  };

  const reinspectExisting = async () => {
    if (!editing) return;
    setReinspecting(true);
    try {
      const updated = await createApiClient(window.location.href)<SoftwarePackage>(
        `/opsSoftware/packages/${editing.id}/reinspect`,
        { method: 'POST', token },
      );
      if (updated.name) setName(updated.name);
      if (updated.version) setVersion(updated.version);
      if (updated.category) setCategory(updated.category);
      if (updated.description) setDescription(updated.description);
      if (updated.iconData) setIconData(updated.iconData);
      appToast.success('已重新解析应用信息与图标');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '重新解析失败');
    } finally {
      setReinspecting(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanScripts = scripts
        .map((s) => ({
          platform: s.platform || 'all',
          arch: s.arch || 'all',
          shell: s.shell || 'bash',
          prepare: (s.prepare ?? '').trim(),
          preInstall: (s.preInstall ?? '').trim(),
          script: (s.script ?? '').trim(),
          postInstall: (s.postInstall ?? '').trim(),
          verify: (s.verify ?? '').trim(),
          preRemove: (s.preRemove ?? '').trim(),
          postRemove: (s.postRemove ?? '').trim(),
        }))
        .filter(
          (s) =>
            s.prepare ||
            s.preInstall ||
            s.script ||
            s.postInstall ||
            s.verify ||
            s.preRemove ||
            s.postRemove,
        );

      if (isEdit && editing) {
        return createApiClient(window.location.href)<SoftwarePackage>(
          `/opsSoftware/packages/${editing.id}/edit`,
          {
            method: 'POST',
            token,
            body: {
              name: name.trim(),
              version: version.trim(),
              category,
              description: description.trim(),
              iconData,
              platform: editing.platform || 'all',
              arch: editing.arch || 'all',
              installPreset: editing.installPreset || 'custom',
              installArgs: editing.installArgs || '',
              installScripts: cleanScripts,
              autoInstallOnEnroll,
              autoInstallOnOnline,
            },
          },
        );
      }

      if (pendingArtifacts.length === 0 && cleanScripts.length === 0) {
        throw new Error('请至少添加一个安装包，或在「生命周期脚本」中配置纯脚本');
      }

      // 1. Create parent App (using first local file if present, otherwise script-only/metadata shell)
      const [firstLocal, ...restLocalOrServer] = pendingArtifacts;
      const form = new FormData();
      let attachedFirst = false;
      if (firstLocal?.file) {
        form.set('file', firstLocal.file);
        form.set('platform', firstLocal.platform);
        form.set('arch', firstLocal.arch);
        form.set('installPreset', firstLocal.installPreset);
        form.set('installArgs', firstLocal.installArgs);
        attachedFirst = true;
      } else {
        form.set('platform', 'all');
        form.set('arch', 'all');
        form.set('installPreset', 'custom');
      }
      form.set('name', name.trim() || firstLocal?.filename || '未命名应用');
      form.set('version', version.trim() || firstLocal?.version || '');
      form.set('category', category);
      form.set('description', description.trim());
      if (iconData) form.set('iconData', iconData);
      if (cleanScripts.length > 0) {
        form.set('installScripts', JSON.stringify(cleanScripts));
      }
      form.set('autoInstallOnEnroll', String(autoInstallOnEnroll));
      form.set('autoInstallOnOnline', String(autoInstallOnOnline));

      const createRes = await fetch('/admin/opsSoftware/packages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const createJson = (await createRes.json()) as {
        code: number;
        message?: string;
        data?: SoftwarePackage;
      };
      if (!createRes.ok || createJson.code !== 0 || !createJson.data) {
        throw new Error(createJson.message || '创建应用失败');
      }
      const created = createJson.data;
      if (attachedFirst && firstLocal?.file) {
        void archiveToServerSoftwareDir(firstLocal.file);
      }

      // 2. Attach remaining artifacts (or all server-file artifacts)
      const toAttach = attachedFirst ? restLocalOrServer : pendingArtifacts;
      for (const art of toAttach) {
        if (art.file) {
          void archiveToServerSoftwareDir(art.file);
          const af = new FormData();
          af.set('file', art.file);
          af.set('platform', art.platform);
          af.set('arch', art.arch);
          af.set('version', art.version);
          af.set('installPreset', art.installPreset);
          af.set('installArgs', art.installArgs);
          await fetch(`/admin/opsSoftware/packages/${created.id}/artifacts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: af,
            credentials: 'same-origin',
          });
        } else if (art.serverFilePath) {
          await createApiClient(window.location.href)(
            `/opsSoftware/packages/${created.id}/artifacts/from-server-file`,
            {
              method: 'POST',
              token,
              body: {
                serverFilePath: art.serverFilePath,
                platform: art.platform,
                arch: art.arch,
                version: art.version,
                installPreset: art.installPreset,
                installArgs: art.installArgs,
              },
            },
          );
        }
      }
      return created;
    },
    onSuccess: (pkg) => {
      appToast.success(isEdit ? `已更新应用「${pkg.name}」` : `已入库应用「${pkg.name}」`);
      onSaved(pkg);
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存失败');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!saveMutation.isPending) saveMutation.mutate();
  };

  const totalArtifactCount = isEdit ? artifacts.length : pendingArtifacts.length;

  return (
    <AdminDialog
      title={isEdit ? `管理应用：${editing?.name}` : '新建应用与安装包'}
      caption="应用作为商店展示单元，可挂载多个不同系统/架构的安装包；下发时自动按目标设备匹配。"
      wide
      onClose={onClose}
      pending={saveMutation.isPending}
    >
      <form className="admin-editor space-y-4 px-5 py-4" onSubmit={handleSubmit}>
        {/* Top Tab Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam pb-3">
          <SegmentedControl<'app' | 'artifacts' | 'scripts'>
            ariaLabel="应用配置分区"
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { value: 'app', label: '1. 应用信息' },
              { value: 'artifacts', label: `2. 安装包 (${totalArtifactCount})` },
              { value: 'scripts', label: `3. 生命周期脚本 (${scripts.length})` },
            ]}
          />
          {!isEdit && totalArtifactCount === 0 && activeTab === 'app' && (
            <Button kind="secondary" type="button" onClick={() => setActiveTab('artifacts')}>
              <Icon name="plus" size={13} />
              <span>去添加安装包</span>
            </Button>
          )}
        </div>

        {/* TAB 1: App Metadata */}
        {activeTab === 'app' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3.5 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
              <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border-seam bg-card shadow-xs">
                {iconData ? (
                  <img src={iconData} alt="应用图标" className="size-full object-contain p-1.5" />
                ) : (
                  <Icon name="file" size={24} className="text-muted-foreground" />
                )}
              </div>
              <div className="min-w-0 flex-1 text-xs">
                <p className="font-semibold text-foreground">应用图标</p>
                <p className="mt-0.5 text-muted-foreground">
                  在「安装包」页上传 .deb / .rpm / .exe 时自动提取图标，也可手动上传 PNG / SVG。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {isEdit && editing && (editing.size > 0 || artifacts.length > 0) && (
                  <Button
                    kind="secondary"
                    type="button"
                    disabled={reinspecting}
                    onClick={() => void reinspectExisting()}
                  >
                    <Icon name="refresh" size={13} />
                    <span>{reinspecting ? '解析中…' : '重新解析'}</span>
                  </Button>
                )}
                <Button kind="secondary" type="button" onClick={() => iconInputRef.current?.click()}>
                  上传图标
                </Button>
                {iconData && (
                  <Button kind="quiet" type="button" onClick={() => setIconData('')}>
                    清除
                  </Button>
                )}
              </div>
              <input
                ref={iconInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > 256 * 1024) {
                    appToast.error('图标文件不能超过 256 KiB');
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === 'string') setIconData(reader.result);
                  };
                  reader.readAsDataURL(f);
                  e.currentTarget.value = '';
                }}
              />
            </div>

            <div className="grid gap-3.5 sm:grid-cols-3">
              <FormField label="应用名称" htmlFor="sw-name" required className="sm:col-span-2">
                <Input
                  id="sw-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：QQ / WPS Office / 向日葵"
                  required
                />
              </FormField>
              <FormField label="展示版本号" htmlFor="sw-ver">
                <Input
                  id="sw-ver"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder="例如：3.2.36"
                />
              </FormField>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <SingleSelect
                id="sw-cat"
                label="应用分类"
                value={category}
                options={SOFTWARE_CATEGORIES.map((c) => ({ value: c, label: c }))}
                onValueChange={(v) => setCategory(String(v))}
              />
              <FormField label="应用简介" htmlFor="sw-desc">
                <Input
                  id="sw-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简要说明软件用途或部署注意事项"
                />
              </FormField>
            </div>

            <div className="space-y-2 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
              <p className="text-xs font-medium text-foreground">自动安装策略（仅对有匹配安装包/脚本的设备生效）</p>
              <div className="flex flex-wrap gap-6 pt-1 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={autoInstallOnEnroll}
                    onCheckedChange={(v) => setAutoInstallOnEnroll(Boolean(v))}
                  />
                  <span>设备首次注册后自动安装</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={autoInstallOnOnline}
                    onCheckedChange={(v) => setAutoInstallOnOnline(Boolean(v))}
                  />
                  <span>设备上线后自动补装（已成功设备自动去重）</span>
                </label>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Multi-Platform / Multi-Arch Artifacts */}
        {activeTab === 'artifacts' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-seam bg-surface-recessed p-3">
              <div className="text-xs">
                <p className="font-medium text-foreground">安装包列表（每个包独立绑定系统、架构与安装参数）</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  支持一次选择多个 .deb / .rpm / .exe / .msi 上传，自动解析架构与版本。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={artUploadRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void inspectAndStageLocalFiles(files);
                    e.currentTarget.value = '';
                  }}
                />
                <Button
                  kind="secondary"
                  type="button"
                  disabled={uploadingArt}
                  onClick={() => setArtServerPickerOpen(true)}
                >
                  <Icon name="folder" size={13} />
                  <span>从服务端文件添加</span>
                </Button>
                <Button
                  kind="primary"
                  type="button"
                  disabled={uploadingArt}
                  onClick={() => artUploadRef.current?.click()}
                >
                  <Icon name="plus" size={13} />
                  <span>{uploadingArt ? '上传中…' : '上传安装包'}</span>
                </Button>
              </div>
            </div>

            {isEdit ? (
              artifacts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border-strong py-8 text-center text-xs text-muted-foreground">
                  当前应用暂无安装包，点击右上角「上传安装包」或「从服务端文件添加」挂载。
                </div>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {artifacts.map((art) => (
                    <div
                      key={art.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam bg-card px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge pill tone="info">{art.platform}/{art.arch}</Badge>
                          {art.version && <Badge pill tone="neutral">v{art.version}</Badge>}
                          <Badge pill tone="neutral">{art.installPreset}</Badge>
                          <span className="truncate font-mono text-[11px] text-foreground">{art.filename}</span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          大小：{formatSize(art.size)}
                          {art.installArgs ? ` · 参数：${art.installArgs}` : ''}
                        </p>
                      </div>
                      <Button
                        kind="quiet"
                        type="button"
                        className="h-7 px-2 text-xs text-destructive"
                        onClick={() => void removeArtifactImmediate(art.id)}
                      >
                        <Icon name="delete" size={12} />
                        <span>移除</span>
                      </Button>
                    </div>
                  ))}
                </div>
              )
            ) : pendingArtifacts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-strong py-8 text-center text-xs text-muted-foreground">
                暂无待入库安装包，点击右上角「上传安装包」可一次选中多个系统/架构的包（如 arm64 + amd64）。
              </div>
            ) : (
              <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                {pendingArtifacts.map((art) => (
                  <div
                    key={art.localId}
                    className="space-y-2 rounded-lg border border-border-seam bg-card p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge pill tone={art.inspecting ? 'warning' : 'info'}>
                          {art.inspecting ? '识别中…' : `${art.platform}/${art.arch}`}
                        </Badge>
                        <span className="truncate font-mono text-[11px] font-medium text-foreground">
                          {art.filename}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {formatSize(art.size)}
                        </span>
                      </div>
                      <Button
                        kind="quiet"
                        type="button"
                        className="h-6 px-2 text-xs text-destructive"
                        onClick={() =>
                          setPendingArtifacts((prev) => prev.filter((x) => x.localId !== art.localId))
                        }
                      >
                        移除
                      </Button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-4">
                      <SingleSelect
                        id={`art-plat-${art.localId}`}
                        label="系统"
                        value={art.platform}
                        options={PLATFORM_OPTIONS}
                        onValueChange={(v) =>
                          setPendingArtifacts((prev) =>
                            prev.map((x) => (x.localId === art.localId ? { ...x, platform: String(v) } : x)),
                          )
                        }
                      />
                      <SingleSelect
                        id={`art-arch-${art.localId}`}
                        label="架构"
                        value={art.arch}
                        options={ARCH_OPTIONS}
                        onValueChange={(v) =>
                          setPendingArtifacts((prev) =>
                            prev.map((x) => (x.localId === art.localId ? { ...x, arch: String(v) } : x)),
                          )
                        }
                      />
                      <SingleSelect
                        id={`art-preset-${art.localId}`}
                        label="安装方式"
                        value={art.installPreset}
                        options={PRESET_OPTIONS}
                        onValueChange={(v) =>
                          setPendingArtifacts((prev) =>
                            prev.map((x) =>
                              x.localId === art.localId ? { ...x, installPreset: String(v) } : x,
                            ),
                          )
                        }
                      />
                      <FormField label="静默参数" htmlFor={`art-args-${art.localId}`}>
                        <Input
                          id={`art-args-${art.localId}`}
                          value={art.installArgs}
                          onChange={(e) =>
                            setPendingArtifacts((prev) =>
                              prev.map((x) =>
                                x.localId === art.localId ? { ...x, installArgs: e.target.value } : x,
                              ),
                            )
                          }
                          placeholder="留空用默认"
                        />
                      </FormField>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: PKGBUILD Lifecycle Scripts */}
        {activeTab === 'scripts' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-seam bg-surface-recessed p-3 text-xs">
              <div>
                <p className="font-medium text-foreground">分系统 / 架构自定义脚本（PKGBUILD 生命周期）</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  按设备系统与架构自动匹配；可用 {'{file}'} 引用已校验 SHA-256 的安装包路径。
                </p>
              </div>
              <Button
                kind="secondary"
                type="button"
                onClick={() =>
                  setScripts((prev) => [
                    ...prev,
                    { platform: 'linux', arch: 'all', shell: 'bash', script: '' },
                  ])
                }
              >
                <Icon name="plus" size={12} />
                <span>添加脚本</span>
              </Button>
            </div>

            {scripts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-strong py-8 text-center text-xs text-muted-foreground">
                暂无自定义脚本（默认按每个安装包的预设方式静默安装）。
              </div>
            ) : (
              <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
                {scripts.map((sc, idx) => (
                  <div key={idx} className="space-y-2 rounded-lg border border-border-seam bg-card p-3">
                    <div className="grid gap-2 sm:grid-cols-3">
                      <SingleSelect
                        id={`sc-plat-${idx}`}
                        label="系统"
                        value={sc.platform}
                        options={PLATFORM_OPTIONS}
                        onValueChange={(v) =>
                          setScripts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, platform: String(v) } : item)),
                          )
                        }
                      />
                      <SingleSelect
                        id={`sc-arch-${idx}`}
                        label="架构"
                        value={sc.arch}
                        options={ARCH_OPTIONS}
                        onValueChange={(v) =>
                          setScripts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, arch: String(v) } : item)),
                          )
                        }
                      />
                      <SingleSelect
                        id={`sc-shell-${idx}`}
                        label="解释器"
                        value={sc.shell}
                        options={SHELL_OPTIONS}
                        onValueChange={(v) =>
                          setScripts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, shell: String(v) } : item)),
                          )
                        }
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">pre_install() · 安装前</label>
                        <textarea
                          rows={2}
                          value={sc.preInstall ?? ''}
                          onChange={(e) =>
                            setScripts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, preInstall: e.target.value } : item)),
                            )
                          }
                          placeholder="安装前清理或检查环境"
                          className="w-full rounded-md border border-border-seam bg-background px-2 py-1 font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">install() · 主安装步骤</label>
                        <textarea
                          rows={2}
                          value={sc.script ?? ''}
                          onChange={(e) =>
                            setScripts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, script: e.target.value } : item)),
                            )
                          }
                          placeholder="例如：dpkg -i {file} && apt-get -f install -y"
                          className="w-full rounded-md border border-border-seam bg-background px-2 py-1 font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">post_install() · 安装后</label>
                        <textarea
                          rows={2}
                          value={sc.postInstall ?? ''}
                          onChange={(e) =>
                            setScripts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, postInstall: e.target.value } : item)),
                            )
                          }
                          placeholder="配置快捷方式或启动服务"
                          className="w-full rounded-md border border-border-seam bg-background px-2 py-1 font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-muted-foreground">check() · 安装校验</label>
                        <textarea
                          rows={2}
                          value={sc.verify ?? ''}
                          onChange={(e) =>
                            setScripts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, verify: e.target.value } : item)),
                            )
                          }
                          placeholder="非 0 退出码视为安装失败"
                          className="w-full rounded-md border border-border-seam bg-background px-2 py-1 font-mono text-[11px]"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        kind="quiet"
                        className="h-6 px-2 text-xs text-destructive"
                        onClick={() => setScripts((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        移除该脚本
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <FormActions
          saving={saveMutation.isPending}
          cancel={onClose}
          text={isEdit ? '保存应用修改' : '确认入库'}
          disabled={!name.trim() && pendingArtifacts.length === 0}
        />
      </form>

      {artServerPickerOpen && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库挂载安装包"
          initialPath="软件"
          onClose={() => setArtServerPickerOpen(false)}
          onSelect={(entry) => void addArtifactFromServer(entry)}
        />
      )}
    </AdminDialog>
  );
}
