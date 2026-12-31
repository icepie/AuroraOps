/* Dual-channel Device Network Management panel: Online WebSocket RPC + Signed LAN UDP Rescue + 60s Auto-Rollback confirmation. */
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
  Input,
  PendingRows,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  appToast,
  cn,
} from '../../../components/ui';
import { ConfirmDialog } from '../../../components/patterns';

const request = () => createApiClient(window.location.href);

export interface NetworkInterfaceInfo {
  name: string;
  wireless?: boolean;
  connectionName?: string;
  mac?: string;
  status?: string;
  mode?: string;
  ipv4?: string;
  prefix?: number;
  gateway?: string;
  dns?: string[];
}

interface PendingRollbackInfo {
  active: boolean;
  iface: string;
  deadlineUnix: number;
}

interface NetworkInfoResp {
  interfaces?: NetworkInterfaceInfo[];
  pendingRollback?: PendingRollbackInfo;
}

interface WifiNetworkInfo {
  ssid: string;
  signal: number;
  security: string;
  inUse: boolean;
}

interface NetworkApplyResp {
  ok?: boolean;
  iface?: string;
  message?: string;
  pendingConfirm?: boolean;
  rollbackSec?: number;
  rollbackDeadlineUnix?: number;
}

interface UDPApplyResp {
  sentTargets?: string[];
  acked?: boolean;
  ackFrom?: string;
  ok?: boolean;
  message?: string;
}

type ChannelMode = 'rpc' | 'udp';
type IPMode = 'dhcp' | 'static';

const IPV4_RE =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export function validateNetworkForm(form: {
  iface: string;
  mode: IPMode;
  ip: string;
  prefix: string;
  gateway: string;
  dnsText: string;
}): string | null {
  if (!form.iface.trim()) return '请填写或选择网卡名称（如 eth0、ens33、以太网）';
  if (form.mode === 'static') {
    if (!IPV4_RE.test(form.ip.trim())) return '静态模式需要合法的 IPv4 地址';
    const pref = Number(form.prefix);
    if (!Number.isInteger(pref) || pref < 1 || pref > 32) return '子网前缀长度必须在 1-32 之间';
    if (form.gateway.trim() && !IPV4_RE.test(form.gateway.trim())) {
      return '默认网关不是合法的 IPv4 地址';
    }
  }
  const dnsList = form.dnsText
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const d of dnsList) {
    if (!IPV4_RE.test(d)) return `DNS 地址「${d}」格式无效`;
  }
  return null;
}

