import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { getDevices } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import { PageContent, PageHeader, PageShell, SearchField, SingleSelect } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  FilePicker,
  Icon,
  Input,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';
import { overlayDeviceStatuses } from '../devices/status-stream';
import { useDeviceStatus } from '../devices/use-device-status';

export interface SoftwarePackage {
  id: number;
  name: string;
  version: string;
  platform: string;
  arch: string;
  filename: string;
  size: number;
  sha256: string;
  installPreset: string;
  installArgs: string;
  createdBy: string;
  createdAt: string;
}

export interface SoftwareTask {
  id: number;
  packageId: number;
  packageName: string;
  filename: string;
  command: string;
  timeoutSec: number;
  total: number;
  succeeded: number;
  failed: number;
  status: string;
  createdBy: string;
  createdAt: string;
  finishedAt?: string;
}

export interface SoftwareTaskItem {
  id: number;
  taskId: number;
  deviceId: number;
  deviceName: string;
  ok: boolean;
  code: string;
  message: string;
  exitCode: number;
  stdout?: string;
  stderr?: string;
  durationMs: number;
}

const PRESET_OPTIONS = [
  { value: 'msi', label: 'Windows MSI (/qn /norestart)' },
  { value: 'exe_nsis', label: 'Windows NSIS EXE (/S)' },
  { value: 'exe_inno', label: 'Windows Inno EXE (/VERYSILENT)' },
  { value: 'deb', label: 'Linux DEB (dpkg -i)' },
  { value: 'rpm', label: 'Linux RPM (rpm -Uvh)' },
  { value: 'shell', label: 'Shell 脚本 (bash)' },
  { value: 'custom', label: '自定义命令' },
];

const PLATFORM_OPTIONS = [
  { value: 'windows', label: 'Windows' },
  { value: 'linux', label: '信创 / Linux' },
  { value: 'macos', label: 'macOS' },
  { value: 'all', label: '全平台通用' },
];

const ARCH_OPTIONS = [
  { value: 'all', label: '全架构' },
  { value: 'amd64', label: 'x86-64 (AMD64)' },
  { value: 'arm64', label: 'ARM64 (飞腾/鲲鹏)' },
  { value: 'loong64', label: 'LoongArch64 (龙芯)' },
];

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function inferPresetFromName(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.msi')) return 'msi';
  if (lower.endsWith('.exe')) return 'exe_nsis';
  if (lower.endsWith('.deb')) return 'deb';
  if (lower.endsWith('.rpm')) return 'rpm';
  if (lower.endsWith('.sh')) return 'shell';
  return 'custom';
}

