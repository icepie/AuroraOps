/* Platform-exclusive management & OS-adapted peripheral interception panel:
 * - Kylin (银河麒麟): license, native `com.kylin.kysdk.devicesec` toggles + `ksc_devctl.xml` whitelist, kysec mode, device-scoped fine policy, APT sources
 * - Windows: OS info, native registry `USBSTOR` / `WriteProtect` control, pending adapter roadmap, device-scoped fine policy
 * - UOS (统信 UOS): license, developer mode, UOS peripheral adapter slot + device-scoped policy, APT sources
 * - Linux (generic): distro/kernel info, udev/sysfs peripheral status + device-scoped policy, APT sources
 */
import { useCallback, useEffect, useState } from 'react';
import type { Device } from '../../../api/contracts';
import { createApiClient } from '../../../api/client';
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
  { value: 'normal', label: '正常保护 (normal)', desc: '标准强制安全拦截模式' },
  { value: 'softmode', label: '软模式 (softmode)', desc: '放行执行并记录安全审计日志' },
  { value: 'warning', label: '警告模式 (warning)', desc: '拦截前弹窗提示用户确认' },
  { value: 'off', label: '关闭保护 (off)', desc: '临时停用 kysec 安全管控' },
] as const;

const WINDOWS_USB_MODES = [
  {
    value: 'allow',
    label: '允许读写',
    desc: 'USBSTOR Start=3 · WriteProtect=0，正常使用 U 盘与移动硬盘',
  },
  {
    value: 'read_only',
    label: '仅限只读',
    desc: 'StorageDevicePolicies WriteProtect=1，允许拷贝读入、禁止写入外泄',
  },
  {
    value: 'block',
    label: '禁止接入',
    desc: 'USBSTOR Start=4，系统驱动层禁用全部 USB 大容量存储设备',
  },
] as const;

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
      const res = await request()<{ message?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: { deviceId: device.id, action: 'kylin.kysec_set', mode },
      });
      appToast.success(res.message || `kysec 已切换为 ${mode}`);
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
            scopeLabel={`本机专属（${device.name || device.hostname || `#${device.id}`}）`}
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

  const deviceLabel = device.name || device.hostname || `#${device.id}`;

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
            {platform === 'windows' && windowsInfo?.usbStorageMode && (
              <Badge
                pill
                tone={
                  windowsInfo.usbStorageMode === 'block'
                    ? 'destructive'
                    : windowsInfo.usbStorageMode === 'read_only'
                      ? 'warning'
                      : 'positive'
                }
              >
                U 盘：
                {windowsInfo.usbStorageMode === 'block'
                  ? '已禁用'
                  : windowsInfo.usbStorageMode === 'read_only'
                    ? '仅只读'
                    : windowsInfo.usbStorageMode === 'allow'
                      ? '正常读写'
                      : '未检测到'}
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
                    : 'udev + sysfs（未检测到 kysdk-devicesec）'}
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

      {/* 2A. Kylin Native Peripheral Interception (kysdk-devicesec + ksc_devctl.xml) */}
      {platform === 'kylin' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-xs font-semibold">
                银河麒麟原生外设拦截（kysdk-devicesec）
              </CardTitle>
              <Badge tone={kylinInfo?.deviceSec?.available ? 'positive' : 'warning'}>
                {kylinInfo?.deviceSec?.available ? 'D-Bus 已就绪' : '未检测到原生服务'}
              </Badge>
              {kylinInfo?.deviceSec?.udevRuleActive && (
                <Badge tone="info">udev 精细规则生效中</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4 p-4">
            <AlertBanner tone="info" icon={<Icon name="shield" size={14} />}>
              直接调用银河麒麟官方系统服务 <code className="font-mono">com.kylin.kysdk.devicesec</code>{' '}
              实时拦截或放行对应硬件子系统；U 盘只读与序列号白名单则通过下方「本机精细策略」与麒麟安全中心白名单协同执行。
            </AlertBanner>

            {kylinInfo?.deviceSec?.items && kylinInfo.deviceSec.items.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {kylinInfo.deviceSec.items.map((item) => {
                  const isBusy = busyAction === `kylin_devsec:${item.target}`;
                  const isAllowed = item.enabled === true;
                  return (
                    <div
                      key={item.target}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed p-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">{item.label}</span>
                          {item.supported ? (
                            <Badge pill tone={isAllowed ? 'positive' : 'destructive'}>
                              {isAllowed ? '允许接入' : '已拦截'}
                            </Badge>
                          ) : (
                            <Badge pill tone="neutral">
                              本机不支持
                            </Badge>
                          )}
                        </div>
                        <p className="text-2xs leading-4 text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                      {item.supported && canManagePeripheral && (
                        <Button
                          kind={isAllowed ? 'secondary' : 'primary'}
                          disabled={Boolean(busyAction)}
                          onClick={() =>
                            setPendingKylinDevSec({
                              target: item.target,
                              label: item.label,
                              enabled: !isAllowed,
                            })
                          }
                        >
                          {isBusy ? '执行中…' : isAllowed ? '立即拦截' : '恢复允许'}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                未从终端读取到 <code className="font-mono">kysdk-devicesec</code> 控制项（请确认终端客户端已升级至 0.2.8 及以上）。
              </p>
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
                  当前终端安全中心白名单为空；AuroraOps 下发策略时会自动与安全中心已授权设备去重合并。
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 2B. Windows Native Peripheral Interception */}
      {platform === 'windows' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-xs font-semibold">
                Windows 原生外设拦截（注册表策略）
              </CardTitle>
              <Badge tone="info">已适配：U 盘存储（USBSTOR / WriteProtect）</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
              直接读写系统注册表 <code className="font-mono">HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR</code> 与{' '}
              <code className="font-mono">StorageDevicePolicies\WriteProtect</code>；WPD 手机、蓝牙、光驱与打印机的 Windows 专属驱动拦截将按系统适配进度陆续补齐。
            </AlertBanner>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {WINDOWS_USB_MODES.map((m) => {
                const active = windowsInfo?.usbStorageMode === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    disabled={Boolean(busyAction) || !canManagePeripheral}
                    onClick={() => setPendingWindowsUsbMode(m.value)}
                    className={cn(
                      'cursor-pointer rounded-lg border p-3 text-left transition-colors disabled:opacity-50',
                      active
                        ? 'border-primary bg-primary/10'
                        : 'border-border-seam bg-surface-recessed hover:border-primary/50 hover:bg-state-hover',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">{m.label}</span>
                      {active && (
                        <Badge pill tone="positive">
                          当前生效
                        </Badge>
                      )}
                    </div>
                    <div className="mt-1 text-2xs leading-4 text-muted-foreground">{m.desc}</div>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-4 text-2xs font-mono text-muted-foreground">
              <span>USBSTOR\Start = {windowsInfo?.usbstorStart ?? '未设置'}</span>
              <span>StorageDevicePolicies\WriteProtect = {windowsInfo?.writeProtect ?? '未设置'}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 2C. UOS / Linux Adapter Notice */}
      {(platform === 'uos' || platform === 'linux') && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-xs font-semibold">
                {platform === 'uos' ? '统信 UOS 外设拦截适配' : 'Linux 外设拦截（udev / sysfs）'}
              </CardTitle>
              <Badge
                tone={
                  (platform === 'uos' ? uosInfo?.udevRuleActive : linuxInfo?.udevRuleActive)
                    ? 'positive'
                    : 'neutral'
                }
              >
                {(platform === 'uos' ? uosInfo?.udevRuleActive : linuxInfo?.udevRuleActive)
                  ? 'udev 规则生效中'
                  : '当前仅审计'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-4">
            <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
              {platform === 'uos'
                ? '统信 UOS 当前通过 udev + sysfs 提供 U 盘只读、禁用与白名单拦截；后续接入 UOS 安全中心原生 D-Bus 开关后将在此专属区直接展示。'
                : '通用 Linux 终端通过 /etc/udev/rules.d/90-auroraops-device-control.rules 与 sysfs authorized 执行精细外设管控。'}
            </AlertBanner>
          </CardContent>
        </Card>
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

      {/* 4. Per-device Fine-grained Peripheral Policy (U-disk read-only / whitelist / temp allow) */}
      {token && (
        <PeripheralPolicyPanel
          token={token}
          canManage={canManagePeripheral}
          scopeType="device"
          scopeId={device.id}
          scopeLabel={`本机专属（${deviceLabel}）`}
        />
      )}

      {/* 5. APT Sources Management (Kylin / UOS / Linux with sources.list) */}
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
        description={`确认在终端「${deviceLabel}」执行 setstatus 切换安全策略？该高敏操作将即时生效。`}
        confirmText="确认切换"
        destructive={pendingKysecMode === 'off'}
        onCancel={() => setPendingKysecMode(null)}
        onConfirm={() => {
          if (pendingKysecMode) void runKysecChange(pendingKysecMode);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingKylinDevSec)}
        title={`${pendingKylinDevSec?.enabled ? '恢复允许' : '立即拦截'}「${pendingKylinDevSec?.label ?? ''}」`}
        description={`确认在银河麒麟终端「${deviceLabel}」通过原生 kysdk-devicesec ${
          pendingKylinDevSec?.enabled ? '允许' : '拦截禁用'
        }${pendingKylinDevSec?.label ?? ''}？该设置立即生效。`}
        confirmText={pendingKylinDevSec?.enabled ? '确认允许' : '确认拦截'}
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
          WINDOWS_USB_MODES.find((m) => m.value === pendingWindowsUsbMode)?.label ?? ''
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
