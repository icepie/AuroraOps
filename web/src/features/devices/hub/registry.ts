/* Capability-driven Device Hub module registry & OS platform classifier. */
import type { Device } from '../../../api/contracts';
import type { IconName } from '../../../components/ui';

export type DeviceOsFamily = 'kylin' | 'uos' | 'linux' | 'windows' | 'macos' | 'unknown';

export type DeviceModuleId =
  | 'overview'
  | 'desktop'
  | 'terminal'
  | 'files'
  | 'telemetry'
  | 'network'
  | 'inventory'
  | 'tamper'
  | 'kylin'
  | 'uos'
  | 'windows'
  | 'linux';

export type DeviceModuleGroup = 'overview' | 'remote' | 'system' | 'platform';

export interface DeviceModuleDef {
  id: DeviceModuleId;
  group: DeviceModuleGroup;
  label: string;
  description: string;
  icon: IconName;
  /** Restrict to specific OS families; omitted means all platforms. */
  osFamilies?: DeviceOsFamily[];
  /** Optional RBAC permission gate. */
  requiredPermission?: { path: string; method?: string };
  /** Optional standalone page jump link (opens full workspace route). */
  popoutPath?: (deviceId: number) => string;
  /** Whether the module can still be opened while the device is offline. */
  allowOffline?: boolean;
}

export const DEVICE_MODULE_GROUPS: ReadonlyArray<{ id: DeviceModuleGroup; label: string }> = [
  { id: 'overview', label: '概览与操作' },
  { id: 'remote', label: '远程控制' },
  { id: 'system', label: '系统与安全' },
  { id: 'platform', label: '平台专属' },
];

export const DEVICE_MODULES: ReadonlyArray<DeviceModuleDef> = [
  {
    id: 'overview',
    group: 'overview',
    label: '设备总览',
    description: '核心状态、快捷跳转、电源与常用运维操作',
    icon: 'overview',
    allowOffline: true,
  },
  {
    id: 'desktop',
    group: 'remote',
    label: '桌面控制',
    description: '实时远程桌面接管与画面协助',
    icon: 'monitor',
    popoutPath: (id) => `/ops/desktop?deviceId=${id}`,
    allowOffline: true,
  },
  {
    id: 'terminal',
    group: 'remote',
    label: '终端控制',
    description: '受控交互式远程命令行会话',
    icon: 'terminal',
    popoutPath: (id) => `/ops/terminal?deviceId=${id}`,
    allowOffline: true,
  },
  {
    id: 'files',
    group: 'remote',
    label: '文件管理',
    description: '远程目录浏览、上传下载与在线编辑',
    icon: 'folder',
    popoutPath: (id) => `/ops/files?deviceId=${id}`,
    allowOffline: true,
  },
  {
    id: 'telemetry',
    group: 'remote',
    label: '性能监控',
    description: 'CPU、内存、磁盘与网络实时趋势',
    icon: 'activity',
    popoutPath: (id) => `/ops/telemetry?deviceId=${id}`,
    allowOffline: true,
  },
  {
    id: 'network',
    group: 'system',
    label: '网络管理',
    description: '网卡 IP/DNS 配置、局域网 UDP 救援与自动回滚',
    icon: 'globe',
    allowOffline: true,
  },
  {
    id: 'inventory',
    group: 'system',
    label: '硬件与资产',
    description: '终端硬件观测与资产台账摘要',
    icon: 'device',
    allowOffline: true,
  },
  {
    id: 'tamper',
    group: 'system',
    label: '防篡改保护',
    description: '客户端自保护与安全卸载管控',
    icon: 'shield',
    allowOffline: true,
  },
  {
    id: 'kylin',
    group: 'platform',
    label: '银河麒麟专属',
    description: '激活授权、麒麟原生外设拦截（kysdk-devicesec）、kysec 安全中心与 APT 源',
    icon: 'shield',
    osFamilies: ['kylin'],
    allowOffline: true,
  },
  {
    id: 'uos',
    group: 'platform',
    label: '统信 UOS 专属',
    description: '系统激活、开发者模式、UOS 外设拦截适配与 APT 软件源',
    icon: 'shield',
    osFamilies: ['uos'],
    allowOffline: true,
  },
  {
    id: 'windows',
    group: 'platform',
    label: 'Windows 专属',
    description: 'Windows 原生外设拦截（USBSTOR / 只读）与系统专属策略',
    icon: 'shield',
    osFamilies: ['windows'],
    allowOffline: true,
  },
  {
    id: 'linux',
    group: 'platform',
    label: 'Linux 专属',
    description: '通用 Linux udev/sysfs 外设拦截与软件源配置',
    icon: 'shield',
    osFamilies: ['linux'],
    allowOffline: true,
  },
];

export function detectOsFamily(osName?: string | null): DeviceOsFamily {
  const s = (osName ?? '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (s.includes('kylin') || s.includes('麒麟')) return 'kylin';
  if (s.includes('uos') || s.includes('uniontech') || s.includes('统信') || s.includes('deepin')) {
    return 'uos';
  }
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin') || s.includes('osx')) return 'macos';
  if (
    s.includes('linux') ||
    s.includes('ubuntu') ||
    s.includes('debian') ||
    s.includes('centos') ||
    s.includes('rocky') ||
    s.includes('openeuler') ||
    s.includes('fedora') ||
    s.includes('arch')
  ) {
    return 'linux';
  }
  return 'unknown';
}

export function osFamilyLabel(family: DeviceOsFamily): string {
  switch (family) {
    case 'kylin':
      return '银河麒麟';
    case 'uos':
      return '统信 UOS';
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux';
    default:
      return '未知系统';
  }
}

export function resolveDeviceModules(
  device: Pick<Device, 'osName'> | undefined,
  can?: (path: string, method?: string) => boolean,
): DeviceModuleDef[] {
  const family = detectOsFamily(device?.osName);
  return DEVICE_MODULES.filter((mod) => {
    if (mod.osFamilies && !mod.osFamilies.includes(family)) return false;
    if (mod.requiredPermission && can && !can(mod.requiredPermission.path, mod.requiredPermission.method)) {
      return false;
    }
    return true;
  });
}

export function isValidDeviceModuleId(value?: string): value is DeviceModuleId {
  return Boolean(value && DEVICE_MODULES.some((m) => m.id === value));
}