export function SoftwareDeployPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();
  const api = useMemo(() => createApiClient(window.location.href), []);

  const [selectedPkgId, setSelectedPkgId] = useState<number>(0);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [deviceFilter, setDeviceFilter] = useState('');
  const [installArgs, setInstallArgs] = useState('');
  const [customCommand, setCustomCommand] = useState('');
  const [timeoutSec, setTimeoutSec] = useState('180');

  // Upload draft state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadVersion, setUploadVersion] = useState('1.0.0');
  const [uploadPlatform, setUploadPlatform] = useState('windows');
  const [uploadArch, setUploadArch] = useState('all');
  const [uploadPreset, setUploadPreset] = useState('exe_nsis');
  const [uploadArgs, setUploadArgs] = useState('');

  // Active task result
  const [activeTask, setActiveTask] = useState<{ task: SoftwareTask; items: SoftwareTaskItem[] } | null>(null);

  const packagesQ = useQuery({
    queryKey: ['software-packages', session?.id],
    queryFn: ({ signal }) => api('/opsSoftware/packages', { token, signal }) as Promise<{ list: SoftwarePackage[] }>,
    enabled: Boolean(token),
  });

  const tasksQ = useQuery({
    queryKey: ['software-tasks', session?.id],
    queryFn: ({ signal }) => api('/opsSoftware/tasks', { token, signal }) as Promise<{ list: SoftwareTask[] }>,
    enabled: Boolean(token),
  });

  const devicesQ = useQuery({
    queryKey: ['software-devices', session?.id],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 500 }, signal),
    enabled: Boolean(token),
  });

  const baseDevices = devicesQ.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    devicesQ.isError ? undefined : token || undefined,
    'software-deploy',
    baseDevices.map((d) => d.id),
  );
  const devices = overlayDeviceStatuses(baseDevices, liveStatuses);

  const packages = packagesQ.data?.list ?? [];
  const selectedPkg = packages.find((p) => p.id === selectedPkgId) ?? packages[0] ?? null;

  const filteredDevices = useMemo(() => {
    const q = deviceFilter.trim().toLowerCase();
    const list = q
      ? devices.filter((d) => `${d.name} ${d.ip} ${d.hostname}`.toLowerCase().includes(q))
      : devices;
    return [...list].sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)));
  }, [devices, deviceFilter]);

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!uploadFile) throw new Error('请选择安装包文件');
      const form = new FormData();
      form.append('file', uploadFile);
      form.append('name', uploadName.trim() || uploadFile.name);
      form.append('version', uploadVersion.trim());
      form.append('platform', uploadPlatform);
      form.append('arch', uploadArch);
      form.append('installPreset', uploadPreset);
      form.append('installArgs', uploadArgs.trim());
      const res = await fetch('/admin/opsSoftware/packages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as { code: number; message?: string; data?: SoftwarePackage };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '上传软件包失败');
      }
      return json.data;
    },
    onSuccess: async (pkg) => {
      appToast.success(`软件包 ${pkg.name} 已上传`);
      setUploadOpen(false);
      setUploadFile(null);
      setUploadName('');
      setUploadArgs('');
      setSelectedPkgId(pkg.id);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '上传失败');
    },
  });

  const fromServerFileMutation = useMutation({
    mutationFn: async (serverFilePath: string) =>
      api('/opsSoftware/packages/from-server-file', {
        method: 'POST',
        token,
        body: { serverFilePath },
      }) as Promise<SoftwarePackage>,
    onSuccess: async (pkg) => {
      appToast.success(`已从服务端文件库导入「${pkg.name}」`);
      setServerPickerOpen(false);
      setSelectedPkgId(pkg.id);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '导入失败');
    },
  });

  const deletePkgMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSoftware/packages/${id}/delete`, { method: 'POST', token }),
    onSuccess: async () => {
      appToast.success('已删除软件包');
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const deployMutation = useMutation({
    mutationFn: async () => {
      if (!selectedPkg) throw new Error('请先选择或上传软件包');
      if (selectedDeviceIds.length === 0) throw new Error('请至少选择一台在线目标设备');
      return (await api('/opsSoftware/deploy', {
        method: 'POST',
        token,
        body: {
          packageId: selectedPkg.id,
          deviceIds: selectedDeviceIds,
          installArgs: installArgs.trim(),
          customCommand: customCommand.trim(),
          timeoutSec: Number(timeoutSec) || 180,
          serverBaseUrl: window.location.origin,
        },
      })) as { task: SoftwareTask; items: SoftwareTaskItem[] };
    },
    onSuccess: async (res) => {
      setActiveTask(res);
      appToast.success(
        `下发完成：成功 ${res.task.succeeded} 台，失败 ${res.task.failed} 台`,
      );
      await queryClient.invalidateQueries({ queryKey: ['software-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '下发失败'),
  });

  const toggleDevice = (id: number) => {
    setSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectAllOnline = () => {
    setSelectedDeviceIds(devices.filter((d) => d.online).map((d) => d.id));
  };

  return (
    <PageShell>
      <PageHeader
        title="软件下发"
        subtitle="集中上传安装包或脚本，配置静默安装参数并批量下发到在线受控终端，自动校验 SHA-256 并回收安装回执。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="secondary" onClick={() => setServerPickerOpen(true)}>
              <Icon name="folder" size={14} />
              <span>从服务端文件选择</span>
            </Button>
            <Button kind="primary" onClick={() => setUploadOpen((v) => !v)}>
              <Icon name="plus" size={14} />
              <span>{uploadOpen ? '收起上传' : '上传软件包'}</span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        {uploadOpen && (
          <Card>
            <CardHeader className="border-b border-border-seam py-3">
              <CardTitle className="text-sm">上传新软件包</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">软件名称</span>
                  <Input
                    value={uploadName}
                    onChange={(e) => setUploadName(e.target.value)}
                    placeholder="如：办公套件 / 安全客户端"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">版本号</span>
                  <Input
                    value={uploadVersion}
                    onChange={(e) => setUploadVersion(e.target.value)}
                    placeholder="1.0.0"
                  />
                </label>
                <SingleSelect
                  label="适用平台"
                  value={uploadPlatform}
                  options={PLATFORM_OPTIONS}
                  onValueChange={setUploadPlatform}
                />
                <SingleSelect
                  label="处理器架构"
                  value={uploadArch}
                  options={ARCH_OPTIONS}
                  onValueChange={setUploadArch}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SingleSelect
                  label="静默安装预设"
                  value={uploadPreset}
                  options={PRESET_OPTIONS}
                  onValueChange={setUploadPreset}
                />
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">默认安装参数（选填）</span>
                  <Input
                    value={uploadArgs}
                    onChange={(e) => setUploadArgs(e.target.value)}
                    placeholder="留空则使用预设静默参数（如 /S 或 /qn）"
                  />
                </label>
              </div>

              <FilePicker
                id="software-file-picker"
                name="file"
                file={uploadFile}
                placeholder="支持 .exe / .msi / .deb / .rpm / .sh / .zip（最大 512 MiB）"
                chooseLabel="选择安装包"
                replaceLabel="更换文件"
                resetLabel="清除"
                onChange={(f) => {
                  setUploadFile(f ?? null);
                  if (f) {
                    if (!uploadName) setUploadName(f.name);
                    setUploadPreset(inferPresetFromName(f.name));
                    const lower = f.name.toLowerCase();
                    if (lower.endsWith('.exe') || lower.endsWith('.msi')) setUploadPlatform('windows');
                    else if (lower.endsWith('.deb') || lower.endsWith('.rpm') || lower.endsWith('.sh')) setUploadPlatform('linux');
                  }
                }}
                onReset={() => setUploadFile(null)}
              />

              <div className="flex items-center gap-2">
                <Button
                  kind="primary"
                  disabled={!uploadFile || uploadMutation.isPending}
                  onClick={() => uploadMutation.mutate()}
                >
                  {uploadMutation.isPending ? '正在上传…' : '上传并保存'}
                </Button>
                <Button kind="quiet" onClick={() => setUploadOpen(false)}>
                  取消
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Software Library */}
          <Card className="lg:col-span-5">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
              <CardTitle className="text-sm">软件库（{packages.length}）</CardTitle>
              <Button kind="quiet" onClick={() => void packagesQ.refetch()}>
                <Icon name="refresh" size={14} />
                <span>刷新</span>
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5 pt-3">
              {packagesQ.isPending ? (
                <p className="text-xs text-muted-foreground">正在加载软件库…</p>
              ) : !packages.length ? (
                <Empty title="暂无软件包" text="点击右上角「上传软件包」添加首个安装程序或脚本。" />
              ) : (
                packages.map((pkg) => {
                  const active = selectedPkg?.id === pkg.id;
                  return (
                    <div
                      key={pkg.id}
                      className={`rounded-lg border p-3 transition-colors ${
                        active
                          ? 'border-ring bg-state-hover'
                          : 'border-border-seam bg-card hover:bg-state-hover/60'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedPkgId(pkg.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {pkg.name}
                            </span>
                            {pkg.version && <Badge pill tone="info">v{pkg.version}</Badge>}
                            <Badge pill tone="neutral">{pkg.installPreset}</Badge>
                          </div>
                          <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
                            {pkg.filename} · {formatBytes(pkg.size)} · {pkg.platform}/{pkg.arch}
                          </div>
                        </button>
                        <Button
                          kind="quiet"
                          disabled={deletePkgMutation.isPending}
                          onClick={() => deletePkgMutation.mutate(pkg.id)}
                        >
                          删除
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          {/* Right: Target Devices & Deploy */}
          <Card className="lg:col-span-7">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
              <CardTitle className="text-sm">
                下发安装配置 {selectedPkg ? `· ${selectedPkg.name}` : ''}
              </CardTitle>
              <div className="flex items-center gap-2">
                <Button kind="quiet" onClick={selectAllOnline}>
                  全选在线
                </Button>
                <Button kind="quiet" onClick={() => setSelectedDeviceIds([])}>
                  清空 ({selectedDeviceIds.length})
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="font-medium text-foreground">静默安装参数覆盖（选填）</span>
                  <Input
                    value={installArgs}
                    onChange={(e) => setInstallArgs(e.target.value)}
                    placeholder={
                      selectedPkg?.installArgs || '留空则按预设静默参数执行'
                    }
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">超时时间（秒）</span>
                  <Input
                    type="number"
                    min={10}
                    max={600}
                    value={timeoutSec}
                    onChange={(e) => setTimeoutSec(e.target.value)}
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">
                  自定义安装命令（选填，使用 {'{file}'} 代表下载后的安装包路径）
                </span>
                <Input
                  value={customCommand}
                  onChange={(e) => setCustomCommand(e.target.value)}
                  placeholder="留空则根据安装包类型自动生成静默安装命令"
                />
              </label>

              <div className="space-y-2">
                <SearchField
                  value={deviceFilter}
                  onChange={setDeviceFilter}
                  placeholder="筛选目标设备名称、IP 或主机名…"
                />
                <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                  {filteredDevices.map((d) => {
                    const checked = selectedDeviceIds.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => toggleDevice(d.id)}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                          checked
                            ? 'border-ring bg-state-hover'
                            : 'border-border-seam bg-card hover:bg-state-hover/50'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <OsIcon osName={d.osName} className="size-4 shrink-0" />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {d.name || `#${d.id}`}
                            </div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              {d.ip || d.hostname}
                            </div>
                          </div>
                        </div>
                        <Badge dot tone={d.online ? 'positive' : 'neutral'}>
                          {d.online ? '在线' : '离线'}
                        </Badge>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border-seam pt-3">
                <span className="text-xs text-muted-foreground">
                  已选 {selectedDeviceIds.length} 台设备 · 传输前自动校验 SHA-256
                </span>
                <Button
                  kind="primary"
                  disabled={!selectedPkg || selectedDeviceIds.length === 0 || deployMutation.isPending}
                  onClick={() => deployMutation.mutate()}
                >
                  {deployMutation.isPending ? '正在下发安装…' : '开始批量下发'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {activeTask && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
              <CardTitle className="text-sm">
                下发回执 · {activeTask.task.packageName}（成功 {activeTask.task.succeeded} / 总计 {activeTask.task.total}）
              </CardTitle>
              <Badge pill tone={activeTask.task.failed === 0 ? 'positive' : 'warning'}>
                {activeTask.task.failed === 0 ? '全部成功' : `失败 ${activeTask.task.failed} 台`}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-2 pt-3">
              {activeTask.items.map((it) => (
                <div
                  key={it.deviceId}
                  className="rounded-lg border border-border-seam bg-surface-recessed/40 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {it.deviceName || `设备 #${it.deviceId}`}
                    </span>
                    <div className="flex items-center gap-2">
                      <Badge pill tone={it.ok ? 'positive' : 'destructive'}>
                        {it.ok ? '成功' : it.code}
                      </Badge>
                      <span className="text-muted-foreground">{it.message}</span>
                    </div>
                  </div>
                  {(it.stdout || it.stderr) && (
                    <pre className="mt-2 max-h-32 overflow-auto rounded bg-background p-2 font-mono text-[11px] text-muted-foreground">
                      {[it.stdout, it.stderr].filter(Boolean).join('\n')}
                    </pre>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {(tasksQ.data?.list?.length ?? 0) > 0 && (
          <Card>
            <CardHeader className="border-b border-border-seam py-3">
              <CardTitle className="text-sm">最近下发记录</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-3">
              {(tasksQ.data?.list ?? []).slice(0, 8).map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-medium text-foreground">{t.packageName}</span>
                    <span className="ml-2 font-mono text-muted-foreground">{t.filename}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge pill tone={t.failed === 0 ? 'positive' : 'warning'}>
                      成功 {t.succeeded} / {t.total}
                    </Badge>
                    <Button
                      kind="quiet"
                      onClick={async () => {
                        const detail = (await api(`/opsSoftware/tasks/${t.id}`, { token })) as {
                          task: SoftwareTask;
                          items: SoftwareTaskItem[];
                        };
                        setActiveTask(detail);
                      }}
                    >
                      查看详情
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </PageContent>

      {serverPickerOpen && token && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库选择安装包"
          onClose={() => setServerPickerOpen(false)}
          onSelect={(entry) => {
            if (!fromServerFileMutation.isPending) {
              fromServerFileMutation.mutate(entry.path);
            }
          }}
        />
      )}
    </PageShell>
  );
}
