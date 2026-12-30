import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import type { DeviceRow } from '../../api/contracts';
import { ConfirmDialog, PageContent, PageHeader, PageShell } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Feedback,
  Icon,
  SegmentedControl,
} from '../../components/ui';
import { useSession } from '../../state/session';
import {
  DeliverySplitWorkspace,
  ServerFilePickerDialog,
  useDeliveryDevices,
} from '../../components/patterns/delivery';
import {
  matchesDeploymentPackage,
  normalizeDeploymentArch,
  normalizeDeploymentPlatform,
} from './deployment-compatibility';
import { SoftwareEditorDialog, type SoftwarePackage } from './SoftwareEditorDialog';
import { SoftwareCatalogPanel } from './SoftwareCatalogPanel';
import { SoftwareRolloutPanel } from './SoftwareRolloutPanel';
import { SoftwareTasksPanel } from './SoftwareTasksPanel';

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

type TaskDetail = { task: SoftwareTask; items: SoftwareTaskItem[] };
type DeployConfirmation = {
  name: string;
  online: number;
  total: number;
  retry: boolean;
  body:
    | { packageId: number; deviceIds: number[]; installArgs: string; customCommand: string; timeoutSec: number }
    | { retryTaskId: number; deviceIds: number[] };
};

export function SoftwareDeployPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();
  const api = createApiClient(window.location.href);

  // Top-level workspace view: 'distribute' (split catalog + rollout) or 'tasks' (master-detail tasks)
  const [workspaceView, setWorkspaceView] = useState<'distribute' | 'tasks'>('distribute');
  // Narrow screen (< xl) pane toggle within 'distribute'
  const [mobileDistributePane, setMobileDistributePane] = useState<'catalog' | 'rollout'>('catalog');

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

  const packagesQ = useQuery({
    queryKey: ['software-packages', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwarePackage[] }>('/opsSoftware/packages', { token, signal }),
    enabled: Boolean(token),
  });

  const tasksQ = useQuery({
    queryKey: ['software-tasks', session?.id],
    queryFn: ({ signal }) => api<{ list: SoftwareTask[] }>('/opsSoftware/tasks', { token, signal }),
    enabled: Boolean(token) && workspaceView === 'tasks',
    refetchInterval: (query) =>
      workspaceView === 'tasks' &&
      (!query.state.data ||
        query.state.data.list.some((task) => task.status === 'running' || task.status === 'queued'))
        ? 5000
        : false,
  });

  // Auto-select latest task when entering Tasks view if none selected
  useEffect(() => {
    if (workspaceView !== 'tasks') return;
    if (activeTaskId !== null) return;
    const first = tasksQ.data?.list?.[0];
    if (first) setActiveTaskId(first.id);
  }, [workspaceView, activeTaskId, tasksQ.data?.list]);

  const taskKey = (id: number | null) => ['software-task', session?.id, id] as const;
  const taskQ = useQuery({
    queryKey: taskKey(activeTaskId),
    queryFn: ({ signal }) => api<TaskDetail>(`/opsSoftware/tasks/${activeTaskId}`, { token, signal }),
    enabled: Boolean(token && activeTaskId) && workspaceView === 'tasks',
    refetchInterval: (query) => {
      if (workspaceView !== 'tasks') return false;
      const items = query.state.data?.items;
      if (!items || items.some((item) => item.status === 'running')) return 2000;
      return items.some((item) => item.status === 'queued') ? 5000 : false;
    },
  });
  const activeTask = taskQ.data;

  const { devices, query: devicesQ } = useDeliveryDevices(
    session,
    workspaceView === 'tasks' || selectedPkgId > 0,
  );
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

  const compatibleDevices = useMemo(
    () => (selectedPkg ? devices.filter(compatible) : []),
    [devices, selectedPkg, deployCustomCmd],
  );
  const compatibleOnlineCount = useMemo(
    () => compatibleDevices.filter((d) => d.online).length,
    [compatibleDevices],
  );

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
      setMobileDistributePane('rollout');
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
      appToast.success(
        `已合并 ${res.merged} 个应用到「${res.package.name}」（共 ${res.package.artifacts?.length ?? 0} 个安装包）`,
      );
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
      setExportSelectedIds((prev) => prev.filter((x) => x !== id));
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
    mutationFn: (body: DeployConfirmation['body']) =>
      api<TaskDetail>('/opsSoftware/deploy', {
        method: 'POST',
        token,
        body,
      }),
    onSuccess: async (result) => {
      queryClient.setQueryData(taskKey(result.task.id), result);
      setActiveTaskId(result.task.id);
      setConfirmation(null);
      setSelectedDeviceIds([]);
      setWorkspaceView('tasks');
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
  const retryDevices =
    activeTask?.items.filter(
      (item) => item.status === 'failed' && devices.some((device) => device.id === item.deviceId),
    ) ?? [];
  const retryPackage = packages.find((pkg) => pkg.id === activeTask?.task.packageId);

  function confirmDeployment() {
    if (!selectedPkg || !targetsValid || !validTimeout || !chosen.length || chosen.length > 100) return;
    deployMutation.reset();
    setConfirmation({
      name: selectedPkg.name,
      online: onlineCount,
      total: chosen.length,
      retry: false,
      body: {
        packageId: selectedPkg.id,
        deviceIds: selectedDeviceIds,
        installArgs: deployArgs.trim(),
        customCommand: deployCustomCmd.trim(),
        timeoutSec: timeout,
      },
    });
  }

  function confirmRetry() {
    if (!activeTask || !retryPackage || retryDevices.length === 0) return;
    const ids = new Set(retryDevices.map((item) => item.deviceId));
    deployMutation.reset();
    setConfirmation({
      name: retryPackage.name,
      total: ids.size,
      online: devices.filter((device) => ids.has(device.id) && device.online).length,
      retry: true,
      body: { retryTaskId: activeTask.task.id, deviceIds: [...ids] },
    });
  }

  return (
    <PageShell>
      <PageHeader
        title="软件下发"
        subtitle="左侧浏览软件仓库、右侧实时编排目标终端与参数，并在任务视图同屏追踪逐台安装日志。"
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
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button kind="secondary" disabled={importMutation.isPending}>
                  <Icon name="more" size={14} />
                  <span>更多</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => importInputRef.current?.click()}>
                  <Icon name="download" size={13} />
                  <span>导入配置包 (.aospkg)</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setServerPickerOpen(true)}>
                  <Icon name="folder" size={13} />
                  <span>从服务端文件导入</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button kind="secondary" onClick={() => setServerPickerOpen(true)}>
              <Icon name="folder" size={14} />
              <span>服务端文件</span>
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
        {/* Top 2-View Switcher + Fleet Summary */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-seam bg-card px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<'distribute' | 'tasks'>
              ariaLabel="软件下发工作区切换"
              className="max-w-full overflow-x-auto"
              value={workspaceView}
              onChange={setWorkspaceView}
              options={[
                { value: 'distribute', label: `软件分发 (${packages.length})` },
                { value: 'tasks', label: '下发任务' },
              ]}
            />

            {/* Narrow-screen sub-toggle inside Distribute view */}
            {workspaceView === 'distribute' && (
              <div className="xl:hidden">
                <SegmentedControl<'catalog' | 'rollout'>
                  ariaLabel="窄屏分栏切换"
                  value={mobileDistributePane}
                  onChange={setMobileDistributePane}
                  options={[
                    { value: 'catalog', label: '软件仓库' },
                    {
                      value: 'rollout',
                      label: selectedPkg ? `选择终端 (${selectedDeviceIds.length})` : '选择终端',
                    },
                  ]}
                />
              </div>
            )}
          </div>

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

        {/* View 1: Split Catalog + Rollout Workbench */}
        {workspaceView === 'distribute' && (
          <DeliverySplitWorkspace
            ratio="main-inspector"
            hidePrimaryBelowBreakpoint={mobileDistributePane !== 'catalog'}
            hideSecondaryBelowBreakpoint={mobileDistributePane !== 'rollout'}
            primary={
              <SoftwareCatalogPanel
                packages={packages}
                visiblePackages={visiblePackages}
                packagesPending={packagesQ.isPending}
                packagesError={packagesQ.isError}
                packagesErrorMessage={
                  packagesQ.error instanceof Error ? packagesQ.error.message : undefined
                }
                onRefetchPackages={() => void packagesQ.refetch()}
                catFilter={catFilter}
                onCatFilterChange={setCatFilter}
                categoryCounts={categoryCounts}
                pkgSearch={pkgSearch}
                onPkgSearchChange={setPkgSearch}
                selectedPkgId={selectedPkgId}
                onSelectForDeploy={(pkg) => {
                  selectPackage(pkg.id);
                  setMobileDistributePane('rollout');
                }}
                onEditPackage={(pkg) => {
                  setEditingPkg(pkg);
                  setEditorOpen(true);
                }}
                onDeletePackage={(pkg) => {
                  deletePkgMutation.reset();
                  setDeletePackage(pkg);
                }}
                onReinspectPackage={(pkg) => reinspectPkgMutation.mutate(pkg.id)}
                reinspectPending={reinspectPkgMutation.isPending}
                exportSelectedIds={exportSelectedIds}
                onToggleExportPkg={toggleExportPkg}
                onToggleSelectAllVisible={() =>
                  setExportSelectedIds((prev) =>
                    visiblePackages.every((p) => prev.includes(p.id))
                      ? []
                      : visiblePackages.map((p) => p.id),
                  )
                }
                onClearExportSelection={() => setExportSelectedIds([])}
                onExportPackages={(ids) => exportMutation.mutate(ids)}
                exportPending={exportMutation.isPending}
                onMergePackages={(ids) => mergeMutation.mutate(ids)}
                mergePending={mergeMutation.isPending}
              />
            }
            secondary={
              <SoftwareRolloutPanel
                selectedPkg={selectedPkg}
                selectedPkgId={selectedPkgId}
                onClearSelection={() => selectPackage(0)}
                onBackToCatalog={() => setMobileDistributePane('catalog')}
                onEditPackage={(pkg) => {
                  setEditingPkg(pkg);
                  setEditorOpen(true);
                }}
                devices={devices}
                filteredDevices={filteredDevices}
                selectedDeviceIds={selectedDeviceIds}
                onChangeSelectedDeviceIds={setSelectedDeviceIds}
                compatible={compatible}
                compatibleCount={compatibleDevices.length}
                compatibleOnlineCount={compatibleOnlineCount}
                devicesLoading={devicesQ.isPending}
                devicesError={devicesQ.isError}
                onReloadDevices={() => void devicesQ.refetch()}
                deviceFilter={deviceFilter}
                onDeviceFilterChange={setDeviceFilter}
                osFilter={osFilter}
                onOsFilterChange={setOsFilter}
                archFilter={archFilter}
                onArchFilterChange={setArchFilter}
                onlineFilter={onlineFilter}
                onOnlineFilterChange={setOnlineFilter}
                compatibleOnly={compatibleOnly}
                onCompatibleOnlyChange={setCompatibleOnly}
                deployArgs={deployArgs}
                onDeployArgsChange={setDeployArgs}
                deployCustomCmd={deployCustomCmd}
                onDeployCustomCmdChange={setDeployCustomCmd}
                deployTimeout={deployTimeout}
                onDeployTimeoutChange={setDeployTimeout}
                validTimeout={validTimeout}
                targetsValid={targetsValid}
                onlineSelectedCount={onlineCount}
                totalSelectedCount={chosen.length}
                deployPending={deployMutation.isPending}
                onConfirmDeployment={confirmDeployment}
                onOpenTasks={() => setWorkspaceView('tasks')}
              />
            }
          />
        )}

        {/* View 2: Master-Detail Tasks & Real-Time Logs */}
        {workspaceView === 'tasks' && (
          <SoftwareTasksPanel
            tasks={tasksQ.data?.list ?? []}
            tasksPending={tasksQ.isPending}
            tasksError={tasksQ.isError}
            onRefetchTasks={() => void tasksQ.refetch()}
            activeTaskId={activeTaskId}
            onSelectTask={setActiveTaskId}
            activeTask={activeTask}
            taskPending={taskQ.isPending}
            taskError={taskQ.isError}
            onRefetchTask={() => void taskQ.refetch()}
            retryPackage={retryPackage}
            retryDevicesCount={retryDevices.length}
            deployPending={deployMutation.isPending}
            onConfirmRetry={confirmRetry}
            onGoToCatalog={() => setWorkspaceView('distribute')}
          />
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
          {confirmation.retry && (
            <p>重试将沿用原任务的安装参数和超时，使用该软件条目当前的安装包与脚本。</p>
          )}
          <p>终端离线时，安装将在恢复上线后执行。</p>
        </ConfirmDialog>
      )}

      {deletePackage && (
        <ConfirmDialog
          title="删除软件"
          description={`删除「${deletePackage.name}」后，等待上线的安装任务将无法使用此软件包。`}
          destructive
          confirmText="删除"
          pending={deletePkgMutation.isPending}
          error={deletePkgMutation.error && <Feedback title={deletePkgMutation.error.message} />}
          onCancel={() => setDeletePackage(null)}
          onConfirm={() => deletePkgMutation.mutate(deletePackage.id)}
        />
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
