import { useNavigate } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import type { BatchPowerAction } from '../../api/operations';
import {
  Icon,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '../../components/ui';

export interface DeviceSingleActionHandlers {
  canDetail: boolean;
  canEdit: boolean;
  canAssignLocation: boolean;
  canAssignDepartment: boolean;
  canPower: boolean;
  canExec: boolean;
  canCollect: boolean;
  canStatus: boolean;
  canDelete: boolean;
  returnSearch?: string;
  onEdit?: (device: DeviceRow) => void;
  onRename?: (device: DeviceRow) => void;
  onAssign?: (device: DeviceRow) => void;
  onUpdateClient?: (device: DeviceRow) => void;
  onCollect?: (device: DeviceRow) => void;
  onPower?: (device: DeviceRow, action: BatchPowerAction) => void;
  onToggleStatus?: (device: DeviceRow) => void;
  onDelete?: (device: DeviceRow) => void;
}

export function DeviceActionMenu({
  device,
  handlers,
}: {
  device: DeviceRow;
  handlers: DeviceSingleActionHandlers;
}) {
  const navigate = useNavigate();
  const displayName = device.name || `#${device.id}`;
  const online = Boolean(device.online);
  const canAssign = handlers.canEdit && (handlers.canAssignLocation || handlers.canAssignDepartment);

  const hasManage =
    handlers.canDetail ||
    Boolean(handlers.onEdit && handlers.canEdit) ||
    Boolean(handlers.onRename && handlers.canEdit) ||
    Boolean(handlers.onAssign && canAssign) ||
    Boolean(handlers.onCollect && handlers.canCollect);
  const hasControl =
    handlers.canExec || Boolean(handlers.onPower && handlers.canPower);
  const hasLifecycle =
    Boolean(handlers.onToggleStatus && handlers.canStatus) ||
    Boolean(handlers.onDelete && handlers.canDelete);

  if (!hasManage && !hasControl && !hasLifecycle) return null;

  return (
    // Non-modal: items open modal dialogs, and overlapping modal layers can
    // leave the body stuck with pointer-events: none after the dialog closes.
    <MenuRoot modal={false}>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`更多操作 ${displayName}`}
          title="更多设备操作"
          data-device-action-trigger={device.id}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground"
        >
          <Icon name="more" size={15} />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-44">
        <MenuLabel className="menu-label truncate">{displayName}</MenuLabel>

        {hasManage && (
          <>
            {handlers.canDetail && (
              <MenuItem
                onSelect={() =>
                  navigate(`/devices/${device.id}`, {
                    state: { returnTo: '/devices' + (handlers.returnSearch ?? '') },
                  })
                }
              >
                <Icon name="info" size={14} />
                <span>设备详情</span>
              </MenuItem>
            )}
            {handlers.canEdit && handlers.onEdit && (
              <MenuItem onSelect={() => handlers.onEdit!(device)}>
                <Icon name="settings" size={14} />
                <span>编辑设备信息</span>
              </MenuItem>
            )}
            {handlers.canEdit && handlers.onRename && (
              <MenuItem onSelect={() => handlers.onRename!(device)}>
                <Icon name="edit" size={14} />
                <span>修改名称</span>
              </MenuItem>
            )}
            {canAssign && handlers.onAssign && (
              <MenuItem onSelect={() => handlers.onAssign!(device)}>
                <Icon name="pin" size={14} />
                <span>分配位置与部门</span>
              </MenuItem>
            )}
            {handlers.canEdit && handlers.onUpdateClient && (
              <MenuItem onSelect={() => handlers.onUpdateClient!(device)}>
                <Icon name="download" size={14} />
                <span>更新客户端</span>
              </MenuItem>
            )}
            {handlers.canCollect && handlers.onCollect && (
              <MenuItem disabled={!online} onSelect={() => handlers.onCollect!(device)}>
                <Icon name="cpu" size={14} />
                <span>{online ? '立即采集硬件' : '立即采集硬件（离线）'}</span>
              </MenuItem>
            )}
          </>
        )}

        {hasManage && hasControl && <MenuSeparator className="menu-seam" />}

        {hasControl && (
          <>
            {handlers.canExec && (
              <MenuItem
                onSelect={() => navigate(`/ops/batch?deviceIds=${device.id}&mode=exec`)}
              >
                <Icon name="terminal" size={14} />
                <span>快捷执行命令</span>
              </MenuItem>
            )}
            <MenuItem onSelect={() => navigate(`/ops/chat?deviceId=${device.id}`)}>
              <Icon name="bell" size={14} />
              <span>协助与消息</span>
            </MenuItem>
            {handlers.canPower && handlers.onPower && (
              <>
                <MenuItem onSelect={() => handlers.onPower!(device, 'wol')}>
                  <Icon name="signal" size={14} />
                  <span>网络唤醒 (WOL)</span>
                </MenuItem>
                <MenuItem
                  disabled={!online}
                  onSelect={() => handlers.onPower!(device, 'reboot')}
                >
                  <Icon name="refresh" size={14} />
                  <span>{online ? '重启设备' : '重启设备（离线）'}</span>
                </MenuItem>
                <MenuItem
                  variant="destructive"
                  disabled={!online}
                  onSelect={() => handlers.onPower!(device, 'shutdown')}
                >
                  <Icon name="alert" size={14} />
                  <span>{online ? '关闭设备' : '关闭设备（离线）'}</span>
                </MenuItem>
              </>
            )}
          </>
        )}

        {(hasManage || hasControl) && hasLifecycle && <MenuSeparator className="menu-seam" />}

        {hasLifecycle && (
          <>
            {handlers.canStatus && handlers.onToggleStatus && (
              <MenuItem onSelect={() => handlers.onToggleStatus!(device)}>
                <Icon name={device.status === 1 ? 'eyeOff' : 'check'} size={14} />
                <span>{device.status === 1 ? '停用设备' : '启用设备'}</span>
              </MenuItem>
            )}
            {handlers.canDelete && handlers.onDelete && (
              <MenuItem variant="destructive" onSelect={() => handlers.onDelete!(device)}>
                <Icon name="delete" size={14} />
                <span>删除设备</span>
              </MenuItem>
            )}
          </>
        )}
      </MenuContent>
    </MenuRoot>
  );
}
