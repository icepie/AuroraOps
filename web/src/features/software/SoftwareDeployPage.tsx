import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { getDevices } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import { TerminalLogViewer } from '../../components/bb/TerminalLogViewer';
import { PageContent, PageHeader, PageShell, SearchField, SingleSelect } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Empty,
  Feedback,
  Icon,
  Input,
  SegmentedControl,
  cn,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';
import { overlayDeviceStatuses } from '../devices/status-stream';
import { useDeviceStatus } from '../devices/use-device-status';
import {
  SOFTWARE_CATEGORIES,
  SoftwareEditorDialog,
  type SoftwarePackage,
} from './SoftwareEditorDialog';

export type { SoftwarePackage };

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
  queued: number;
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
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  ok: boolean;
  code: string;
  message: string;
  exitCode: number;
  progress?: number;
  stage?: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  durationMs: number;
}

const STAGE_LABELS: Record<string, string> = {
  queued: '排队等待设备上线',
  matching: '匹配安装包',
  downloading: '正在下载并校验安装包',
  installing: '正在执行安装脚本',
  succeeded: '安装完成',
  failed: '安装失败',
};

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '纯脚本';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function normDevicePlatform(osName?: string): string {
  const s = (osName ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  return 'linux';
}

function normDeviceArch(arch?: string): string {
  const s = (arch ?? '').toLowerCase().trim();
  if (s === 'x86_64' || s === 'amd64') return 'amd64';
  if (s === 'aarch64' || s === 'arm64') return 'arm64';
  if (s === 'loongarch64' || s === 'loong64') return 'loong64';
  return s || 'all';
}

export function SoftwareDeployPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();
  const api = createApiClient(window.location.href);

  // Store filter & modal state
  const [catFilter, setCatFilter] = useState<string>('all');
  const [pkgSearch, setPkgSearch] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPkg, setEditingPkg] = useState<SoftwarePackage | null>(null);
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [exportSelectedIds, setExportSelectedIds] = useState<number[]>([]);
  const importInputRef = useRef<HTMLInputElement>(null);

  // Deployment target state
  const [selectedPkgId, setSelectedPkgId] = useState<number>(0);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [deviceFilter, setDeviceFilter] = useState('');
  const [osFilter, setOsFilter] = useState('all');
  const [archFilter, setArchFilter] = useState('all');
  const [onlineFilter, setOnlineFilter] = useState('all');
  const [deployArgs, setDeployArgs] = useState('');
  const [deployCustomCmd, setDeployCustomCmd] = useState('');
  const [deployTimeout, setDeployTimeout] = useState(180);
  const [activeTask, setActiveTask] = useState<{ task: SoftwareTask; items: SoftwareTaskItem[] } | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<'catalog' | 'deploy' | 'tasks'>('catalog');

  const packagesQ = useQuery({
    queryKey: ['software-packages', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwarePackage[] }>('/opsSoftware/packages', { token, signal }),
    enabled: Boolean(token),
  });

  const tasksQ = useQuery({
    queryKey: ['software-tasks', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwareTask[] }>('/opsSoftware/tasks', { token, signal }),
    enabled: Boolean(token),
  });

  const devicesQ = useQuery({
    queryKey: ['software-devices', session?.id],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 200 }, signal),
    enabled: Boolean(token),
  });

  const rawDevices = devicesQ.data?.list ?? [];
  const live = useDeviceStatus(token, window.location.href, rawDevices.map((d) => d.id));
  const devices = useMemo(() => overlayDeviceStatuses(rawDevices, live), [rawDevices, live]);

  const packages = packagesQ.data?.list ?? [];
  const selectedPkg = useMemo(
    () => packages.find((p) => p.id === selectedPkgId) ?? packages[0] ?? null,
    [packages, selectedPkgId],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: packages.length };
    for (const p of packages) {
      const c = p.category || '其他';
      counts[c] = (counts[c] || 0) + 1;
    }
    return counts;
  }, [packages]);

  const visiblePackages = useMemo(() => {
    const q = pkgSearch.trim().toLowerCase();
    return packages.filter((p) => {
      if (catFilter !== 'all' && (p.category || '其他') !== catFilter) return false;
      if (q && !`${p.name} ${p.version} ${p.filename} ${p.description}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [packages, catFilter, pkgSearch]);

  const filteredDevices = useMemo(() => {
    const q = deviceFilter.trim().toLowerCase();
    return devices.filter((d) => {
      if (osFilter !== 'all' && normDevicePlatform(d.osName) !== osFilter) return false;
      if (archFilter !== 'all' && normDeviceArch(d.architecture) !== archFilter) return false;
      if (onlineFilter === 'online' && !d.online) return false;
      if (onlineFilter === 'offline' && d.online) return false;
      if (q && !`${d.name} ${d.hostname} ${d.ip} ${d.osName} ${d.architecture}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [devices, deviceFilter, osFilter, archFilter, onlineFilter]);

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
    onError: (err) => appToast.error(err instanceof Error ? err.message : '导入失败'),
  });

  const reinspectPkgMutation = useMutation({
    mutationFn: (id: number) =>
      api<SoftwarePackage>(`/opsSoftware/packages/${id}/reinspect`, { method: 'POST', token }),
    onSuccess: async (pkg) => {
      appToast.success(`已重新解析「${pkg.name}」(${pkg.platform}/${pkg.arch})`);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '重新解析失败'),
  });

  const mergeMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      if (ids.length < 2) throw new Error('请至少勾选 2 个同名应用进行合并');
      const [targetId, ...sourceIds] = ids;
      return api<{ merged: number; package: SoftwarePackage }>('/opsSoftware/packages/merge', {
        method: 'POST',
        token,
        body: { targetId, sourceIds },
      });
    },
    onSuccess: async (res) => {
      appToast.success(`已合并 ${res.merged} 个应用到「${res.package.name}」（共 ${res.package.artifacts?.length ?? 0} 个安装包）`);
      setExportSelectedIds([]);
      setSelectedPkgId(res.package.id);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '合并应用失败'),
  });

  // Auto-poll activeTask every 2s while any item is still running asynchronously.
  useEffect(() => {
    if (!activeTask || !token) return;
    const hasRunning =
      activeTask.task.status === 'running' ||
      activeTask.items.some((it) => it.status === 'running');
    if (!hasRunning) return;
    const timer = window.setInterval(async () => {
      try {
        const detail = await api<{ task: SoftwareTask; items: SoftwareTaskItem[] }>(
          `/opsSoftware/tasks/${activeTask.task.id}`,
          { token },
        );
        setActiveTask(detail);
        if (detail.task.status !== 'running') {
          void queryClient.invalidateQueries({ queryKey: ['software-tasks'] });
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeTask, token, api, queryClient]);

  const deletePkgMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSoftware/packages/${id}/delete`, { method: 'POST', token }),
    onSuccess: async () => {
      appToast.success('已删除软件包');
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const exportMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      const res = await fetch('/admin/opsSoftware/export', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ packageIds: ids }),
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error('导出配置包失败');
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const match = cd.match(/filename="([^"]+)"/);
      const fname = match?.[1] || `auroraops-software-${ids.length}.aospkg`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      a.click();
      URL.revokeObjectURL(url);
    },
    onSuccess: () => appToast.success('已导出 .aospkg 配置包，可导入至其他 AuroraOps 服务端'),
    onError: (err) => appToast.error(err instanceof Error ? err.message : '导出失败'),
  });

  const importMutation = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set('file', file);
      form.set('conflict', 'skip');
      const res = await fetch('/admin/opsSoftware/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: { imported: number; skipped: number };
      };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '导入配置包失败');
      }
      return json.data;
    },
    onSuccess: async (d) => {
      appToast.success(`导入完成：成功 ${d.imported} 个，跳过 ${d.skipped} 个`);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '导入失败'),
  });

  const deployMutation = useMutation({
    mutationFn: async () => {
      if (!selectedPkg) throw new Error('请先选择或上传软件包');
      if (selectedDeviceIds.length === 0) throw new Error('请至少选择一台目标设备');
      return api<{ task: SoftwareTask; items: SoftwareTaskItem[] }>('/opsSoftware/deploy', {
        method: 'POST',
        token,
        body: {
          packageId: selectedPkg.id,
          deviceIds: selectedDeviceIds,
          installArgs: deployArgs.trim(),
          customCommand: deployCustomCmd.trim(),
          timeoutSec: deployTimeout,
        },
      });
    },
    onSuccess: async (res) => {
      setActiveTask(res);
      setWorkspaceTab('tasks');
      appToast.success(
        `下发任务已提交：成功 ${res.task.succeeded} 台 · 离线排队 ${res.task.queued ?? 0} 台 · 失败 ${res.task.failed} 台`,
      );
      await queryClient.invalidateQueries({ queryKey: ['software-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '下发失败'),
  });

  const toggleDevice = (id: number) => {
    setSelectedDeviceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleExportPkg = (id: number) => {
    setExportSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const pkgMatchesDevice = (pkg: SoftwarePackage, dPlat: string, dArch: string): boolean => {
    const hasScript = Boolean(
      pkg.installScripts?.some(
        (s) => (s.platform === 'all' || s.platform === dPlat) && (s.arch === 'all' || s.arch === dArch),
      ),
    );
    if (hasScript) return true;
    if (pkg.artifacts && pkg.artifacts.length > 0) {
      return pkg.artifacts.some(
        (a) =>
          (a.platform === 'all' || a.platform === dPlat) &&
          (a.arch === 'all' || dArch === 'all' || a.arch === dArch),
      );
    }
    const pkgPlat = pkg.platform || 'all';
    const pkgArch = pkg.arch || 'all';
    return (
      (pkgPlat === 'all' || pkgPlat === dPlat) &&
      (pkgArch === 'all' || dArch === 'all' || pkgArch === dArch)
    );
  };

  const matchCurrentPackageDevices = () => {
    if (!selectedPkg) return;
    setOsFilter('all');
    setArchFilter('all');
    const matchedIds = devices
      .filter((d) => pkgMatchesDevice(selectedPkg, normDevicePlatform(d.osName), normDeviceArch(d.architecture)))
      .map((d) => d.id);
    setSelectedDeviceIds(matchedIds);
    appToast.message(`已按「${selectedPkg.name}」关联安装包匹配选中 ${matchedIds.length} 台兼容设备`);
  };

  return (
    <PageShell>
      <PageHeader
        title="软件商店与下发"
        subtitle="分类管理安装包与多平台自定义脚本，支持自动解析、离线排队、注册/上线自动安装与 .aospkg 跨服务端导入导出。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".aospkg,.zip"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) importMutation.mutate(f);
                e.currentTarget.value = '';
              }}
            />
            <Button
              kind="secondary"
              disabled={importMutation.isPending}
              onClick={() => importInputRef.current?.click()}
            >
              <Icon name="download" size={14} />
              <span>导入配置包</span>
            </Button>
            {exportSelectedIds.length >= 2 && (
              <Button
                kind="secondary"
                disabled={mergeMutation.isPending}
                onClick={() => mergeMutation.mutate(exportSelectedIds)}
              >
                <Icon name="plus" size={14} />
                <span>合并为同一应用 ({exportSelectedIds.length})</span>
              </Button>
            )}
            <Button
              kind="secondary"
              disabled={exportSelectedIds.length === 0 || exportMutation.isPending}
              onClick={() => exportMutation.mutate(exportSelectedIds)}
            >
              <Icon name="export" size={14} />
              <span>导出 ({exportSelectedIds.length})</span>
            </Button>
            <Button kind="secondary" onClick={() => setServerPickerOpen(true)}>
              <Icon name="folder" size={14} />
              <span>从服务端文件选择</span>
            </Button>
            <Button
              kind="primary"
              onClick={() => {
                setEditingPkg(null);
                setEditorOpen(true);
              }}
            >
              <Icon name="plus" size={14} />
              <span>新建 / 上传软件</span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        {/* Top 3-Tab Workflow Bar + KPI Summary */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-seam bg-card px-4 py-2.5">
          <SegmentedControl<'catalog' | 'deploy' | 'tasks'>
            ariaLabel="软件下发工作区切换"
            value={workspaceTab}
            onChange={setWorkspaceTab}
            options={[
              { value: 'catalog', label: `软件仓库 (${packages.length})` },
              {
                value: 'deploy',
                label: selectedPkg ? `批量下发 · ${selectedPkg.name}` : '批量下发',
              },
              {
                value: 'tasks',
                label: `任务监控与历史 (${tasksQ.data?.list?.length ?? 0})`,
              },
            ]}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge pill tone="info">
              在线终端 {devices.filter((d) => d.online).length} / {devices.length}
            </Badge>
            {selectedDeviceIds.length > 0 && (
              <Badge pill tone="positive">
                已选目标 {selectedDeviceIds.length} 台
              </Badge>
            )}
          </div>
        </div>

        {/* Category Bar (Catalog Tab) */}
        {workspaceTab === 'catalog' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', ...SOFTWARE_CATEGORIES] as const).map((cat) => {
              const count = categoryCounts[cat] ?? 0;
              if (cat !== 'all' && count === 0) return null;
              const active = catFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCatFilter(cat)}
                  className={`cursor-pointer rounded-full px-3 py-1 text-xs transition-colors ${
                    active
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground'
                  }`}
                >
                  {cat === 'all' ? '全部软件' : cat} ({count})
                </button>
              );
            })}
          </div>
          <SearchField
            value={pkgSearch}
            onChange={setPkgSearch}
            onClear={() => setPkgSearch('')}
            placeholder="搜索软件名称、版本或描述…"
            ariaLabel="搜索软件商店"
          />
        </div>
        )}

        <div className="space-y-4">
          {/* Tab 1: Software Store Cards */}
          <Card className={cn(workspaceTab !== 'catalog' && 'hidden')}>
            <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam">
              <CardTitle className="text-sm">软件商店 ({visiblePackages.length})</CardTitle>
              <div className="flex items-center gap-2">
                {visiblePackages.length > 0 && (
                  <Button
                    kind="quiet"
                    onClick={() =>
                      setExportSelectedIds((prev) =>
                        prev.length === visiblePackages.length ? [] : visiblePackages.map((p) => p.id),
                      )
                    }
                  >
                    {exportSelectedIds.length === visiblePackages.length ? '取消全选' : '全选导出'}
                  </Button>
                )}
                <Button kind="quiet" onClick={() => void packagesQ.refetch()}>
                  <Icon name="refresh" size={14} />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              {packagesQ.isPending ? (
                <p className="text-xs text-muted-foreground">正在加载软件商店…</p>
              ) : packagesQ.isError ? (
                <Feedback
                  tone="destructive"
                  title="加载软件商店失败"
                  retry={() => void packagesQ.refetch()}
                >
                  {packagesQ.error instanceof Error ? packagesQ.error.message : '请检查网络或权限后重试'}
                </Feedback>
              ) : !visiblePackages.length ? (
                <Empty
                  title="暂无匹配软件"
                  text="点击右上角「新建 / 上传软件」或「导入配置包 (.aospkg)」添加软件。"
                />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {visiblePackages.map((pkg) => {
                    const active = selectedPkg?.id === pkg.id;
                    const checked = exportSelectedIds.includes(pkg.id);
                    const subtitle =
                      pkg.description && pkg.description.trim() !== pkg.name.trim()
                        ? pkg.description
                        : pkg.filename && pkg.filename !== pkg.name
                          ? pkg.filename
                          : '';
                    return (
                      <div
                        key={pkg.id}
                        onClick={() => setSelectedPkgId(pkg.id)}
                        className={`flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 transition-all ${
                          active
                            ? 'border-primary bg-primary/[0.06] shadow-xs'
                            : 'border-border-seam bg-card hover:border-border-strong hover:bg-state-hover'
                        }`}
                      >
                        <div>
                          <div className="flex items-start gap-3">
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="pt-1"
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => toggleExportPkg(pkg.id)}
                              />
                            </div>
                            <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border-seam bg-surface-recessed">
                              {pkg.iconData ? (
                                <img src={pkg.iconData} alt={pkg.name} className="size-full object-contain p-1" />
                              ) : (
                                <Icon name="file" size={20} className="text-muted-foreground" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-semibold text-foreground">{pkg.name}</span>
                                {pkg.version && (
                                  <Badge pill tone="neutral" className="shrink-0">
                                    v{pkg.version}
                                  </Badge>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={subtitle || pkg.filename}>
                                {subtitle || pkg.filename || '纯脚本软件包'}
                              </p>
                            </div>
                          </div>

                          <div className="mt-3 flex flex-wrap gap-1.5">
                            <Badge pill tone="neutral">{pkg.category || '其他'}</Badge>
                            {pkg.artifacts && pkg.artifacts.length > 0 ? (
                              <>
                                {Array.from(new Set(pkg.artifacts.map((a) => `${a.platform}/${a.arch}`))).map((pa) => (
                                  <Badge key={pa} pill tone="info">{pa}</Badge>
                                ))}
                                {pkg.artifacts.length > 1 && (
                                  <Badge pill tone="neutral">{pkg.artifacts.length} 个安装包</Badge>
                                )}
                              </>
                            ) : (
                              <>
                                <Badge pill tone="info">{pkg.platform}/{pkg.arch}</Badge>
                                <Badge pill tone="neutral">{formatBytes(pkg.size)}</Badge>
                              </>
                            )}
                            {(pkg.installScripts?.length ?? 0) > 0 && (
                              <Badge pill tone="positive">{pkg.installScripts?.length} 套脚本</Badge>
                            )}
                            {pkg.autoInstallOnEnroll && <Badge pill tone="warning">注册自装</Badge>}
                            {pkg.autoInstallOnOnline && <Badge pill tone="warning">上线自装</Badge>}
                          </div>
                        </div>

                        <div className="mt-3 flex items-center justify-end gap-1 border-t border-border-seam pt-2">
                          {pkg.size > 0 && (
                            <Button
                              kind="quiet"
                              className="h-7 px-2 text-xs"
                              disabled={reinspectPkgMutation.isPending}
                              onClick={(e) => {
                                e.stopPropagation();
                                reinspectPkgMutation.mutate(pkg.id);
                              }}
                            >
                              <Icon name="refresh" size={12} />
                              <span>解析</span>
                            </Button>
                          )}
                          <Button
                            kind="primary"
                            className="h-7 px-2.5 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedPkgId(pkg.id);
                              setWorkspaceTab('deploy');
                            }}
                          >
                            <Icon name="download" size={12} />
                            <span>下发</span>
                          </Button>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingPkg(pkg);
                              setEditorOpen(true);
                            }}
                          >
                            <Icon name="edit" size={12} />
                            <span>编辑</span>
                          </Button>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              exportMutation.mutate([pkg.id]);
                            }}
                          >
                            <span>导出</span>
                          </Button>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs text-destructive"
                            onClick={(e) => {
                              e.stopPropagation();
                              deletePkgMutation.mutate(pkg.id);
                            }}
                          >
                            <Icon name="delete" size={12} />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Tab 2: Target Device Picker (OS + Arch + Offline Queue) & Deploy */}
          <Card className={cn(workspaceTab !== 'deploy' && 'hidden')}>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
              <CardTitle className="text-sm">
                下发安装{selectedPkg ? ` · ${selectedPkg.name}` : ''}
              </CardTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedPkg && (
                  <Button kind="secondary" className="h-7 px-2 text-xs" onClick={matchCurrentPackageDevices}>
                    按包匹配
                  </Button>
                )}
                <Button
                  kind="quiet"
                  className="h-7 px-2 text-xs"
                  onClick={() => setSelectedDeviceIds(filteredDevices.filter((d) => d.online).map((d) => d.id))}
                >
                  全选在线
                </Button>
                <Button
                  kind="quiet"
                  className="h-7 px-2 text-xs"
                  onClick={() => setSelectedDeviceIds(filteredDevices.map((d) => d.id))}
                >
                  全选含离线
                </Button>
                <Button kind="quiet" className="h-7 px-2 text-xs" onClick={() => setSelectedDeviceIds([])}>
                  清空 ({selectedDeviceIds.length})
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              {/* OS / CPU Arch / Online Filters */}
              <div className="grid gap-2 sm:grid-cols-3">
                <SingleSelect
                  id="deploy-os-filter"
                  label="操作系统"
                  value={osFilter}
                  options={[
                    { value: 'all', label: '全部系统' },
                    { value: 'windows', label: 'Windows' },
                    { value: 'linux', label: 'Linux / 信创' },
                    { value: 'macos', label: 'macOS' },
                  ]}
                  onValueChange={(v) => setOsFilter(String(v))}
                />
                <SingleSelect
                  id="deploy-arch-filter"
                  label="CPU 架构"
                  value={archFilter}
                  options={[
                    { value: 'all', label: '全部架构' },
                    { value: 'amd64', label: 'amd64 (x86_64)' },
                    { value: 'arm64', label: 'arm64 (aarch64)' },
                    { value: 'loong64', label: 'loong64' },
                  ]}
                  onValueChange={(v) => setArchFilter(String(v))}
                />
                <SingleSelect
                  id="deploy-online-filter"
                  label="在线状态"
                  value={onlineFilter}
                  options={[
                    { value: 'all', label: '全部状态' },
                    { value: 'online', label: '仅在线' },
                    { value: 'offline', label: '仅离线' },
                  ]}
                  onValueChange={(v) => setOnlineFilter(String(v))}
                />
              </div>

              <SearchField
                value={deviceFilter}
                onChange={setDeviceFilter}
                onClear={() => setDeviceFilter('')}
                placeholder="筛选目标设备名称、IP 或主机名…"
                ariaLabel="筛选目标设备"
              />

              <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                {filteredDevices.map((d) => {
                  const checked = selectedDeviceIds.includes(d.id);
                  const dPlat = normDevicePlatform(d.osName);
                  const dArch = normDeviceArch(d.architecture);
                  const compatible = !selectedPkg || pkgMatchesDevice(selectedPkg, dPlat, dArch);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => toggleDevice(d.id)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                        checked
                          ? 'border-primary bg-primary/[0.06]'
                          : 'border-border-seam hover:bg-state-hover'
                      } ${!compatible ? 'opacity-65' : ''}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <OsIcon osName={d.osName} className="size-4 shrink-0" />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-foreground">{d.name}</span>
                          <span className="block truncate font-mono text-[11px] text-muted-foreground">
                            {d.ip || d.hostname} · {dPlat}/{dArch}
                          </span>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {!compatible && (
                          <Badge pill tone="destructive">
                            不兼容
                          </Badge>
                        )}
                        <Badge pill tone={d.online ? 'positive' : 'warning'}>
                          {d.online ? '在线' : '离线排队'}
                        </Badge>
                      </span>
                    </button>
                  );
                })}
                {filteredDevices.length === 0 && (
                  <p className="py-4 text-center text-xs text-muted-foreground">无匹配目标设备</p>
                )}
              </div>

              <div className="grid gap-2.5 border-t border-border-seam pt-3 sm:grid-cols-3">
                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-[11px] text-muted-foreground">临时静默参数（选填）</label>
                  <Input
                    value={deployArgs}
                    onChange={(e) => setDeployArgs(e.target.value)}
                    placeholder="留空按软件包默认参数"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-muted-foreground">超时时间（秒）</label>
                  <Input
                    type="number"
                    min={15}
                    max={600}
                    value={deployTimeout}
                    onChange={(e) => setDeployTimeout(Number(e.target.value) || 180)}
                    placeholder="180"
                  />
                </div>
                <div className="space-y-1 sm:col-span-3">
                  <label className="block text-[11px] text-muted-foreground">临时自定义命令（选填）</label>
                  <Input
                    value={deployCustomCmd}
                    onChange={(e) => setDeployCustomCmd(e.target.value)}
                    placeholder="留空则按分系统/架构脚本或默认安装方式执行"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-xs text-muted-foreground">
                  已选 {selectedDeviceIds.length} 台 · 离线设备将自动入队，上线即装
                </span>
                <Button
                  kind="primary"
                  disabled={!selectedPkg || selectedDeviceIds.length === 0 || deployMutation.isPending}
                  onClick={() => deployMutation.mutate()}
                >
                  <Icon name="download" size={14} />
                  <span>{deployMutation.isPending ? '下发中…' : '开始批量下发'}</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Tab 3: Active Task Result + Recent Tasks */}
        {workspaceTab === 'tasks' && !activeTask && (tasksQ.data?.list?.length ?? 0) === 0 && (
          <Card className="p-8">
            <Empty
              title="暂无软件下发任务"
              text="在「软件仓库」选择软件包并点击「下发」后，可在此实时查看每台设备的下载、校验与安装日志。"
              action={
                <Button kind="primary" onClick={() => setWorkspaceTab('catalog')}>
                  前往软件仓库
                </Button>
              }
            />
          </Card>
        )}

        {workspaceTab === 'tasks' && activeTask && (
          <Card>
            <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2 border-b border-border-seam">
              <div className="flex items-center gap-2">
                <CardTitle className="text-sm">
                  下发回执 #{activeTask.task.id} · {activeTask.task.packageName}
                </CardTitle>
                {(activeTask.task.status === 'running' ||
                  activeTask.items.some((it) => it.status === 'running')) && (
                  <Badge pill tone="info">
                    <span className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-current" />
                    实时同步中
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge pill tone="positive">成功 {activeTask.task.succeeded}</Badge>
                {(activeTask.task.queued ?? 0) > 0 && (
                  <Badge pill tone="warning">待上线 {activeTask.task.queued}</Badge>
                )}
                {activeTask.task.failed > 0 && (
                  <>
                    <Badge pill tone="destructive">失败 {activeTask.task.failed}</Badge>
                    <Button
                      kind="secondary"
                      className="h-7 px-2 text-xs"
                      disabled={deployMutation.isPending}
                      onClick={() => {
                        const failedIds = activeTask.items
                          .filter((it) => it.status === 'failed')
                          .map((it) => it.deviceId);
                        if (failedIds.length > 0) {
                          setSelectedPkgId(activeTask.task.packageId);
                          setSelectedDeviceIds(failedIds);
                          setWorkspaceTab('deploy');
                          appToast.message(`已勾选 ${failedIds.length} 台失败设备，可直接点击「开始批量下发」重试`);
                        }
                      }}
                    >
                      选中失败设备重试
                    </Button>
                  </>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              {activeTask.items.map((it) => {
                const stageText = STAGE_LABELS[it.stage || it.status] || '';
                return (
                  <div key={`${it.taskId}-${it.deviceId}`} className="rounded-lg border border-border-seam p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">
                        #{it.deviceId} {it.deviceName}
                      </span>
                      <div className="flex items-center gap-2">
                        {stageText && (
                          <span className="text-[11px] text-muted-foreground">{stageText}</span>
                        )}
                        <Badge
                          pill
                          tone={
                            it.status === 'succeeded'
                              ? 'positive'
                              : it.status === 'running'
                                ? 'info'
                                : it.status === 'queued'
                                  ? 'warning'
                                  : 'destructive'
                          }
                        >
                          {it.status === 'succeeded'
                            ? '成功'
                            : it.status === 'running'
                              ? '执行中…'
                              : it.status === 'queued'
                                ? '待上线执行'
                                : `失败 (${it.code})`}
                        </Badge>
                      </div>
                    </div>

                    <p className="mt-1.5 text-muted-foreground">{it.message}</p>

                    {(it.command || it.stdout || it.stderr || it.status === 'running') && (
                      <TerminalLogViewer
                        title={`#${it.deviceId} ${it.deviceName} · 安装终端`}
                        command={it.command}
                        stdout={it.stdout}
                        stderr={it.stderr}
                        running={it.status === 'running'}
                        height={190}
                      />
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* Recent Tasks */}
        {workspaceTab === 'tasks' && (tasksQ.data?.list?.length ?? 0) > 0 && (
          <Card>
            <CardHeader className="border-b border-border-seam">
              <CardTitle className="text-sm">历史下发任务</CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-border-seam pt-2">
              {tasksQ.data!.list.slice(0, 10).map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                  <div>
                    <span className="font-medium text-foreground">#{t.id} {t.packageName}</span>
                    <span className="ml-2 font-mono text-muted-foreground">{t.filename}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge pill tone={t.failed === 0 ? 'positive' : 'warning'}>
                      成功 {t.succeeded} / {t.total}
                    </Badge>
                    {(t.queued ?? 0) > 0 && <Badge pill tone="warning">待上线 {t.queued}</Badge>}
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

      {editorOpen && token && (
        <SoftwareEditorDialog
          token={token}
          editing={editingPkg}
          onClose={() => {
            setEditorOpen(false);
            setEditingPkg(null);
          }}
          onSaved={async (pkg) => {
            setEditorOpen(false);
            setEditingPkg(null);
            setSelectedPkgId(pkg.id);
            await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
          }}
        />
      )}

      {serverPickerOpen && token && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库选择安装包"
          initialPath="软件"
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
