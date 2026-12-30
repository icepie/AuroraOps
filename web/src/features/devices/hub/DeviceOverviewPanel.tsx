/* Device Hub Overview Panel: quick remote workspace jumps, operational actions, specs, hardware inventory, and tamper card. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Device } from '../../../api/contracts';
import { batchDevicePower, type BatchPowerAction } from '../../../api/operations';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DescriptionGrid,
  DescriptionItem,
  Icon,
  appToast,
  type IconName,
} from '../../../components/ui';
import { ConfirmDialog } from '../../../components/patterns';
import { DeviceObservedInventorySection } from '../../inventory/ObservedInventoryPanel';
import { DeviceTamperActionsCard } from '../TamperProtectionPanel';
import { missing, timeLabel } from '../device-model';
import type { DeviceModuleId } from './registry';

function DetailCard({ title, fields }: { title: string; fields: [string, string, boolean?][] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-border-seam">
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <DescriptionGrid columns={2}>
        {fields.map(([label, value, mono]) => (
          <DescriptionItem key={label} label={label} value={value} mono={mono} />
        ))}
      </DescriptionGrid>
    </Card>
  );
}

const QUICK_LAUNCH_ITEMS: ReadonlyArray<{
  id: DeviceModuleId;
  label: string;
  desc: string;
  icon: IconName;
  popout: (id: number) => string;
}> = [
  {
    id: 'desktop',
    label: '桌面控制',
    desc: '实时画面与键鼠接管',
    icon: 'monitor',
    popout: (id) => `/ops/desktop?deviceId=${id}`,
  },
  {
    id: 'terminal',
    label: '终端控制',
    desc: '交互式远程命令行',
    icon: 'terminal',
    popout: (id) => `/ops/terminal?deviceId=${id}`,
  },
  {
    id: 'files',
    label: '文件管理',
    desc: '浏览、上传与在线编辑',
    icon: 'folder',
    popout: (id) => `/ops/files?deviceId=${id}`,
  },
  {
    id: 'telemetry',
    label: '性能监控',
    desc: 'CPU / 内存 / 磁盘趋势',
    icon: 'activity',
    popout: (id) => `/ops/telemetry?deviceId=${id}`,
  },
];

export interface DeviceOverviewPanelProps {
  device: Device;
  deviceIdStr: string;
  online: boolean;
  token: string;
  displayGroup: string;
  displayLocation: string;
  displayDepartment: string;
  canEditName: boolean;
  canEditLocation: boolean;
  canEditDepartment: boolean;
  canPower: boolean;
  onSelectModule: (moduleId: DeviceModuleId) => void;
  onOpenRename: () => void;
  onOpenLocation: () => void;
  onOpenDepartment: () => void;
  onUnregistered: () => void;
}

export function DeviceOverviewPanel({
  device,
  deviceIdStr,
  online,
  token,
  displayGroup,
  displayLocation,
  displayDepartment,
  canEditName,
  canEditLocation,
  canEditDepartment,
  canPower,
  onSelectModule,
  onOpenRename,
  onOpenLocation,
  onOpenDepartment,
  onUnregistered,
}: DeviceOverviewPanelProps) {
  const [pendingPower, setPendingPower] = useState<BatchPowerAction | null>(null);
  const [powerBusy, setPowerBusy] = useState(false);

  async function runPower(action: BatchPowerAction) {
    if (!token || powerBusy) return;
    setPowerBusy(true);
    try {
      await batchDevicePower(token, action, [device.id]);
      const label =
        action === 'wol' ? '已发送网络唤醒 (WoL) 魔术包' : action === 'reboot' ? '已下发重启指令' : '已下发关机指令';
      appToast.success(label);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '电源指令执行失败');
    } finally {
      setPowerBusy(false);
      setPendingPower(null);
    }
  }

  return (
    <div className="space-y-4">
      {/* Quick Remote Workspace Launch Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_LAUNCH_ITEMS.map((item) => (
          <div
            key={item.id}
            className="group relative flex items-center justify-between gap-2 rounded-xl border border-border-seam bg-card p-3.5 transition-colors hover:border-border-emphasis hover:bg-state-hover/40"
          >
            <button
              type="button"
              onClick={() => onSelectModule(item.id)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-seam bg-surface-recessed text-foreground transition-colors group-hover:border-primary/40 group-hover:text-primary">
                <Icon name={item.icon} size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">
                  {item.label}
                </span>
                <span className="block truncate text-2xs text-muted-foreground">{item.desc}</span>
              </span>
            </button>
            <Link
              to={item.popout(device.id)}
              title={`独立页面打开${item.label}`}
              aria-label={`独立页面打开${item.label}`}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              <Icon name="out" size={13} />
            </Link>
          </div>
        ))}
      </div>

      {/* Quick Operational Controls */}
      <Card>
        <CardHeader className="border-b border-border-seam py-2.5">
          <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            快捷运维操作
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 p-3">
          <Link to={`/ops/chat?deviceId=${device.id}`} className="inline-flex no-underline">
            <Button kind="secondary">
              <Icon name="bell" size={14} />
              <span>消息协作</span>
            </Button>
          </Link>
          {canEditName && (
            <Button onClick={onOpenRename}>
              <Icon name="edit" size={14} />
              <span>修改名称</span>
            </Button>
          )}
          {canEditLocation && <Button onClick={onOpenLocation}>调整位置</Button>}
          {canEditDepartment && <Button onClick={onOpenDepartment}>调整部门</Button>}

          {canPower && (
            <>
              <span className="mx-1 hidden h-5 w-px bg-border-seam sm:inline-block" />
              <Button
                disabled={powerBusy || !device.macAddress}
                title={device.macAddress ? `唤醒 ${device.macAddress}` : '设备未记录 MAC 地址'}
                onClick={() => void runPower('wol')}
              >
                <Icon name="signal" size={14} />
                <span>网络唤醒 (WoL)</span>
              </Button>
              <Button
                disabled={powerBusy || !online}
                onClick={() => setPendingPower('reboot')}
              >
                <Icon name="refresh" size={14} />
                <span>重启设备</span>
              </Button>
              <Button
                kind="destructive"
                disabled={powerBusy || !online}
                onClick={() => setPendingPower('shutdown')}
              >
                <Icon name="stop" size={14} />
                <span>关闭设备</span>
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      {/* Core Device Information */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <DetailCard
          title="设备信息"
          fields={[
            ['登记编号', `#${device.id}`, true],
            ['主机名', missing(device.hostname), true],
            ['设备类型', missing(device.deviceType)],
            ['分组', displayGroup],
            ['位置', displayLocation],
            ['部门', displayDepartment],
            ['备注', missing(device.remark)],
          ]}
        />
        <DetailCard
          title="系统与网络"
          fields={[
            ['操作系统', missing(device.osName)],
            ['架构', missing(device.architecture), true],
            ['内核', missing(device.kernelVersion), true],
            ['客户端版本', missing(device.clientVersion), true],
            ['IP 地址', missing(device.ip), true],
            ['MAC 地址', missing(device.macAddress), true],
          ]}
        />
        <div className="lg:col-span-2">
          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border-seam">
              <CardTitle>时间记录</CardTitle>
            </CardHeader>
            <DescriptionGrid columns={4}>
              <DescriptionItem label="最近心跳" value={timeLabel(device.heartbeatAt)} />
              <DescriptionItem label="监控上报" value={timeLabel(device.monitorReportedAt)} />
              <DescriptionItem label="登记时间" value={timeLabel(device.createdAt)} />
              <DescriptionItem label="更新时间" value={timeLabel(device.updatedAt)} />
            </DescriptionGrid>
          </Card>
        </div>
        <div className="lg:col-span-2">
          <DeviceObservedInventorySection deviceId={deviceIdStr} />
        </div>
        <div className="lg:col-span-2">
          <DeviceTamperActionsCard
            deviceId={Number(device.id)}
            deviceName={device.name || device.hostname || `#${device.id}`}
            online={online}
            onUnregistered={onUnregistered}
          />
        </div>
      </div>

      <ConfirmDialog
        open={pendingPower === 'reboot' || pendingPower === 'shutdown'}
        title={
          pendingPower === 'reboot'
            ? `重启设备：${device.name || `#${device.id}`}`
            : `关闭设备：${device.name || `#${device.id}`}`
        }
        description={
          pendingPower === 'reboot'
            ? '确认向该远程设备下发重启指令？当前远程会话将会暂时中断。'
            : '确认向该远程设备下发关机指令？关机后需通过物理开机或网络唤醒 (WoL) 恢复。'
        }
        confirmText={pendingPower === 'reboot' ? '确认重启' : '确认关机'}
        destructive={pendingPower === 'shutdown'}
        onCancel={() => setPendingPower(null)}
        onConfirm={() => {
          if (pendingPower) void runPower(pendingPower);
        }}
      />
    </div>
  );
}
