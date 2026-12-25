import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import type { DeviceRow } from '../../api/contracts';
import { TerminalLogViewer } from '../../components/bb/TerminalLogViewer';
import { ConfirmDialog, Drawer, PageContent, PageHeader, PageShell, SearchField, SingleSelect } from '../../components/patterns';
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
import { DeliveryTargets, useDeliveryDevices } from '../devices/DeliveryTargets';
import { matchesDeploymentPackage, normalizeDeploymentArch, normalizeDeploymentPlatform } from './deployment-compatibility';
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
  running?: number;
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
  running: '等待终端回报',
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

type TaskDetail = { task: SoftwareTask; items: SoftwareTaskItem[] };
type DeployConfirmation = {
  name: string;
  online: number;
  total: number;
  retry: boolean;
  body: { packageId: number; deviceIds: number[]; installArgs: string; customCommand: string; timeoutSec: number }
    | { retryTaskId: number; deviceIds: number[] };
};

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
  const [deployTimeout, setDeployTimeout] = useState('180');
  const [compatibleOnly, setCompatibleOnly] = useState(true);
  const [activeTaskId, setActiveTaskId] = useState<number | null>(null);
  const [confirmation, setConfirmation] = useState<DeployConfirmation | null>(null);
  const [deletePackage, setDeletePackage] = useState<SoftwarePackage | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<'catalog' | 'deploy' | 'tasks'>('catalog');
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false);

  const packagesQ = useQuery({
    queryKey: ['software-packages', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwarePackage[] }>('/opsSoftware/packages', { token, signal }),
    enabled: Boolean(token),
  });

  const tasksQ = useQuery({
    queryKey: ['software-tasks', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwareTask[] }>('/opsSoftware/tasks', { token, signal }),
    enabled: Boolean(token) && workspaceTab === 'tasks',
    refetchInterval: (query) => workspaceTab === 'tasks' &&
      (!query.state.data || query.state.data.list.some((task) => task.status === 'running' || task.status === 'queued')) ? 5000 : false,
  });

  const taskKey = (id: number | null) => ['software-task', session?.id, id] as const;
  const taskQ = useQuery({
    queryKey: taskKey(activeTaskId),
    queryFn: ({ signal }) => api<TaskDetail>(`/opsSoftware/tasks/${activeTaskId}`, { token, signal }),
    enabled: Boolean(token && activeTaskId) && workspaceTab === 'tasks',
    refetchInterval: (query) => {
      if (workspaceTab !== 'tasks') return false;
      const items = query.state.data?.items;
      if (!items || items.some((item) => item.status === 'running')) return 2000;
      return items.some((item) => item.status === 'queued') ? 5000 : false;
    },
  });
  const activeTask = taskQ.data;
  const { devices, query: devicesQ } = useDeliveryDevices(session, workspaceTab !== 'catalog');
  const packages = packagesQ.data?.list ?? [];
  const selectedPkg = packages.find((p) => p.id === selectedPkgId) ?? null;

  function selectPackage(id: number) {
    if (selectedPkgId === id) return;
    setSelectedPkgId(id);
    setSelectedDeviceIds([]);
    setDeployArgs('');
    setDeployCustomCmd('');
    setDeployTimeout('180');
    setCompatibleOnly(true);
  }

  const compatible = (device: DeviceRow) =>
    Boolean(selectedPkg && matchesDeploymentPackage(selectedPkg, device, deployCustomCmd));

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
      if (compatibleOnly && !compatible(d)) return false;
      if (osFilter !== 'all' && normalizeDeploymentPlatform(d.osName) !== osFilter) return false;
      if (archFilter !== 'all' && normalizeDeploymentArch(d.architecture) !== archFilter) return false;
      if (onlineFilter === 'online' && !d.online) return false;
      if (onlineFilter === 'offline' && d.online) return false;
      if (q && !`${d.name} ${d.hostname} ${d.ip} ${d.osName} ${d.architecture}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [devices, deviceFilter, osFilter, archFilter, onlineFilter, selectedPkg, compatibleOnly, deployCustomCmd]);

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
      selectPackage(pkg.id);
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
      selectPackage(res.package.id);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '合并应用失败'),
  });

  const deletePkgMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSoftware/packages/${id}/delete`, { method: 'POST', token }),
    onSuccess: async (_, id) => {
      setDeletePackage(null);
      if (selectedPkgId === id) selectPackage(0);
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
    mutationFn: (body: DeployConfirmation['body']) => api<TaskDetail>('/opsSoftware/deploy', {
      method: 'POST',
      token,
      body,
    }),
    onSuccess: async (result) => {
      queryClient.setQueryData(taskKey(result.task.id), result);
      setActiveTaskId(result.task.id);
      setTaskDrawerOpen(true);
      setConfirmation(null);
      setSelectedDeviceIds([]);
      setWorkspaceTab('tasks');
      appToast.success(`已提交下发任务 #${result.task.id}`);
      await queryClient.invalidateQueries({ queryKey: ['software-tasks'] });
    },
  });

  const toggleExportPkg = (id: number) => {
    setExportSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedSet = new Set(selectedDeviceIds);
  const chosen = devices.filter((device) => selectedSet.has(device.id));
  const onlineCount = chosen.filter((device) => device.online).length;
  const targetsValid = chosen.length === selectedDeviceIds.length && chosen.every(compatible);
  const timeout = Number(deployTimeout);
  const validTimeout = Number.isInteger(timeout) && timeout >= 15 && timeout <= 600;
  const retryDevices = activeTask?.items.filter((item) =>
    item.status === 'failed' && devices.some((device) => device.id === item.deviceId),
  ) ?? [];
  const retryPackage = packages.find((pkg) => pkg.id === activeTask?.task.packageId);

  function confirmDeployment() {
    if (!selectedPkg || !targetsValid || !validTimeout || !chosen.length || chosen.length > 100) return;
    deployMutation.reset();
    setConfirmation({
      name: selectedPkg.name, online: onlineCount, total: chosen.length, retry: false,
      body: { packageId: selectedPkg.id, deviceIds: selectedDeviceIds, installArgs: deployArgs.trim(),
        customCommand: deployCustomCmd.trim(), timeoutSec: timeout },
    });
  }

  function confirmRetry() {
    if (!activeTask || !retryPackage || retryDevices.length === 0) return;
    const ids = new Set(retryDevices.map((item) => item.deviceId));
    deployMutation.reset();
    setConfirmation({
      name: retryPackage.name, total: ids.size,
      online: devices.filter((device) => ids.has(device.id) && device.online).length,
      retry: true, body: { retryTaskId: activeTask.task.id, deviceIds: [...ids] },
    });
  }

  return (
    <PageShell>
      <PageHeader
        title="软件下发"
        subtitle="选择软件与目标终端，并在任务中查看每台终端的安装结果。"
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
            className="max-w-full overflow-x-auto"
            value={workspaceTab}
            onChange={setWorkspaceTab}
            options={[
              { value: 'catalog', label: `软件仓库 (${packages.length})` },
              {
                value: 'deploy',
                label: '选择终端',
              },
              {
                value: 'tasks',
                label: '下发任务',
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
                        className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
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
                              selectPackage(pkg.id);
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
                              deletePkgMutation.reset();
                              setDeletePackage(pkg);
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

          {workspaceTab === 'deploy' && !selectedPkg && (
            <Card className="p-8">
              <Empty title={selectedPkgId ? '所选软件已不可用' : '请选择要下发的软件'}
                action={<Button kind="primary" onClick={() => setWorkspaceTab('catalog')}>返回软件仓库</Button>} />
            </Card>
          )}
          {workspaceTab === 'deploy' && selectedPkg && (
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
              <div className="min-w-0">
                <CardTitle className="text-base">{selectedPkg.name}{selectedPkg.version ? ` · ${selectedPkg.version}` : ''}</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {selectedPkg.artifacts?.length
                    ? selectedPkg.artifacts.map((item) => `${item.platform} / ${item.arch}`).filter((value, index, values) => values.indexOf(value) === index).join(' · ')
                    : `${selectedPkg.platform} / ${selectedPkg.arch}`}
                </p>
              </div>
              <Button kind="secondary" onClick={() => setWorkspaceTab('catalog')}>更换软件</Button>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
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

              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={compatibleOnly}
                  onChange={(event) => setCompatibleOnly(event.target.checked)} />
                仅显示兼容终端
              </label>
              <DeliveryTargets devices={devices} filtered={filteredDevices} selected={selectedDeviceIds}
                onChange={setSelectedDeviceIds} eligible={compatible}
                details={(device) => !compatible(device) && <Badge pill tone="destructive">不兼容</Badge>}
                loading={devicesQ.isPending} error={devicesQ.isError} reload={() => void devicesQ.refetch()} limit={100}
              />

              <details key={selectedPkg.id} className="rounded-lg border border-border-seam p-3">
                <summary className="cursor-pointer text-sm font-medium">高级安装选项</summary>
                <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="deploy-args" className="block text-[11px] text-muted-foreground">临时静默参数（选填）</label>
                  <Input
                    id="deploy-args"
                    value={deployArgs}
                    onChange={(e) => setDeployArgs(e.target.value)}
                    placeholder="留空按软件包默认参数"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="deploy-timeout" className="block text-[11px] text-muted-foreground">超时时间（秒）</label>
                  <Input
                    id="deploy-timeout"
                    type="number"
                    min={15}
                    max={600}
                    value={deployTimeout}
                    onChange={(e) => setDeployTimeout(e.target.value)}
                    placeholder="180"
                  />
                </div>
                <div className="space-y-1 sm:col-span-3">
                  <label htmlFor="deploy-command" className="block text-[11px] text-muted-foreground">临时自定义命令（选填）</label>
                  <Input
                    id="deploy-command"
                    value={deployCustomCmd}
                    onChange={(e) => setDeployCustomCmd(e.target.value)}
                    placeholder="留空则按分系统/架构脚本或默认安装方式执行"
                  />
                </div>
              </div>

              </details>
              {!validTimeout && <Feedback tone="warning" title="超时请填写 15 至 600 秒的整数。" />}
              {!targetsValid && <Feedback tone="warning" title="部分已选终端不可用或与当前软件配置不兼容，请调整选择。" />}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam pt-4">
                <span className="text-sm text-muted-foreground">
                  在线 {onlineCount} 台 · 待上线 {chosen.length - onlineCount} 台
                </span>
                <Button kind="primary" disabled={!selectedDeviceIds.length || !targetsValid || !validTimeout || devicesQ.isError || deployMutation.isPending}
                  onClick={confirmDeployment}>
                  确认下发（{selectedDeviceIds.length} 台）
                </Button>
              </div>
            </CardContent>
          </Card>
          )}
        </div>

        {/* Tab 3: Active Task Result + Recent Tasks */}
        {workspaceTab === 'tasks' && tasksQ.isSuccess && !activeTaskId && tasksQ.data.list.length === 0 && (
          <Card className="p-8">
            <Empty
              title="暂无软件下发任务"
              text="在「软件仓库」选择软件包并点击「下发」后，可在此查看每台终端的任务状态和安装日志。"
              action={
                <Button kind="primary" onClick={() => setWorkspaceTab('catalog')}>
                  前往软件仓库
                </Button>
              }
            />
          </Card>
        )}

        {workspaceTab === 'tasks' && tasksQ.isPending && <p role="status" className="text-sm text-muted-foreground">正在加载下发任务…</p>}
        {workspaceTab === 'tasks' && tasksQ.isError && <div className="flex items-center gap-2"><Feedback tone="destructive" title="任务列表加载失败。" /><Button onClick={() => void tasksQ.refetch()}>重新加载</Button></div>}
        {workspaceTab === 'tasks' && activeTaskId && taskQ.isPending && <p role="status" className="text-sm text-muted-foreground">正在加载任务 #{activeTaskId}…</p>}
        {workspaceTab === 'tasks' && taskQ.isError && <div className="flex items-center gap-2"><Feedback tone="destructive" title="任务详情刷新失败。" /><Button onClick={() => void taskQ.refetch()}>重试</Button></div>}

        {workspaceTab === 'tasks' && activeTask && (
          <Drawer
            open={taskDrawerOpen}
            onOpenChange={setTaskDrawerOpen}
            title={`下发回执 #${activeTask.task.id}`}
            subtitle={activeTask.task.packageName}
            widthClassName="max-w-[780px]"
          >
            <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2 border-b border-border-seam">
              <div className="flex items-center gap-2">
                <CardTitle className="text-sm">
                  下发回执 #{activeTask.task.id} · {activeTask.task.packageName}
                </CardTitle>
                {activeTask.items.some((it) => it.status === 'running' || it.status === 'queued') && <Badge pill tone="info">自动刷新</Badge>}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge pill tone="positive">成功 {activeTask.task.succeeded}</Badge>
                <Badge pill tone="info">执行中 {activeTask.items.filter((item) => item.status === 'running').length}</Badge>
                <Badge pill tone="warning">待上线 {activeTask.task.queued}</Badge>
                <Badge pill tone={activeTask.task.failed > 0 ? 'destructive' : 'neutral'}>失败 {activeTask.task.failed}</Badge>
                {activeTask.task.failed > 0 && (
                  <Button kind="secondary" disabled={!retryPackage || !retryDevices.length || deployMutation.isPending} onClick={confirmRetry}>
                    {!retryPackage ? '软件包已不可用' : retryDevices.length ? `重试失败终端（${retryDevices.length}）` : '没有可重试的终端'}
                  </Button>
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
                      <details className="mt-2">
                        <summary className="cursor-pointer text-sm">查看安装日志</summary>
                      <TerminalLogViewer
                        title={`#${it.deviceId} ${it.deviceName} · 安装终端`}
                        command={it.command}
                        stdout={it.stdout}
                        stderr={it.stderr}
                        running={it.status === 'running'}
                        height={190}
                      />
                      </details>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Drawer>
        )}

        {/* Recent Tasks */}
        {workspaceTab === 'tasks' && (tasksQ.data?.list?.length ?? 0) > 0 && (
          <Card>
            <CardHeader className="border-b border-border-seam">
              <CardTitle className="text-sm">历史下发任务</CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-border-seam pt-2">
              {tasksQ.data!.list.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                  <div>
                    <span className="font-medium text-foreground">#{t.id} {t.packageName}</span>
                    <span className="ml-2 font-mono text-muted-foreground">{t.filename}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge pill tone={t.failed === 0 ? 'positive' : 'warning'}>
                      成功 {t.succeeded} / {t.total}
                    </Badge>
                    {Boolean(t.running) && <Badge pill tone="info">执行中 {t.running}</Badge>}
                    {(t.queued ?? 0) > 0 && <Badge pill tone="warning">待上线 {t.queued}</Badge>}
                    {t.failed > 0 && <Badge pill tone="destructive">失败 {t.failed}</Badge>}
                    <Button
                      kind="quiet"
                      aria-pressed={activeTaskId === t.id}
                      onClick={() => { setActiveTaskId(t.id); setTaskDrawerOpen(true); }}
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

      {confirmation && (
        <ConfirmDialog
          title={confirmation.retry ? '确认重试软件下发' : '确认软件下发'}
          description={`${confirmation.name} · 共 ${confirmation.total} 台，在线 ${confirmation.online} 台，离线 ${confirmation.total - confirmation.online} 台。`}
          confirmText={confirmation.retry ? '提交重试任务' : '提交下发任务'}
          pending={deployMutation.isPending}
          error={deployMutation.error && <Feedback tone="destructive" title={deployMutation.error.message} />}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => deployMutation.mutate(confirmation.body)}
        >
          {confirmation.retry && <p>重试将沿用原任务的安装参数和超时，使用该软件条目当前的安装包与脚本。</p>}
          <p>终端离线时，安装将在恢复上线后执行。</p>
        </ConfirmDialog>
      )}
      {deletePackage && (
        <ConfirmDialog title="删除软件" description={`删除「${deletePackage.name}」后，等待上线的安装任务将无法使用此软件包。`}
          destructive confirmText="删除" pending={deletePkgMutation.isPending}
          error={deletePkgMutation.error && <Feedback title={deletePkgMutation.error.message} />}
          onCancel={() => setDeletePackage(null)} onConfirm={() => deletePkgMutation.mutate(deletePackage.id)} />
      )}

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
            selectPackage(pkg.id);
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
