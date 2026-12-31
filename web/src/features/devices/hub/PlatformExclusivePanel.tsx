/* Platform-exclusive management & OS-adapted peripheral interception panel:
 * Unified clean row-list + segmented-control layout tailored per OS family:
 * - Kylin (银河麒麟): native `com.kylin.kysdk.devicesec` rows (instant D-Bus toggle) + `udev/sysfs` fine rows (USB storage read-only/whitelist, camera/audio, other USB) + `ksc_devctl.xml` whitelist + kysec mode + APT sources
 * - Windows: native `USBSTOR` / `WriteProtect` row + roadmap rows for upcoming Windows adapters
 * - UOS (统信 UOS): license, developer mode, UOS peripheral policy list + APT sources
 * - Linux (generic): distro/kernel info, udev/sysfs peripheral policy list + APT sources
 */
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Device } from '../../../api/contracts';
import { createApiClient } from '../../../api/client';
import {
  getPeripheralControlPolicy,
  savePeripheralControlPolicy,
  type PeripheralControlMode,
  type PeripheralControlRule,
} from '../../../api/inventory';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  Icon,
  PendingRows,
  SegmentedControl,
  Textarea,
  appToast,
  cn,
} from '../../../components/ui';
import { ConfirmDialog } from '../../../components/patterns';
import { PeripheralPolicyPanel } from '../../assets/PeripheralControlPanels';

const request = () => createApiClient(window.location.href);

export type ExclusivePlatform = 'kylin' | 'uos' | 'windows' | 'linux';

interface KylinDeviceSecItem {
  target: string;
  label: string;
  description: string;
  enabled?: boolean | null;
  supported: boolean;
}

interface KscWhitelistItem {
  label?: string;
  vid?: string;
  pid?: string;
  serialNo?: string;
}

interface KylinDeviceSecSnapshot {
  available: boolean;
  daemon?: string;
  items?: KylinDeviceSecItem[];
  kscWhitelist?: KscWhitelistItem[];
  udevRuleActive?: boolean;
}

interface KylinInfo {
  osPretty?: string;
  activationStatus?: string;
  activationDetail?: string;
  kysecStatus?: string;
  kysecRaw?: string;
  aptSources?: string;
  deviceSec?: KylinDeviceSecSnapshot;
}

interface UosInfo {
  osPretty?: string;
  activationStatus?: string;
  activationDetail?: string;
  developerMode?: boolean;
  aptSources?: string;
  peripheralEngine?: string;
  udevRuleActive?: boolean;
}

interface WindowsInfo {
  osPretty?: string;
  usbStorageMode?: 'allow' | 'read_only' | 'block' | 'unknown' | string;
  usbstorStart?: number | null;
  writeProtect?: number | null;
  peripheralEngine?: string;
}

interface LinuxInfo {
  osPretty?: string;
  kernel?: string;
  peripheralEngine?: string;
  udevRuleActive?: boolean;
  aptSources?: string;
}

const KYSEC_MODES = [
  { value: 'normal', label: '正常保护 (enable)', desc: '标准强制安全拦截模式（由 disabled 恢复需重启）' },
  { value: 'softmode', label: '软模式 (softmode)', desc: '放行执行并记录安全审计日志（由 disabled 恢复需重启）' },
  { value: 'warning', label: '执行警告 (exectl warning)', desc: '仅将应用执行控制设为弹窗警告（需 KySec 已启用）' },
  { value: 'off', label: '关闭保护 (disable)', desc: '立即卸载 kysec 保护（再次开启需重启终端）' },
] as const;

const KYLIN_UDEV_ROWS: ReadonlyArray<{
  category: string;
  label: string;
  description: string;
  supportsReadOnly?: boolean;
}> = [
  {
    category: 'usb_storage',
    label: 'U 盘 / 移动存储',
    description: 'U 盘、移动硬盘、读卡器等大容量 USB 存储设备（自动合并安全中心白名单）',
    supportsReadOnly: true,
  },
  {
    category: 'usb_network',
    label: '便携网络设备 / 手机 USB 共享网络',
    description: '手机 USB 共享网络（RNDIS/CDC-ECM）、随身 Wi-Fi 与 USB 网卡',
  },
  {
    category: 'camera_audio',
    label: '摄像头 / 录音设备',
    description: '外接 UVC 摄像头、USB 麦克风与录音外设',
  },
  {
    category: 'usb_device',
    label: '其他 USB 外设',
    description: '扫码枪、USB 串口与其他未归类外设（键鼠 HID 与 UKey 自动豁免）',
  },
];

