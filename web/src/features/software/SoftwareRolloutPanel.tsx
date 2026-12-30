import type { DeviceRow } from '../../api/contracts';
import { DeliveryStickyPane, DeliveryTargets } from '../../components/patterns/delivery';
import { SearchField, SingleSelect } from '../../components/patterns';
import { Badge, Button, Empty, Feedback, Icon, Input } from '../../components/ui';
import type { SoftwarePackage } from './SoftwareEditorDialog';

export interface SoftwareRolloutPanelProps {
  selectedPkg: SoftwarePackage | null;
  selectedPkgId: number;
  onClearSelection: () => void;
  onBackToCatalog: () => void;
  onEditPackage: (pkg: SoftwarePackage) => void;
  devices: DeviceRow[];
  filteredDevices: DeviceRow[];
  selectedDeviceIds: number[];
  onChangeSelectedDeviceIds: (ids: number[]) => void;
  compatible: (device: DeviceRow) => boolean;
  compatibleCount: number;
  compatibleOnlineCount: number;
  devicesLoading: boolean;
  devicesError: boolean;
  onReloadDevices: () => void;
  deviceFilter: string;
  onDeviceFilterChange: (v: string) => void;
  osFilter: string;
  onOsFilterChange: (v: string) => void;
  archFilter: string;
  onArchFilterChange: (v: string) => void;
  onlineFilter: string;
  onOnlineFilterChange: (v: string) => void;
  compatibleOnly: boolean;
  onCompatibleOnlyChange: (v: boolean) => void;
  deployArgs: string;
  onDeployArgsChange: (v: string) => void;
  deployCustomCmd: string;
  onDeployCustomCmdChange: (v: string) => void;
  deployTimeout: string;
  onDeployTimeoutChange: (v: string) => void;
  validTimeout: boolean;
  targetsValid: boolean;
  onlineSelectedCount: number;
  totalSelectedCount: number;
  deployPending: boolean;
  onConfirmDeployment: () => void;
  onOpenTasks?: () => void;
}

