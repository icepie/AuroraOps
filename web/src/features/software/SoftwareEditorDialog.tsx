import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { FormField, SingleSelect } from '../../components/patterns';
import { appToast, Badge, Button, Checkbox, FilePicker, Icon, Input } from '../../components/ui';
import { AdminDialog, FormActions } from '../admin/AdminDialog';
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
  const [file, setFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);

  const [name, setName] = useState(editing?.name ?? '');
  const [version, setVersion] = useState(editing?.version ?? '');
  const [category, setCategory] = useState(editing?.category || '系统工具');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [iconData, setIconData] = useState(editing?.iconData ?? '');
  const [platform, setPlatform] = useState(editing?.platform || 'all');
  const [arch, setArch] = useState(editing?.arch || 'all');
  const [installPreset, setInstallPreset] = useState(editing?.installPreset || 'custom');
  const [installArgs, setInstallArgs] = useState(editing?.installArgs ?? '');
  const [autoInstallOnEnroll, setAutoInstallOnEnroll] = useState(
    Boolean(editing?.autoInstallOnEnroll),
  );
  const [autoInstallOnOnline, setAutoInstallOnOnline] = useState(
    Boolean(editing?.autoInstallOnOnline),
  );
  const [scripts, setScripts] = useState<PlatformScript[]>(editing?.installScripts ?? []);
  const [artifacts, setArtifacts] = useState<SoftwareArtifact[]>(editing?.artifacts ?? []);
  const [uploadingArt, setUploadingArt] = useState(false);
  const [artServerPickerOpen, setArtServerPickerOpen] = useState(false);
  const [reinspecting, setReinspecting] = useState(false);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const artUploadRef = useRef<HTMLInputElement>(null);

  const uploadArtifactFile = async (f: File) => {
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
      setArtifacts((prev) => [...prev, json.data!]);
      appToast.success(`已添加安装包 ${json.data.filename} (${json.data.platform}/${json.data.arch})`);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '添加安装包失败');
    } finally {
      setUploadingArt(false);
    }
  };

  const addArtifactFromServer = async (serverFilePath: string) => {
    if (!editing) return;
    setUploadingArt(true);
    try {
      const art = await createApiClient(window.location.href)<SoftwareArtifact>(
        `/opsSoftware/packages/${editing.id}/artifacts/from-server-file`,
        { method: 'POST', token, body: { serverFilePath } },
      );
      setArtifacts((prev) => [...prev, art]);
      setArtServerPickerOpen(false);
      appToast.success(`已从服务端文件库挂载 ${art.filename} (${art.platform}/${art.arch})`);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '添加安装包失败');
    } finally {
      setUploadingArt(false);
    }
  };

  const removeArtifact = async (artifactId: number) => {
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
      if (updated.platform) setPlatform(updated.platform);
      if (updated.arch) setArch(updated.arch);
      if (updated.installPreset) setInstallPreset(updated.installPreset);
      if (updated.category) setCategory(updated.category);
      if (updated.description) setDescription(updated.description);
      if (updated.iconData) setIconData(updated.iconData);
      appToast.success('已重新解析安装包信息与图标');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '重新解析失败');
    } finally {
      setReinspecting(false);
    }
  };

  const inspectFile = async (f: File) => {
    setInspecting(true);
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
        if (d.name) setName(d.name);
        if (d.version) setVersion(d.version);
        if (d.platform) setPlatform(d.platform);
        if (d.arch) setArch(d.arch);
        if (d.installPreset) setInstallPreset(d.installPreset);
        if (d.category) setCategory(d.category);
        if (d.description) setDescription(d.description);
        if (d.iconData) setIconData(d.iconData);
        appToast.success('已自动识别软件包信息，可按需修改后保存');
      }
    } catch {
      // Fallback gracefully; user can edit manually.
    } finally {
      setInspecting(false);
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
              platform,
              arch,
              installPreset,
              installArgs: installArgs.trim(),
              installScripts: cleanScripts,
              autoInstallOnEnroll,
              autoInstallOnOnline,
            },
          },
        );
      }

      if (!file && cleanScripts.length === 0) {
        throw new Error('请上传安装包文件，或配置至少一条自定义脚本');
      }
      const form = new FormData();
      if (file) form.set('file', file);
      form.set('name', name.trim() || file?.name || '未命名脚本');
      form.set('version', version.trim());
      form.set('category', category);
      form.set('description', description.trim());
      if (iconData) form.set('iconData', iconData);
      form.set('platform', platform);
      form.set('arch', arch);
      form.set('installPreset', installPreset);
      form.set('installArgs', installArgs.trim());
      if (cleanScripts.length > 0) {
        form.set('installScripts', JSON.stringify(cleanScripts));
      }
      form.set('autoInstallOnEnroll', String(autoInstallOnEnroll));
      form.set('autoInstallOnOnline', String(autoInstallOnOnline));

      const res = await fetch('/admin/opsSoftware/packages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: SoftwarePackage;
      };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '保存软件包失败');
      }
      return json.data;
    },
    onSuccess: (pkg) => {
      appToast.success(isEdit ? `已更新「${pkg.name}」` : `已入库「${pkg.name}」`);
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

  return (
    <AdminDialog
      title={isEdit ? `编辑软件：${editing?.name}` : '新建 / 上传软件'}
      caption={
        isEdit
          ? '支持修改元数据、分类、图标、分平台/架构自定义脚本与自动安装策略。'
          : '上传安装包自动识别系统/架构/名称/图标并可编辑；也可不传文件直接配置纯脚本软件。'
      }
      onClose={onClose}
      pending={saveMutation.isPending}
    >
      <form className="admin-editor space-y-4" onSubmit={handleSubmit}>
        {!isEdit && (
          <div className="space-y-2">
            <FilePicker
              id="software-store-file"
              name="file"
              file={file}
              placeholder="可选：上传 .exe / .msi / .deb / .rpm / .sh / .tar.gz / .zip（留空则为纯脚本软件）"
              chooseLabel={inspecting ? '正在识别…' : '选择安装包'}
              replaceLabel="更换文件"
              resetLabel="清除"
              onChange={(f) => {
                setFile(f ?? null);
                if (f) void inspectFile(f);
              }}
            />
          </div>
        )}

        <div className="flex items-center gap-3 rounded-lg border border-border-seam bg-surface-recessed p-3">
          <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border-seam bg-card shadow-xs">
            {iconData ? (
              <img src={iconData} alt="软件图标" className="size-full object-contain p-1" />
            ) : (
              <Icon name="file" size={20} className="text-muted-foreground" />
            )}
          </div>
          <div className="min-w-0 flex-1 text-xs">
            <p className="font-medium text-foreground">软件图标与元信息</p>
            <p className="mt-0.5 text-muted-foreground">
              上传 .deb / .rpm / .exe 时自动识别名称、版本、架构与图标，也可手动上传 PNG/SVG 图标。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isEdit && editing && editing.size > 0 && (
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

        <fieldset className="ao-form-grid grid gap-3 sm:grid-cols-2" disabled={saveMutation.isPending}>
          <FormField label="软件名称" htmlFor="sw-name" required>
            <Input
              id="sw-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：WPS Office / 运维基础环境"
              required
            />
          </FormField>

          <FormField label="版本号" htmlFor="sw-ver">
            <Input
              id="sw-ver"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="例如：12.1.0"
            />
          </FormField>

          <SingleSelect
            id="sw-cat"
            label="软件分类"
            value={category}
            options={SOFTWARE_CATEGORIES.map((c) => ({ value: c, label: c }))}
            onValueChange={(v) => setCategory(String(v))}
          />

          <SingleSelect
            id="sw-preset"
            label="默认安装方式"
            value={installPreset}
            options={PRESET_OPTIONS}
            onValueChange={(v) => setInstallPreset(String(v))}
          />

          <SingleSelect
            id="sw-plat"
            label="适用操作系统"
            value={platform}
            options={PLATFORM_OPTIONS}
            onValueChange={(v) => setPlatform(String(v))}
          />

          <SingleSelect
            id="sw-arch"
            label="适用 CPU 架构"
            value={arch}
            options={ARCH_OPTIONS}
            onValueChange={(v) => setArch(String(v))}
          />

          <FormField label="默认静默安装参数" htmlFor="sw-args" className="sm:col-span-2">
            <Input
              id="sw-args"
              value={installArgs}
              onChange={(e) => setInstallArgs(e.target.value)}
              placeholder="留空按安装方式默认值（例如 /S、/qn /norestart、--force-confold）"
            />
          </FormField>

          <FormField label="软件简介" htmlFor="sw-desc" className="sm:col-span-2">
            <Input
              id="sw-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要说明软件用途或部署注意事项"
            />
          </FormField>
        </fieldset>

        {/* Multi-Artifact Manager (1 App -> N Platform/Arch Installers) */}
        {isEdit && editing && (
          <div className="space-y-2.5 rounded-lg border border-border-seam bg-surface-recessed p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-foreground">
                  关联安装包（{artifacts.length} 个 · 按目标设备系统/架构自动匹配下发）
                </p>
                <p className="text-[11px] text-muted-foreground">
                  可为同一应用挂载 Windows / Linux / 信创不同架构（amd64、arm64、loong64）的安装包。
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={artUploadRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadArtifactFile(f);
                    e.currentTarget.value = '';
                  }}
                />
                <Button
                  kind="secondary"
                  type="button"
                  disabled={uploadingArt}
                  onClick={() => setArtServerPickerOpen(true)}
                >
                  <Icon name="folder" size={12} />
                  <span>从服务端文件添加</span>
                </Button>
                <Button
                  kind="secondary"
                  type="button"
                  disabled={uploadingArt}
                  onClick={() => artUploadRef.current?.click()}
                >
                  <Icon name="plus" size={12} />
                  <span>{uploadingArt ? '上传中…' : '上传安装包'}</span>
                </Button>
              </div>
            </div>

            {artifacts.length === 0 ? (
              <p className="py-2 text-center text-[11px] text-muted-foreground">
                当前未关联安装包（纯脚本应用）。
              </p>
            ) : (
              <div className="space-y-1.5">
                {artifacts.map((art) => (
                  <div
                    key={art.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-seam bg-card px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge pill tone="info">{art.platform}/{art.arch}</Badge>
                        {art.version && <Badge pill tone="neutral">v{art.version}</Badge>}
                        <span className="truncate font-mono text-[11px] text-foreground">{art.filename}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {(art.size / (1024 * 1024)).toFixed(1)} MiB · {art.installPreset}
                      </p>
                    </div>
                    <Button
                      kind="quiet"
                      type="button"
                      className="h-7 px-2 text-xs text-destructive"
                      onClick={() => void removeArtifact(art.id)}
                    >
                      <Icon name="delete" size={12} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Auto-install switches */}
        <div className="space-y-2 rounded-md border border-border-seam bg-surface-recessed p-3">
          <p className="text-xs font-medium text-foreground">自动安装策略（仅对匹配系统与架构的设备生效）</p>
          <div className="flex flex-wrap gap-5 pt-1 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={autoInstallOnEnroll}
                onCheckedChange={(v) => setAutoInstallOnEnroll(Boolean(v))}
              />
              <span>设备注册后自动安装</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={autoInstallOnOnline}
                onCheckedChange={(v) => setAutoInstallOnOnline(Boolean(v))}
              />
              <span>设备上线后自动安装（已成功设备自动去重）</span>
            </label>
          </div>
        </div>

        {/* Multi-OS / Arch Custom Scripts */}
        <div className="space-y-2 rounded-md border border-border-seam p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-foreground">
                分系统 / 架构自定义脚本 <Badge pill tone="neutral">{scripts.length}</Badge>
              </p>
              <p className="text-[11px] text-muted-foreground">
                按设备系统与架构自动匹配，可用 {'{file}'} 引用已校验 SHA-256 的安装包路径。
              </p>
            </div>
            <Button
              type="button"
              kind="secondary"
              onClick={() =>
                setScripts((prev) => [
                  ...prev,
                  {
                    platform: platform === 'all' ? 'linux' : platform,
                    arch: arch || 'all',
                    shell: platform === 'windows' ? 'powershell' : 'bash',
                    script: '',
                  },
                ])
              }
            >
              <Icon name="plus" size={12} />
              <span>添加脚本</span>
            </Button>
          </div>

          {scripts.map((sc, idx) => (
            <div key={idx} className="space-y-2 rounded-md border border-border-seam bg-surface-recessed p-2.5">
              <div className="grid gap-2 sm:grid-cols-3">
                <SingleSelect
                  id={`sc-plat-${idx}`}
                  label="操作系统"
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
                  label="CPU 架构"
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
                  label="执行器"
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
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    1. prepare() · 环境准备 / 依赖检查
                  </label>
                  <textarea
                    rows={2}
                    value={sc.prepare ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, prepare: e.target.value } : item)),
                      )
                    }
                    placeholder="例如：检查磁盘空间或安装前置依赖"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    2. pre_install() · 安装前（停服务 / 备份）
                  </label>
                  <textarea
                    rows={2}
                    value={sc.preInstall ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, preInstall: e.target.value } : item)),
                      )
                    }
                    placeholder="例如：systemctl stop my-app || true"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-foreground">
                    3. install() · 主安装脚本（留空则走安装包默认静默安装，支持 {'{file}'}）
                  </label>
                  <textarea
                    rows={3}
                    value={sc.script ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, script: e.target.value } : item)),
                      )
                    }
                    placeholder="例如：dpkg -i {file} || apt-get -f install -y（root 服务免 sudo）"
                    className="w-full rounded-md border border-border bg-card px-2 py-1.5 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    4. post_install() · 安装后（写配置 / 启服务）
                  </label>
                  <textarea
                    rows={2}
                    value={sc.postInstall ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, postInstall: e.target.value } : item)),
                      )
                    }
                    placeholder="例如：systemctl enable --now my-app"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    5. check() · 安装校验（非 0 退出码视为失败）
                  </label>
                  <textarea
                    rows={2}
                    value={sc.verify ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, verify: e.target.value } : item)),
                      )
                    }
                    placeholder="例如：my-app --version"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    pre_remove() · 卸载前（选填）
                  </label>
                  <textarea
                    rows={1}
                    value={sc.preRemove ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, preRemove: e.target.value } : item)),
                      )
                    }
                    placeholder="卸载前停服务"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                    post_remove() · 卸载后清理（选填）
                  </label>
                  <textarea
                    rows={1}
                    value={sc.postRemove ?? ''}
                    onChange={(e) =>
                      setScripts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, postRemove: e.target.value } : item)),
                      )
                    }
                    placeholder="卸载后清理残留目录"
                    className="w-full rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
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

        <FormActions
          saving={saveMutation.isPending}
          cancel={onClose}
          text={isEdit ? '保存修改' : '确认入库'}
          disabled={!name.trim() && !file}
        />
      </form>
      {artServerPickerOpen && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库挂载安装包"
          onClose={() => setArtServerPickerOpen(false)}
          onSelect={(entry) => {
            if (!uploadingArt) void addArtifactFromServer(entry.path);
          }}
        />
      )}
    </AdminDialog>
  );
}