const WINDOWS_PLANNED_ROWS: ReadonlyArray<{
  key: string;
  label: string;
  description: string;
}> = [
  {
    key: 'mtp_ptp',
    label: '手机 / 便携设备 (WPD/MTP)',
    description: 'Windows WPD 策略（Deny_Read / Deny_Write）待实机适配',
  },
  {
    key: 'printer',
    label: 'USB 本地打印机',
    description: 'Windows 设备安装限制与打印队列管控待实机适配',
  },
  {
    key: 'optical_drive',
    label: '光驱 / 刻录机 (CD/DVD)',
    description: 'Windows Cdrom / RemovableStorageDevices 策略待实机适配',
  },
  {
    key: 'bluetooth',
    label: '蓝牙外设',
    description: 'Windows 蓝牙服务与文件传输通道管控待实机适配',
  },
  {
    key: 'camera_audio',
    label: '摄像头 / 录音设备',
    description: 'Windows 隐私策略与音频/视频外设管控待实机适配',
  },
];

const MODE_LABELS: Record<PeripheralControlMode, string> = {
  audit_only: '仅审计',
  read_only: '只读',
  whitelist_only: '仅白名单',
  block_all: '禁止接入',
};

const PLATFORM_TITLES: Record<ExclusivePlatform, string> = {
  kylin: '银河麒麟（Kylin）专属管控',
  uos: '统信 UOS 专属管控',
  windows: 'Windows 专属管控',
  linux: 'Linux 专属管控',
};