export function SoftwareRolloutPanel({
  selectedPkg,
  selectedPkgId,
  onClearSelection,
  onBackToCatalog,
  onEditPackage,
  devices,
  filteredDevices,
  selectedDeviceIds,
  onChangeSelectedDeviceIds,
  compatible,
  compatibleCount,
  compatibleOnlineCount,
  devicesLoading,
  devicesError,
  onReloadDevices,
  deviceFilter,
  onDeviceFilterChange,
  osFilter,
  onOsFilterChange,
  archFilter,
  onArchFilterChange,
  onlineFilter,
  onOnlineFilterChange,
  compatibleOnly,
  onCompatibleOnlyChange,
  deployArgs,
  onDeployArgsChange,
  deployCustomCmd,
  onDeployCustomCmdChange,
  deployTimeout,
  onDeployTimeoutChange,
  validTimeout,
  targetsValid,
  onlineSelectedCount,
  totalSelectedCount,
  deployPending,
  onConfirmDeployment,
  onOpenTasks,
}: SoftwareRolloutPanelProps) {
  if (!selectedPkg) {
    return (
      <DeliveryStickyPane
        stickyAt="xl"
        header={
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground">下发编排台</span>
            <Button kind="quiet" className="h-7 px-2 text-xs xl:hidden" onClick={onBackToCatalog}>
              返回软件仓库
            </Button>
          </div>
        }
      >
        <div className="py-8">
          <Empty
            title={selectedPkgId ? '所选软件已不可用' : '请选择要下发的软件'}
            text="在左侧软件仓库点击任意软件卡片或「下发」按钮，即可在此筛选兼容终端并一键提交下发任务。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button kind="primary" className="xl:hidden" onClick={onBackToCatalog}>
                  返回软件仓库
                </Button>
                {onOpenTasks && (
                  <Button kind="secondary" onClick={onOpenTasks}>
                    查看历史下发任务
                  </Button>
                )}
              </div>
            }
          />
        </div>
      </DeliveryStickyPane>
    );
  }

  const platformsSummary = selectedPkg.artifacts?.length
    ? Array.from(new Set(selectedPkg.artifacts.map((item) => `${item.platform} / ${item.arch}`))).join(' · ')
    : `${selectedPkg.platform} / ${selectedPkg.arch}`;

  return (
    <DeliveryStickyPane
      stickyAt="xl"
      header={
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border-seam bg-surface-recessed">
                {selectedPkg.iconData ? (
                  <img
                    src={selectedPkg.iconData}
                    alt={selectedPkg.name}
                    className="size-full object-contain p-1"
                  />
                ) : (
                  <Icon name="file" size={16} className="text-muted-foreground" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {selectedPkg.name}
                  {selectedPkg.version ? ` · ${selectedPkg.version}` : ''}
                </h2>
                <p className="truncate text-[11px] text-muted-foreground">{platformsSummary}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                kind="quiet"
                className="h-7 px-2 text-xs"
                onClick={() => onEditPackage(selectedPkg)}
              >
                编辑
              </Button>
              <Button
                kind="secondary"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  onClearSelection();
                  onBackToCatalog();
                }}
              >
                更换软件
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <Badge pill tone="info">
              兼容终端 {compatibleCount} 台
            </Badge>
            <Badge pill tone="positive">
              其中在线 {compatibleOnlineCount} 台
            </Badge>
          </div>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            在线 <strong className="text-foreground">{onlineSelectedCount}</strong> 台 · 待上线{' '}
            <strong className="text-foreground">{totalSelectedCount - onlineSelectedCount}</strong> 台
          </span>
          <Button
            kind="primary"
            disabled={
              !selectedDeviceIds.length ||
              !targetsValid ||
              !validTimeout ||
              devicesError ||
              deployPending
            }
            onClick={onConfirmDeployment}
          >
            确认下发（{selectedDeviceIds.length} 台）
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <SearchField
          value={deviceFilter}
          onChange={onDeviceFilterChange}
          onClear={() => onDeviceFilterChange('')}
          placeholder="筛选设备名、IP 或主机名…"
          ariaLabel="筛选目标设备"
        />

        <div className="grid grid-cols-3 gap-1.5">
          <SingleSelect
            id="deploy-os-filter"
            label="系统"
            size="compact"
            value={osFilter}
            options={[
              { value: 'all', label: '全部系统' },
              { value: 'windows', label: 'Windows' },
              { value: 'linux', label: 'Linux / 信创' },
              { value: 'macos', label: 'macOS' },
            ]}
            onValueChange={(v) => onOsFilterChange(String(v))}
          />
          <SingleSelect
            id="deploy-arch-filter"
            label="架构"
            size="compact"
            value={archFilter}
            options={[
              { value: 'all', label: '全部架构' },
              { value: 'amd64', label: 'amd64' },
              { value: 'arm64', label: 'arm64' },
              { value: 'loong64', label: 'loong64' },
            ]}
            onValueChange={(v) => onArchFilterChange(String(v))}
          />
          <SingleSelect
            id="deploy-online-filter"
            label="状态"
            size="compact"
            value={onlineFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'online', label: '仅在线' },
              { value: 'offline', label: '仅离线' },
            ]}
            onValueChange={(v) => onOnlineFilterChange(String(v))}
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={compatibleOnly}
            onChange={(event) => onCompatibleOnlyChange(event.target.checked)}
          />
          <span>仅显示兼容终端</span>
        </label>

        <DeliveryTargets
          compact
          scrollClassName="max-h-[300px] overflow-y-auto"
          devices={devices}
          filtered={filteredDevices}
          selected={selectedDeviceIds}
          onChange={onChangeSelectedDeviceIds}
          eligible={compatible}
          details={(device) => !compatible(device) && <Badge pill tone="destructive">不兼容</Badge>}
          loading={devicesLoading}
          error={devicesError}
          reload={onReloadDevices}
          limit={100}
        />

        <details key={selectedPkg.id} className="rounded-lg border border-border-seam bg-surface-recessed p-2.5">
          <summary className="cursor-pointer text-xs font-medium text-foreground">
            高级安装选项
          </summary>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="deploy-args" className="block text-[11px] text-muted-foreground">
                临时静默参数（选填）
              </label>
              <Input
                id="deploy-args"
                value={deployArgs}
                onChange={(e) => onDeployArgsChange(e.target.value)}
                placeholder="留空按默认参数"
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="deploy-timeout" className="block text-[11px] text-muted-foreground">
                超时（秒）
              </label>
              <Input
                id="deploy-timeout"
                type="number"
                min={15}
                max={600}
                value={deployTimeout}
                onChange={(e) => onDeployTimeoutChange(e.target.value)}
                placeholder="180"
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1 sm:col-span-3">
              <label htmlFor="deploy-command" className="block text-[11px] text-muted-foreground">
                临时自定义命令（选填）
              </label>
              <Input
                id="deploy-command"
                value={deployCustomCmd}
                onChange={(e) => onDeployCustomCmdChange(e.target.value)}
                placeholder="留空按分系统/架构脚本执行"
                className="h-8 text-xs"
              />
            </div>
          </div>
        </details>

        {!validTimeout && <Feedback tone="warning" title="超时请填写 15 至 600 秒的整数。" />}
        {!targetsValid && (
          <Feedback tone="warning" title="部分已选终端不可用或与当前软件配置不兼容，请调整选择。" />
        )}
      </div>
    </DeliveryStickyPane>
  );
}