export function DeviceNetworkPanel({
  device,
  online,
  token,
}: {
  device: Device;
  online: boolean;
  token: string;
}) {
  const [channel, setChannel] = useState<ChannelMode>(online ? 'rpc' : 'udp');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [wifiNetworks, setWifiNetworks] = useState<WifiNetworkInfo[]>([]);
  const [wifiIface, setWifiIface] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [wifiLoading, setWifiLoading] = useState(false);
  const [wifiConnecting, setWifiConnecting] = useState(false);
  const [pendingRollback, setPendingRollback] = useState<PendingRollbackInfo | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const [iface, setIface] = useState('');
  const [connectionName, setConnectionName] = useState('');
  const [mode, setMode] = useState<IPMode>('dhcp');
  const [ip, setIp] = useState(device.ip || '');
  const [prefix, setPrefix] = useState('24');
  const [gateway, setGateway] = useState('');
  const [dnsText, setDnsText] = useState('223.5.5.5, 114.114.114.114');
  const [rollbackSec, setRollbackSec] = useState<number>(60);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [udpReceipt, setUdpReceipt] = useState<UDPApplyResp | null>(null);

  useEffect(() => {
    if (!online && channel === 'rpc') {
      setChannel('udp');
    }
  }, [online, channel]);

  // Live countdown ticker when auto-rollback guard is active
  useEffect(() => {
    if (!pendingRollback?.active) return;
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pendingRollback?.active]);

  const selectInterface = useCallback((item: NetworkInterfaceInfo) => {
    setIface(item.name);
    setConnectionName(item.connectionName || '');
    setMode(item.mode === 'static' ? 'static' : 'dhcp');
    setIp(item.ipv4 || '');
    setPrefix(String(item.prefix || 24));
    setGateway(item.gateway || '');
    setDnsText((item.dns ?? []).join(', '));
  }, []);

  const loadInterfaces = useCallback(async () => {
    if (!token || !device.id || !online) return;
    setLoading(true);
    setError('');
    try {
      const res = await request()<NetworkInfoResp>('/opsDevice/network/info', {
        token,
        query: { id: String(device.id) },
      });
      const list = Array.isArray(res.interfaces) ? res.interfaces : [];
      setInterfaces(list);
      const wireless = list.filter((item) => item.wireless);
      setWifiIface((current) => wireless.some((item) => item.name === current) ? current : wireless[0]?.name ?? '');
      setPendingRollback(res.pendingRollback?.active ? res.pendingRollback : null);
      if (list.length > 0 && !iface) {
        const primary = list.find((i) => i.status === 'up' && i.ipv4) ?? list[0];
        selectInterface(primary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取设备网卡信息失败');
    } finally {
      setLoading(false);
    }
  }, [token, device.id, online, iface, selectInterface]);

  async function scanWifi() {
    if (!wifiIface || !online) return;
    setWifiLoading(true);
    try {
      const result = await request()<{ networks?: WifiNetworkInfo[] }>('/opsDevice/network/wifi/scan', {
        token,
        method: 'POST',
        body: { deviceId: device.id, iface: wifiIface },
      });
      setWifiNetworks(result.networks ?? []);
      if (!result.networks?.length) appToast.warning('没有扫描到 Wi-Fi 网络');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '扫描 Wi-Fi 失败');
    } finally {
      setWifiLoading(false);
    }
  }

  async function connectWifi(ssid: string) {
    if (!wifiIface || !ssid || !online) return;
    setWifiConnecting(true);
    try {
      const result = await request()<{ message?: string }>('/opsDevice/network/wifi/connect', {
        token,
        method: 'POST',
        body: { deviceId: device.id, iface: wifiIface, ssid, password: wifiPassword },
      });
      appToast.success(result.message || `已连接到 Wi-Fi「${ssid}」`);
      setWifiPassword('');
      window.setTimeout(() => void loadInterfaces(), 1800);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '连接 Wi-Fi 失败');
    } finally {
      setWifiConnecting(false);
    }
  }

  useEffect(() => {
    setInterfaces([]);
    setPendingRollback(null);
    setUdpReceipt(null);
    setError('');
    if (online) {
      void loadInterfaces();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, online]);

  const remainingSec = pendingRollback?.active
    ? Math.max(0, pendingRollback.deadlineUnix - nowSec)
    : 0;

  async function executeApply() {
    const errMsg = validateNetworkForm({ iface, mode, ip, prefix, gateway, dnsText });
    if (errMsg) {
      appToast.warning(errMsg);
      setConfirmOpen(false);
      return;
    }
    const dns = dnsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSubmitting(true);
    setUdpReceipt(null);
    try {
      if (channel === 'rpc') {
        const res = await request()<NetworkApplyResp>('/opsDevice/network/apply', {
          token,
          method: 'POST',
          body: {
            deviceId: device.id,
            iface: iface.trim(),
            connectionName: connectionName.trim(),
            mode,
            ip: mode === 'static' ? ip.trim() : '',
            prefix: mode === 'static' ? Number(prefix) : 0,
            gateway: mode === 'static' ? gateway.trim() : '',
            dns,
            rollbackSec,
          },
        });
        appToast.success(res.message || '网络配置已下发');
        if (res.pendingConfirm && res.rollbackDeadlineUnix) {
          setPendingRollback({
            active: true,
            iface: res.iface || iface.trim(),
            deadlineUnix: res.rollbackDeadlineUnix,
          });
          setNowSec(Math.floor(Date.now() / 1000));
        }
      } else {
        const res = await request()<UDPApplyResp>('/opsDevice/network/udp-apply', {
          token,
          method: 'POST',
          body: {
            deviceId: device.id,
            iface: iface.trim(),
            connectionName: connectionName.trim(),
            mode,
            ip: mode === 'static' ? ip.trim() : '',
            prefix: mode === 'static' ? Number(prefix) : 0,
            gateway: mode === 'static' ? gateway.trim() : '',
            dns,
            rollbackSec,
          },
        });
        setUdpReceipt(res);
        if (res.acked && res.ok) {
          appToast.success(res.message || '客户端已通过 UDP 应用网络配置');
        } else {
          appToast.message(res.message || '已广播签名 UDP 配置包');
        }
      }
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '下发网络配置失败');
    } finally {
      setSubmitting(false);
      setConfirmOpen(false);
    }
  }

  async function handleConfirmRollback() {
    setConfirming(true);
    try {
      const res = await request()<{ message?: string }>('/opsDevice/network/confirm', {
        token,
        method: 'POST',
        body: { deviceId: device.id },
      });
      setPendingRollback(null);
      appToast.success(res.message || '已确认保留新网络配置');
      void loadInterfaces();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '确认失败');
    } finally {
      setConfirming(false);
    }
  }

  async function handleRollbackNow() {
    setConfirming(true);
    try {
      const res = await request()<{ message?: string }>('/opsDevice/network/rollback', {
        token,
        method: 'POST',
        body: { deviceId: device.id },
      });
      setPendingRollback(null);
      appToast.success(res.message || '已立即回滚至先前配置');
      void loadInterfaces();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-4" data-device-network-panel="">
      {/* Channel Mode Bar */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl<ChannelMode>
              value={channel}
              onChange={setChannel}
              ariaLabel="网络配置下发通道"
              options={[
                { value: 'rpc', label: online ? '在线通道 (RPC)' : '在线通道 (离线)' },
                { value: 'udp', label: '局域网 UDP 救援' },
              ]}
            />
            <Badge tone={channel === 'udp' ? 'warning' : 'info'}>
              {channel === 'udp' ? 'HMAC-SHA256 一机一密签名' : '60s 自动回滚保护'}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            {device.macAddress && (
              <span className="font-mono text-2xs text-muted-foreground">
                MAC: {device.macAddress}
              </span>
            )}
            <Button
              kind="secondary"
              disabled={!online || loading}
              onClick={() => void loadInterfaces()}
            >
              <Icon name="refresh" size={13} className={cn(loading && 'animate-spin')} />
              <span>刷新网卡</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Active Auto-Rollback Countdown Banner */}
      {pendingRollback?.active && (
        <AlertBanner tone="warning" icon={<Icon name="alert" size={15} />}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              网卡 <strong>{pendingRollback.iface}</strong> 新配置待确认，将在{' '}
              <strong className="font-mono tabular-nums">{remainingSec}s</strong> 后自动回滚至原配置。
            </span>
            <div className="flex items-center gap-2">
              <Button
                kind="primary"
                disabled={confirming || !online}
                onClick={() => void handleConfirmRollback()}
              >
                立即确认保留
              </Button>
              <Button
                kind="secondary"
                disabled={confirming || !online}
                onClick={() => void handleRollbackNow()}
              >
                立即回滚
              </Button>
            </div>
          </div>
        </AlertBanner>
      )}

      {/* UDP Rescue Receipt */}
      {udpReceipt && (
        <AlertBanner
          tone={udpReceipt.acked && udpReceipt.ok ? 'success' : 'info'}
          icon={<Icon name={udpReceipt.acked && udpReceipt.ok ? 'check' : 'signal'} size={14} />}
        >
          <div className="space-y-1 text-xs">
            <div className="font-medium">{udpReceipt.message}</div>
            {udpReceipt.sentTargets && udpReceipt.sentTargets.length > 0 && (
              <div className="font-mono text-2xs opacity-80">
                已广播目标：{udpReceipt.sentTargets.join(' · ')}
                {udpReceipt.ackFrom ? ` · 收到回执来源：${udpReceipt.ackFrom}` : ''}
              </div>
            )}
          </div>
        </AlertBanner>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(280px,36%)_minmax(0,1fr)]">
        {/* Left: Interface List */}
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border-seam py-2.5">
            <CardTitle className="text-xs font-semibold">设备网卡列表</CardTitle>
          </CardHeader>
          <CardContent className="p-3">
            {!online ? (
              <Empty
                title="设备当前离线"
                text="无法通过在线通道读取实时网卡列表。可在右侧直接填写网卡名并通过「局域网 UDP 救援」下发新 IP / DHCP。"
              />
            ) : loading && interfaces.length === 0 ? (
              <PendingRows label="正在探测设备网卡…" />
            ) : error ? (
              <Feedback title="读取网卡失败" retry={() => void loadInterfaces()}>
                {error}
              </Feedback>
            ) : interfaces.length === 0 ? (
              <Empty title="未探测到物理网卡" text="请确认客户端版本支持网络管理模块。" />
            ) : (
              <div className="space-y-2">
                {interfaces.map((item) => {
                  const selected = iface === item.name;
                  return (
                    <button
                      key={item.name}
                      type="button"
                      onClick={() => selectInterface(item)}
                      className={cn(
                        'w-full cursor-pointer rounded-lg border p-3 text-left transition-colors',
                        selected
                          ? 'border-primary/60 bg-state-active/60'
                          : 'border-border-seam bg-card hover:bg-state-hover/50',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {item.name}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Badge tone={item.mode === 'static' ? 'info' : 'neutral'}>
                            {item.mode === 'static' ? '静态' : item.mode === 'dhcp' ? 'DHCP' : '未知'}
                          </Badge>
                          <Badge dot tone={item.status === 'up' ? 'positive' : 'neutral'}>
                            {item.status === 'up' ? '已连接' : '未连接'}
                          </Badge>
                        </div>
                      </div>
                      <div className="mt-1.5 space-y-0.5 font-mono text-2xs text-muted-foreground">
                        <div>
                          IPv4: {item.ipv4 ? `${item.ipv4}/${item.prefix || 24}` : '—'}
                        </div>
                        {item.gateway && <div>网关: {item.gateway}</div>}
                        {item.mac && <div>MAC: {item.mac}</div>}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right: Configuration Editor */}
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border-seam py-2.5">
            <CardTitle className="text-xs font-semibold">
              {channel === 'udp' ? '局域网 UDP 签名网络改配' : '修改网卡 IP / DNS 配置'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 p-4">
            <section className="space-y-3 rounded-lg border border-border-seam p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold">Wi-Fi 连接</h3>
                  <p className="mt-1 text-2xs text-muted-foreground">使用设备原生无线 API 扫描并连接网络</p>
                </div>
                <Button kind="secondary" disabled={!online || !wifiIface || wifiLoading} onClick={() => void scanWifi()}>
                  {wifiLoading ? '扫描中…' : '扫描 Wi-Fi'}
                </Button>
              </div>
              {interfaces.some((item) => item.wireless) ? (
                <>
                  <div className="space-y-1 text-xs">
                    <span className="block font-medium text-muted-foreground">无线网卡</span>
                    <Select
                      value={wifiIface}
                      onValueChange={(next) => {
                        setWifiIface(next);
                        setWifiNetworks([]);
                      }}
                    >
                      <SelectTrigger aria-label="无线网卡" className="h-9 w-full text-xs">
                        <SelectValue placeholder="请选择无线网卡" />
                      </SelectTrigger>
                      <SelectContent>
                        {interfaces
                          .filter((item) => item.wireless)
                          .map((item) => (
                            <SelectItem key={item.name} value={item.name}>
                              {item.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-muted-foreground">Wi-Fi 密码</span>
                    <Input type="password" autoComplete="new-password" value={wifiPassword} onChange={(event) => setWifiPassword(event.target.value)} placeholder="开放网络可留空" />
                  </label>
                  {wifiNetworks.length > 0 && (
                    <div className="space-y-1">
                      {wifiNetworks.map((network) => (
                        <div key={`${network.ssid}-${network.security}`} className="flex items-center justify-between gap-3 rounded-md bg-muted/30 px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <span className="truncate font-medium">{network.ssid}</span>
                            <span className="ml-2 text-2xs text-muted-foreground">{network.security} · 信号 {network.signal}%{network.inUse ? ' · 已连接' : ''}</span>
                          </div>
                          <Button kind="secondary" disabled={wifiConnecting || network.security === '企业网'} onClick={() => void connectWifi(network.ssid)}>
                            {network.security === '企业网' ? '需企业凭据' : wifiConnecting ? '连接中…' : network.inUse ? '重新连接' : '连接'}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-2xs text-muted-foreground">设备未报告无线网卡，或当前客户端不支持读取无线设备。</p>
              )}
            </section>
            {channel === 'udp' && (
              <AlertBanner tone="info" icon={<Icon name="shield" size={14} />}>
                UDP 救援模式会使用该设备的入网凭据哈希进行 HMAC-SHA256 签名，并在同局域网 18098/UDP
                定向广播，适用于 IP/网关配错导致设备断网的场景。
              </AlertBanner>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-muted-foreground">网卡名称 *</span>
                <Input
                  value={iface}
                  onChange={(e) => setIface(e.target.value)}
                  placeholder="如 eth0 / enp0s3 / 以太网"
                  className="font-mono text-xs"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-muted-foreground">
                  连接配置名（Linux/macOS 可选）
                </span>
                <Input
                  value={connectionName}
                  onChange={(e) => setConnectionName(e.target.value)}
                  placeholder="留空默认与网卡名一致"
                  className="font-mono text-xs"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">IP 分配方式</span>
              <SegmentedControl<IPMode>
                value={mode}
                onChange={setMode}
                ariaLabel="IP 分配方式"
                options={[
                  { value: 'dhcp', label: 'DHCP 自动获取' },
                  { value: 'static', label: '静态 IPv4' },
                ]}
              />
            </div>

            {mode === 'static' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">IPv4 地址 *</span>
                  <Input
                    value={ip}
                    onChange={(e) => setIp(e.target.value)}
                    placeholder="192.168.1.50"
                    className="font-mono text-xs"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">子网前缀 (CIDR) *</span>
                  <Input
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    placeholder="24"
                    className="font-mono text-xs"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">默认网关</span>
                  <Input
                    value={gateway}
                    onChange={(e) => setGateway(e.target.value)}
                    placeholder="192.168.1.1"
                    className="font-mono text-xs"
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-muted-foreground">DNS 服务器（逗号分隔）</span>
                <Input
                  value={dnsText}
                  onChange={(e) => setDnsText(e.target.value)}
                  placeholder="223.5.5.5, 114.114.114.114"
                  className="font-mono text-xs"
                />
              </label>
              <div className="space-y-1 text-xs">
                <span className="block font-medium text-muted-foreground">防失联自动回滚时间</span>
                <Select
                  value={String(rollbackSec)}
                  onValueChange={(v) => setRollbackSec(Number(v))}
                >
                  <SelectTrigger aria-label="防失联自动回滚时间" className="h-9 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="60">60 秒（推荐，未确认自动恢复）</SelectItem>
                    <SelectItem value="30">30 秒</SelectItem>
                    <SelectItem value="120">120 秒</SelectItem>
                    <SelectItem value="0">关闭自动回滚（直接生效）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-seam pt-3">
              <Button
                kind="primary"
                disabled={submitting || (channel === 'rpc' && !online)}
                onClick={() => {
                  const errMsg = validateNetworkForm({ iface, mode, ip, prefix, gateway, dnsText });
                  if (errMsg) {
                    appToast.warning(errMsg);
                    return;
                  }
                  setConfirmOpen(true);
                }}
              >
                <Icon name={channel === 'udp' ? 'signal' : 'check'} size={14} />
                <span>
                  {submitting
                    ? '正在下发…'
                    : channel === 'udp'
                      ? '发送签名 UDP 改配'
                      : '应用网络配置'}
                </span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={
          channel === 'udp'
            ? `通过局域网 UDP 修改「${device.name}」网络配置`
            : `应用「${device.name}」网卡 ${iface} 新配置`
        }
        description={
          mode === 'dhcp'
            ? `将网卡 ${iface} 切换为 DHCP 自动获取${rollbackSec > 0 ? `，并在 ${rollbackSec} 秒未确认时自动回滚` : ''}。`
            : `将网卡 ${iface} 设置为 ${ip}/${prefix}${gateway ? `（网关 ${gateway}）` : ''}${rollbackSec > 0 ? `，并在 ${rollbackSec} 秒未确认时自动回滚` : ''}。`
        }
        confirmText={channel === 'udp' ? '发送 UDP 配置' : '确认应用'}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void executeApply()}
      />
    </div>
  );
}