export function PlatformExclusivePanel({
  device,
  platform,
  online,
  token,
  canManagePeripheral = true,
}: {
  device: Device;
  platform: ExclusivePlatform;
  online: boolean;
  token: string;
  canManagePeripheral?: boolean;
}) {
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kylinInfo, setKylinInfo] = useState<KylinInfo | null>(null);
  const [uosInfo, setUosInfo] = useState<UosInfo | null>(null);
  const [windowsInfo, setWindowsInfo] = useState<WindowsInfo | null>(null);
  const [linuxInfo, setLinuxInfo] = useState<LinuxInfo | null>(null);
  const [aptDraft, setAptDraft] = useState('');
  const [aptOutput, setAptOutput] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [pendingKysecMode, setPendingKysecMode] = useState<string | null>(null);
  const [pendingKylinDevSec, setPendingKylinDevSec] = useState<{
    target: string;
    label: string;
    enabled: boolean;
  } | null>(null);
  const [pendingWindowsUsbMode, setPendingWindowsUsbMode] = useState<string | null>(null);

  // Device-level fine peripheral policy (used for Kylin udev/sysfs rows: USB storage, usb_network, camera_audio, usb_device)
  const kylinPolicyQ = useQuery({
    queryKey: ['peripheral-control-policy', 'device', device.id],
    queryFn: ({ signal }) => getPeripheralControlPolicy(token, 'device', device.id, signal),
    enabled: Boolean(token && platform === 'kylin'),
  });
  const [kylinUdevRules, setKylinUdevRules] = useState<Record<string, PeripheralControlMode>>({});
  const [kylinUdevDirty, setKylinUdevDirty] = useState(false);

  useEffect(() => {
    const p = kylinPolicyQ.data;
    if (!p) return;
    const map: Record<string, PeripheralControlMode> = {};
    for (const r of p.rules) {
      map[r.category] = r.mode;
    }
    setKylinUdevRules(map);
    setKylinUdevDirty(false);
  }, [kylinPolicyQ.data]);

  const saveKylinUdevMutation = useMutation({
    mutationFn: () => {
      const existing = kylinPolicyQ.data?.rules ?? [];
      const merged = new Map<string, PeripheralControlMode>();
      for (const r of existing) merged.set(r.category, r.mode);
      for (const row of KYLIN_UDEV_ROWS) {
        merged.set(row.category, kylinUdevRules[row.category] ?? 'audit_only');
      }
      const payloadRules: PeripheralControlRule[] = Array.from(merged.entries()).map(
        ([category, mode]) => ({ category, mode }),
      );
      return savePeripheralControlPolicy(token, {
        scopeType: 'device',
        scopeId: device.id,
        enabled: true,
        preferKylinKsc: true,
        rules: payloadRules,
      });
    },
    onSuccess: (res) => {
      setKylinUdevDirty(false);
      void queryClient.invalidateQueries({
        queryKey: ['peripheral-control-policy', 'device', device.id],
      });
      appToast.success(
        res.pushedCount > 0
          ? '银河麒麟精细外设规则已保存并实时下发到终端'
          : '银河麒麟精细外设规则已保存（终端上线后自动生效）',
      );
      void loadInfo();
    },
    onError: (err) =>
      appToast.error(err instanceof Error ? err.message : '保存银河麒麟精细外设规则失败'),
  });

  const loadInfo = useCallback(async () => {
    if (!token || !device.id || !online) return;
    setLoading(true);
    setError('');
    try {
      const res = await request()<KylinInfo & UosInfo & WindowsInfo & LinuxInfo>(
        '/opsDevice/platform/info',
        {
          token,
          query: { id: String(device.id), platform },
        },
      );
      if (platform === 'kylin') setKylinInfo(res);
      else if (platform === 'uos') setUosInfo(res);
      else if (platform === 'windows') setWindowsInfo(res);
      else setLinuxInfo(res);
      if (typeof res.aptSources === 'string') {
        setAptDraft(res.aptSources);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取平台专属信息失败');
    } finally {
      setLoading(false);
    }
  }, [token, device.id, online, platform]);

  useEffect(() => {
    setKylinInfo(null);
    setUosInfo(null);
    setWindowsInfo(null);
    setLinuxInfo(null);
    setAptOutput('');
    setError('');
    if (online) {
      void loadInfo();
    }
  }, [device.id, platform, online, loadInfo]);

  async function runKysecChange(mode: string) {
    setBusyAction('kysec');
    try {
      const res = await request()<{ message?: string; rebootRequired?: boolean }>(
        '/opsDevice/platform/action',
        {
          token,
          method: 'POST',
          body: { deviceId: device.id, action: 'kylin.kysec_set', mode },
        },
      );
      if (res.rebootRequired) {
        appToast.warning(res.message || '已写入 KySec 开机配置，重启终端后生效');
      } else {
        appToast.success(res.message || `kysec 已切换为 ${mode}`);
      }
      setPendingKysecMode(null);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '切换 kysec 模式失败');
    } finally {
      setBusyAction('');
    }
  }

  async function runKylinDeviceSecToggle(target: string, enabled: boolean) {
    setBusyAction(`kylin_devsec:${target}`);
    try {
      const res = await request()<{ message?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: { deviceId: device.id, action: 'kylin.devicesec_set', target, enabled },
      });
      appToast.success(res.message || '麒麟原生外设管控状态已更新');
      setPendingKylinDevSec(null);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '修改麒麟原生外设管控失败');
    } finally {
      setBusyAction('');
    }
  }

  async function runWindowsUsbChange(mode: string) {
    setBusyAction(`win_usb:${mode}`);
    try {
      const res = await request()<{ message?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: {
          deviceId: device.id,
          action: 'windows.peripheral_set',
          target: 'usb_storage',
          mode,
        },
      });
      appToast.success(res.message || 'Windows U 盘外设策略已生效');
      setPendingWindowsUsbMode(null);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '修改 Windows 外设策略失败');
    } finally {
      setBusyAction('');
    }
  }

  async function runAptUpdate() {
    setBusyAction('apt_update');
    try {
      const res = await request()<{ output?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: { deviceId: device.id, action: 'apt.update' },
      });
      setAptOutput(res.output || 'apt-get update 执行完成');
      appToast.success('软件源缓存刷新完成');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '执行 apt-get update 失败');
    } finally {
      setBusyAction('');
    }
  }

  async function saveAptSources(runUpdate: boolean) {
    setBusyAction('apt_save');
    try {
      const res = await request()<{ message?: string; output?: string }>(
        '/opsDevice/platform/action',
        {
          token,
          method: 'POST',
          body: {
            deviceId: device.id,
            action: 'apt.set_sources',
            content: aptDraft,
            runUpdate,
          },
        },
      );
      appToast.success(res.message || 'APT 软件源已保存');
      if (res.output) setAptOutput(res.output);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存 APT 软件源失败');
    } finally {
      setBusyAction('');
    }
  }

  const title = PLATFORM_TITLES[platform];
  const info =
    platform === 'kylin'
      ? kylinInfo
      : platform === 'uos'
        ? uosInfo
        : platform === 'windows'
          ? windowsInfo
          : linuxInfo;
  const deviceLabel = device.name || device.hostname || `#${device.id}`;

  if (!online) {
    return (
      <div className="space-y-4" data-platform-exclusive-panel={platform}>
        <Card className="p-8">
          <Empty
            title="设备当前离线"
            text={`${title}需要通过在线客户端实时读取系统原生外设管控状态与安全配置。`}
          />
        </Card>
        {token && (
          <PeripheralPolicyPanel
            token={token}
            canManage={canManagePeripheral}
            scopeType="device"
            scopeId={device.id}
            scopeLabel={`本机专属（${deviceLabel}）`}
          />
        )}
      </div>
    );
  }

  if (loading && !info) {
    return (
      <Card className="p-4">
        <PendingRows label={`正在读取${title}状态…`} />
      </Card>
    );
  }

  if (error && !info) {
    return (
      <Feedback title={`无法读取${title}`} retry={() => void loadInfo()}>
        {error}
      </Feedback>
    );
  }

  return (
    <div className="space-y-4" data-platform-exclusive-panel={platform}>
      {/* 1. System Identity & License */}
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-xs font-semibold">{title}</CardTitle>
            {(platform === 'kylin' || platform === 'uos') &&
              (info as KylinInfo | UosInfo)?.activationStatus && (
                <Badge
                  pill
                  tone={
                    (info as KylinInfo | UosInfo).activationStatus?.includes('已激活')
                      ? 'positive'
                      : 'warning'
                  }
                >
                  {(info as KylinInfo | UosInfo).activationStatus}
                </Badge>
              )}
            {platform === 'uos' && uosInfo && (
              <Badge pill tone={uosInfo.developerMode ? 'info' : 'neutral'}>
                {uosInfo.developerMode ? '开发者模式已开启' : '开发者模式未开启'}
              </Badge>
            )}
          </div>
          <Button kind="secondary" disabled={loading} onClick={() => void loadInfo()}>
            <Icon name="refresh" size={13} className={cn(loading && 'animate-spin')} />
            <span>刷新状态</span>
          </Button>
        </CardHeader>
        <CardContent className="space-y-2.5 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <div>
              <span className="text-muted-foreground">系统发行版：</span>
              <span className="font-medium text-foreground">
                {info?.osPretty || device.osName || '未知'}
              </span>
            </div>
            {platform === 'linux' && linuxInfo?.kernel && (
              <div>
                <span className="text-muted-foreground">内核版本：</span>
                <span className="font-mono text-foreground">{linuxInfo.kernel}</span>
              </div>
            )}
            {platform === 'kylin' && (
              <div>
                <span className="text-muted-foreground">外设拦截引擎：</span>
                <span className="font-mono text-foreground">
                  {kylinInfo?.deviceSec?.available
                    ? 'com.kylin.kysdk.devicesec + ksc_devctl + udev'
                    : 'udev + sysfs'}
                </span>
              </div>
            )}
            {platform === 'uos' && uosInfo?.peripheralEngine && (
              <div>
                <span className="text-muted-foreground">外设拦截引擎：</span>
                <span className="font-mono text-foreground">{uosInfo.peripheralEngine}</span>
              </div>
            )}
            {platform === 'windows' && windowsInfo?.peripheralEngine && (
              <div>
                <span className="text-muted-foreground">外设拦截引擎：</span>
                <span className="font-mono text-foreground">
                  {windowsInfo.peripheralEngine}（USBSTOR / StorageDevicePolicies）
                </span>
              </div>
            )}
          </div>
          {(platform === 'kylin' || platform === 'uos') &&
            (info as KylinInfo | UosInfo)?.activationDetail && (
              <pre className="max-h-36 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
                {(info as KylinInfo | UosInfo).activationDetail}
              </pre>
            )}
        </CardContent>
      </Card>

      {/* 2A. Kylin Unified Exclusive Peripheral Interception List (Clean Row Layout) */}
      {platform === 'kylin' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm font-semibold">银河麒麟外设接入管控</CardTitle>
                <Badge pill tone={kylinInfo?.deviceSec?.available ? 'positive' : 'warning'}>
                  {kylinInfo?.deviceSec?.available
                    ? 'kysdk-devicesec 原生已就绪'
                    : 'udev 兜底模式'}
                </Badge>
                {kylinInfo?.deviceSec?.udevRuleActive && (
                  <Badge pill tone="info">
                    udev 精细规则生效中
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                原生项通过 <code className="font-mono">com.kylin.kysdk.devicesec</code>{' '}
                实时读写立即生效；U 盘只读与序列号白名单通过 udev + 安全中心白名单协同执行（键鼠 HID / UKey 硬豁免）。
              </p>
            </div>
            {canManagePeripheral && kylinUdevDirty && (
              <Button
                kind="primary"
                disabled={saveKylinUdevMutation.isPending}
                onClick={() => saveKylinUdevMutation.mutate()}
              >
                <Icon name="check" size={14} />
                <span>{saveKylinUdevMutation.isPending ? '保存下发中…' : '保存精细规则'}</span>
              </Button>
            )}
          </CardHeader>

          <CardContent className="space-y-4 p-4">
            {/* Unified Row List: udev USB storage + Kylin native kysdk-devicesec + remaining udev categories */}
            <div className="divide-y divide-border-seam overflow-hidden rounded-lg border border-border-seam">
              {/* Row 1: U 盘 / 移动存储 (udev + ksc_devctl.xml whitelist) */}
              {(() => {
                const row = KYLIN_UDEV_ROWS[0];
                const mode = kylinUdevRules[row.category] ?? 'audit_only';
                return (
                  <div className="flex flex-col gap-2.5 bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{row.label}</span>
                        <Badge tone="neutral">udev + 安全中心白名单</Badge>
                        {mode !== 'audit_only' && (
                          <Badge
                            pill
                            tone={
                              mode === 'block_all'
                                ? 'destructive'
                                : mode === 'whitelist_only'
                                  ? 'warning'
                                  : 'info'
                            }
                          >
                            {MODE_LABELS[mode]}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{row.description}</p>
                    </div>
                    <div className={cn('shrink-0', !canManagePeripheral && 'pointer-events-none opacity-60')}>
                      <SegmentedControl<PeripheralControlMode>
                        ariaLabel={`${row.label}管控模式`}
                        value={mode}
                        onChange={(next) => {
                          setKylinUdevRules((prev) => ({ ...prev, [row.category]: next }));
                          setKylinUdevDirty(true);
                        }}
                        options={[
                          { value: 'audit_only', label: '仅审计' },
                          { value: 'read_only', label: '只读' },
                          { value: 'whitelist_only', label: '仅白名单' },
                          { value: 'block_all', label: '禁止接入' },
                        ]}
                      />
                    </div>
                  </div>
                );
              })()}

              {/* Rows 2-8: Kylin Native kysdk-devicesec D-Bus real-time controls */}
              {(kylinInfo?.deviceSec?.items ?? []).map((item) => {
                const isBusy = busyAction === `kylin_devsec:${item.target}`;
                const val: 'allow' | 'block' = item.enabled === false ? 'block' : 'allow';
                return (
                  <div
                    key={item.target}
                    className="flex flex-col gap-2.5 bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{item.label}</span>
                        <Badge tone="info">麒麟原生</Badge>
                        {item.supported ? (
                          <Badge pill tone={val === 'allow' ? 'positive' : 'destructive'}>
                            {val === 'allow' ? '允许接入' : '已拦截'}
                          </Badge>
                        ) : (
                          <Badge pill tone="neutral">
                            本机不支持
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                    </div>
                    <div
                      className={cn(
                        'shrink-0',
                        (!item.supported || !canManagePeripheral || Boolean(busyAction)) &&
                          'pointer-events-none opacity-60',
                      )}
                    >
                      <SegmentedControl<'allow' | 'block'>
                        ariaLabel={`${item.label}原生拦截模式`}
                        value={val}
                        onChange={(next) => {
                          if (next === val || isBusy) return;
                          setPendingKylinDevSec({
                            target: item.target,
                            label: item.label,
                            enabled: next === 'allow',
                          });
                        }}
                        options={[
                          { value: 'allow', label: '允许接入' },
                          { value: 'block', label: '禁止接入' },
                        ]}
                      />
                    </div>
                  </div>
                );
              })}

              {/* Remaining udev categories (usb_network, camera_audio, usb_device) */}
              {KYLIN_UDEV_ROWS.slice(1).map((row) => {
                const mode = kylinUdevRules[row.category] ?? 'audit_only';
                return (
                  <div
                    key={row.category}
                    className="flex flex-col gap-2.5 bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{row.label}</span>
                        <Badge tone="neutral">udev / sysfs</Badge>
                        {mode !== 'audit_only' && (
                          <Badge
                            pill
                            tone={mode === 'block_all' ? 'destructive' : 'warning'}
                          >
                            {MODE_LABELS[mode]}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{row.description}</p>
                    </div>
                    <div className={cn('shrink-0', !canManagePeripheral && 'pointer-events-none opacity-60')}>
                      <SegmentedControl<PeripheralControlMode>
                        ariaLabel={`${row.label}管控模式`}
                        value={mode}
                        onChange={(next) => {
                          setKylinUdevRules((prev) => ({ ...prev, [row.category]: next }));
                          setKylinUdevDirty(true);
                        }}
                        options={[
                          { value: 'audit_only', label: '仅审计' },
                          { value: 'whitelist_only', label: '仅白名单' },
                          { value: 'block_all', label: '禁止接入' },
                        ]}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {canManagePeripheral && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>
                  提示：标有「麒麟原生」的开关切换后立即生效；「udev」行修改后点击右侧按钮下发。
                </span>
                <Button
                  kind={kylinUdevDirty ? 'primary' : 'secondary'}
                  disabled={saveKylinUdevMutation.isPending || !kylinUdevDirty}
                  onClick={() => saveKylinUdevMutation.mutate()}
                >
                  <Icon name="check" size={13} />
                  <span>
                    {saveKylinUdevMutation.isPending
                      ? '下发中…'
                      : kylinUdevDirty
                        ? '保存并下发 udev 精细规则'
                        : 'udev 精细规则已同步'}
                  </span>
                </Button>
              </div>
            )}

            {/* Kylin Security Center existing XML whitelist */}
            <div className="space-y-2 border-t border-border-seam pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">
                  麒麟安全中心既有可信 U 盘白名单（/etc/kysec/devctl/ksc_devctl.xml）
                </span>
                <Badge tone="info">
                  {kylinInfo?.deviceSec?.kscWhitelist?.length ?? 0} 条自动合并
                </Badge>
              </div>
              {kylinInfo?.deviceSec?.kscWhitelist &&
              kylinInfo.deviceSec.kscWhitelist.length > 0 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {kylinInfo.deviceSec.kscWhitelist.map((w, idx) => (
                    <div
                      key={`${w.vid}-${w.pid}-${w.serialNo}-${idx}`}
                      className="rounded-md border border-border-seam bg-surface-base px-3 py-2 text-2xs"
                    >
                      <div className="font-medium text-foreground">
                        {w.label || `${w.vid}:${w.pid}`}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-muted-foreground">
                        VID:PID {w.vid || '—'}:{w.pid || '—'}
                        {w.serialNo ? ` · SN ${w.serialNo}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-2xs text-muted-foreground">
                  当前终端安全中心白名单为空；下发白名单策略时将自动与安全中心已授权设备去重合并。
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 2B. Windows Unified Exclusive Peripheral Interception List (Clean Row Layout) */}
      {platform === 'windows' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm font-semibold">Windows 专属外设接入管控</CardTitle>
                <Badge pill tone="positive">
                  已适配：U 盘存储（USBSTOR / WriteProtect）
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                直接读写 Windows 系统注册表实时生效，其余外设类别按系统适配进度逐项开放。
              </p>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            <div className="divide-y divide-border-seam overflow-hidden rounded-lg border border-border-seam">
              {/* Row 1: USB Storage (Active Windows Adapter) */}
              {(() => {
                const cur: 'allow' | 'read_only' | 'block' =
                  windowsInfo?.usbStorageMode === 'block'
                    ? 'block'
                    : windowsInfo?.usbStorageMode === 'read_only'
                      ? 'read_only'
                      : 'allow';
                return (
                  <div className="flex flex-col gap-2.5 bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          U 盘 / 移动存储
                        </span>
                        <Badge tone="info">Windows 原生注册表</Badge>
                        <Badge
                          pill
                          tone={
                            cur === 'block'
                              ? 'destructive'
                              : cur === 'read_only'
                                ? 'warning'
                                : 'positive'
                          }
                        >
                          {cur === 'block'
                            ? '禁止接入'
                            : cur === 'read_only'
                              ? '仅只读'
                              : '允许读写'}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        USBSTOR\Start = {windowsInfo?.usbstorStart ?? '—'} ·
                        StorageDevicePolicies\WriteProtect = {windowsInfo?.writeProtect ?? '—'}
                      </p>
                    </div>
                    <div
                      className={cn(
                        'shrink-0',
                        (!canManagePeripheral || Boolean(busyAction)) &&
                          'pointer-events-none opacity-60',
                      )}
                    >
                      <SegmentedControl<'allow' | 'read_only' | 'block'>
                        ariaLabel="Windows U 盘存储管控模式"
                        value={cur}
                        onChange={(next) => {
                          if (next === cur) return;
                          setPendingWindowsUsbMode(next);
                        }}
                        options={[
                          { value: 'allow', label: '允许读写' },
                          { value: 'read_only', label: '只读' },
                          { value: 'block', label: '禁止接入' },
                        ]}
                      />
                    </div>
                  </div>
                );
              })()}

              {/* Upcoming Windows Adapter Rows */}
              {WINDOWS_PLANNED_ROWS.map((row) => (
                <div
                  key={row.key}
                  className="flex flex-col gap-2.5 bg-card/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-muted-foreground">{row.label}</span>
                      <Badge tone="neutral">待适配</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{row.description}</p>
                  </div>
                  <div className="pointer-events-none shrink-0 opacity-45">
                    <SegmentedControl<'audit_only'>
                      ariaLabel={`${row.label}（待适配）`}
                      value="audit_only"
                      onChange={() => {}}
                      options={[{ value: 'audit_only', label: '仅审计' }]}
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 2C. UOS / Linux Peripheral Policy List */}
      {(platform === 'uos' || platform === 'linux') && token && (
        <PeripheralPolicyPanel
          token={token}
          canManage={canManagePeripheral}
          scopeType="device"
          scopeId={device.id}
          scopeLabel={`${platform === 'uos' ? '统信 UOS' : 'Linux'} 专属（${deviceLabel}）`}
        />
      )}

      {/* 3. Kylin kysec Security Center */}
      {platform === 'kylin' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-xs font-semibold">麒麟安全中心（kysec）</CardTitle>
              {kylinInfo?.kysecStatus && <Badge tone="info">{kylinInfo.kysecStatus}</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            {kylinInfo?.kysecStatus?.toLowerCase().includes('disabled') && (
              <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
                当前终端 KySec 内核模块处于 <code className="font-mono">disabled</code> 状态。银河麒麟系统限制：从 disabled 重新切换为「正常保护」或「软模式」会写入开机配置，需<strong>重启终端</strong>后生效。
              </AlertBanner>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {KYSEC_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => setPendingKysecMode(m.value)}
                  className="cursor-pointer rounded-lg border border-border-seam bg-surface-recessed p-3 text-left transition-colors hover:border-primary/50 hover:bg-state-hover disabled:opacity-50"
                >
                  <div className="text-xs font-medium text-foreground">{m.label}</div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">{m.desc}</div>
                </button>
              ))}
            </div>
            {kylinInfo?.kysecRaw && (
              <pre className="max-h-36 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
                {kylinInfo.kysecRaw}
              </pre>
            )}
          </CardContent>
        </Card>
      )}

      {/* 4. APT Sources Management (Kylin / UOS / Linux with sources.list) */}
      {(platform === 'kylin' || platform === 'uos' || (platform === 'linux' && aptDraft)) && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <CardTitle className="text-xs font-semibold">
              APT 软件源配置（/etc/apt/sources.list）
            </CardTitle>
            <div className="flex items-center gap-2">
              <Button
                kind="secondary"
                disabled={Boolean(busyAction)}
                onClick={() => void runAptUpdate()}
              >
                <Icon
                  name="refresh"
                  size={13}
                  className={cn(busyAction === 'apt_update' && 'animate-spin')}
                />
                <span>{busyAction === 'apt_update' ? '刷新中…' : '执行 apt update'}</span>
              </Button>
              <Button
                kind="primary"
                disabled={Boolean(busyAction)}
                onClick={() => void saveAptSources(true)}
              >
                <Icon name="check" size={13} />
                <span>{busyAction === 'apt_save' ? '保存中…' : '保存并刷新源'}</span>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
              保存时将自动备份原文件至{' '}
              <code className="font-mono">/etc/apt/sources.list.auroraops.bak</code>，便于内网源切换与回滚。
            </AlertBanner>
            <Textarea
              value={aptDraft}
              onChange={(e) => setAptDraft(e.target.value)}
              rows={8}
              placeholder="# /etc/apt/sources.list"
              className="font-mono text-xs leading-5"
            />
            {aptOutput && (
              <pre className="max-h-48 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
                {aptOutput}
              </pre>
            )}
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(pendingKysecMode)}
        title={`切换麒麟安全中心 kysec 模式为 ${pendingKysecMode ?? ''}`}
        description={
          pendingKysecMode === 'off'
            ? `确认在终端「${deviceLabel}」关闭 kysec 安全保护？关闭后会立即生效，但后续如需重新开启保护需要重启终端。`
            : kylinInfo?.kysecStatus?.toLowerCase().includes('disabled')
              ? `当前终端 KySec 处于 disabled 状态，切换到 ${pendingKysecMode ?? ''} 将写入开机配置，需重启终端后才会重新加载内核保护。`
              : `确认在终端「${deviceLabel}」执行 setstatus 切换安全策略？该高敏操作将即时生效。`
        }
        confirmText="确认切换"
        destructive={pendingKysecMode === 'off'}
        onCancel={() => setPendingKysecMode(null)}
        onConfirm={() => {
          if (pendingKysecMode) void runKysecChange(pendingKysecMode);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingKylinDevSec)}
        title={`${pendingKylinDevSec?.enabled ? '恢复允许' : '禁止接入'}「${pendingKylinDevSec?.label ?? ''}」`}
        description={`确认在银河麒麟终端「${deviceLabel}」通过原生 kysdk-devicesec ${
          pendingKylinDevSec?.enabled ? '允许接入' : '拦截禁用'
        }${pendingKylinDevSec?.label ?? ''}？该设置立即生效。`}
        confirmText={pendingKylinDevSec?.enabled ? '确认允许' : '确认禁止'}
        destructive={pendingKylinDevSec ? !pendingKylinDevSec.enabled : false}
        onCancel={() => setPendingKylinDevSec(null)}
        onConfirm={() => {
          if (pendingKylinDevSec) {
            void runKylinDeviceSecToggle(pendingKylinDevSec.target, pendingKylinDevSec.enabled);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingWindowsUsbMode)}
        title={`切换 Windows U 盘管控为「${
          pendingWindowsUsbMode === 'block'
            ? '禁止接入'
            : pendingWindowsUsbMode === 'read_only'
              ? '只读'
              : '允许读写'
        }」`}
        description={`确认修改终端「${deviceLabel}」的 USBSTOR / StorageDevicePolicies 注册表项？`}
        confirmText="确认生效"
        destructive={pendingWindowsUsbMode === 'block'}
        onCancel={() => setPendingWindowsUsbMode(null)}
        onConfirm={() => {
          if (pendingWindowsUsbMode) void runWindowsUsbChange(pendingWindowsUsbMode);
        }}
      />
    </div>
  );
}
