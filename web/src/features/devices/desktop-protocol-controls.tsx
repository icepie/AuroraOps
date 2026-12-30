import { useEffect, useState } from 'react';
import { createApiClient } from '../../api/client';
import { SingleSelect } from '../../components/patterns';
import { SegmentedControl, appToast, cn } from '../../components/ui';
import { useSession } from '../../state/session';

export type DesktopProtocolKind = 'airhand' | 'weylus' | 'mjpeg';

export interface ServerDesktopConfig {
  defaultProtocol: 'auto' | DesktopProtocolKind;
  allowSessionSwitch: boolean;
  transportMode: 'auto' | 'quic' | 'ws';
  preferredCodec: 'auto' | 'h264' | 'h265' | 'av1';
  maxFps: number;
  bitrateKbps: number;
  adaptiveBitrate: boolean;
  localCursor: boolean;
  audioEnabled: boolean;
}

export interface QuicStatusInfo {
  running: boolean;
  address: string;
  fingerprint: string;
  connectedDevices: number;
}

export const DEFAULT_SERVER_DESKTOP_CONFIG: ServerDesktopConfig = {
  defaultProtocol: 'auto',
  allowSessionSwitch: true,
  transportMode: 'auto',
  preferredCodec: 'auto',
  maxFps: 60,
  bitrateKbps: 8000,
  adaptiveBitrate: true,
  localCursor: true,
  audioEnabled: false,
};

const PROTOCOL_OPTIONS = [
  { value: 'auto', label: '自动协商（优先 Airhand QUIC）' },
  { value: 'airhand', label: 'Airhand（QUIC UDP 4433 低延迟）' },
  { value: 'weylus', label: 'Weylus（GPU H.264 fMP4）' },
  { value: 'mjpeg', label: 'MJPEG（兼容图像流）' },
];

const TRANSPORT_OPTIONS = [
  { value: 'auto', label: '自动（QUIC UDP 4433 优先，WSS 兜底）' },
  { value: 'quic', label: '优先独立 QUIC（UDP 4433）' },
  { value: 'ws', label: '仅 WSS 隧道转发' },
];

const CODEC_OPTIONS = [
  { value: 'auto', label: '自动协商（H.264/HEVC/AV1）' },
  { value: 'h264', label: 'H.264（全平台兼容）' },
  { value: 'h265', label: 'H.265 / HEVC' },
  { value: 'av1', label: 'AV1（高压缩低码率）' },
];

const BITRATE_OPTIONS = [
  { value: 4000, label: '4 Mbps（省带宽）' },
  { value: 8000, label: '8 Mbps（推荐）' },
  { value: 12000, label: '12 Mbps（高清）' },
  { value: 20000, label: '20 Mbps（超清 120FPS）' },
];

const request = () => createApiClient(window.location.href);

/**
 * Reusable hook to load & persist server-side remote desktop protocol settings
 * (`/admin/opsDesktop/config`) along with live UDP 4433 QUIC listener status.
 */
export function useServerDesktopConfig() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const [config, setConfig] = useState<ServerDesktopConfig>(DEFAULT_SERVER_DESKTOP_CONFIG);
  const [quic, setQuic] = useState<QuicStatusInfo | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    request()<{ config?: ServerDesktopConfig; quic?: QuicStatusInfo }>('/opsDesktop/config', {
      token,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.config) setConfig({ ...DEFAULT_SERVER_DESKTOP_CONFIG, ...res.config });
        if (res.quic) setQuic(res.quic);
      })
      .catch(() => {
        /* ignore if server version predates opsDesktop/config */
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function update<K extends keyof ServerDesktopConfig>(
    key: K,
    value: ServerDesktopConfig[K],
  ) {
    const next = { ...config, [key]: value };
    setConfig(next);
    if (!token) return;
    setSaving(true);
    try {
      const res = await request()<{ config?: ServerDesktopConfig }>('/opsDesktop/config', {
        token,
        method: 'POST',
        body: next,
      });
      if (res.config) setConfig({ ...DEFAULT_SERVER_DESKTOP_CONFIG, ...res.config });
      appToast.success('服务端远程桌面协议配置已保存');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存服务端协议配置失败');
    } finally {
      setSaving(false);
    }
  }

  return { config, quic, saving, update };
}

function ProtocolSwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] text-subtle-foreground">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-state={checked ? 'checked' : 'unchecked'}
        onClick={() => onChange(!checked)}
        className="ao-switch shrink-0"
      >
        <span aria-hidden="true" className="ao-switch-thumb" />
      </button>
    </div>
  );
}

/**
 * Reusable panel for configuring server-persisted remote desktop protocol defaults
 * (Airhand QUIC 4433 / Weylus / MJPEG).
 */
export function ServerDesktopProtocolPanel({
  config,
  saving,
  onChange,
}: {
  config: ServerDesktopConfig;
  saving?: boolean;
  onChange: <K extends keyof ServerDesktopConfig>(
    key: K,
    value: ServerDesktopConfig[K],
  ) => void;
}) {
  return (
    <div className="rounded-lg border border-border-seam bg-surface-recessed/40 p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-foreground">服务端全局协议切换（持久化）</div>
          <div className="text-[11px] text-subtle-foreground">
            所有管理员新建桌面会话默认遵循此策略，同时完整保留 Weylus 与 MJPEG 兼容协议
          </div>
        </div>
        {saving && <span className="text-[11px] text-subtle-foreground">保存中…</span>}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SingleSelect
          label="默认远程桌面协议"
          value={config.defaultProtocol}
          options={PROTOCOL_OPTIONS}
          onValueChange={(v) =>
            onChange('defaultProtocol', v as ServerDesktopConfig['defaultProtocol'])
          }
        />
        <SingleSelect
          label="Airhand 传输通道"
          value={config.transportMode}
          options={TRANSPORT_OPTIONS}
          onValueChange={(v) =>
            onChange('transportMode', v as ServerDesktopConfig['transportMode'])
          }
        />
        <SingleSelect
          label="Airhand 编码偏好"
          value={config.preferredCodec}
          options={CODEC_OPTIONS}
          onValueChange={(v) =>
            onChange('preferredCodec', v as ServerDesktopConfig['preferredCodec'])
          }
        />
        <SingleSelect<number>
          label="Airhand 目标码率"
          value={config.bitrateKbps}
          options={BITRATE_OPTIONS}
          onValueChange={(v) => onChange('bitrateKbps', Number(v))}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div>
          <div className="text-xs font-medium text-foreground">Airhand 帧率上限</div>
          <div className="text-[11px] text-subtle-foreground">
            静止画面零带宽，最高支持 120 FPS 低延迟传输
          </div>
        </div>
        <SegmentedControl<'30' | '60' | '120'>
          ariaLabel="Airhand 帧率上限"
          value={config.maxFps >= 120 ? '120' : config.maxFps >= 60 ? '60' : '30'}
          onChange={(fps) => onChange('maxFps', Number(fps))}
          options={[
            { value: '30', label: '30 FPS' },
            { value: '60', label: '60 FPS' },
            { value: '120', label: '120 FPS' },
          ]}
        />
      </div>

      <div className="divide-y divide-border-seam border-t border-border-seam pt-1">
        <ProtocolSwitchRow
          label="允许会话内临时切换协议"
          hint="开启后运维人员可在远程桌面工具栏实时切换 Airhand / Weylus / MJPEG"
          checked={config.allowSessionSwitch}
          onChange={(v) => onChange('allowSessionSwitch', v)}
        />
        <ProtocolSwitchRow
          label="Ack 自适应码率与跳帧防堆积"
          hint="根据实时 RTT 与在途字节窗口动态调节码率，弱网不累积延迟"
          checked={config.adaptiveBitrate}
          onChange={(v) => onChange('adaptiveBitrate', v)}
        />
        <ProtocolSwitchRow
          label="本地光标零延迟镜像"
          hint="被控端按槽位缓存推送光标形状，鼠标移动在本地即时渲染"
          checked={config.localCursor}
          onChange={(v) => onChange('localCursor', v)}
        />
        <ProtocolSwitchRow
          label="允许远程系统声音"
          hint="Airhand 会话可主动开启系统输出声音，生效于新连接"
          checked={config.audioEnabled}
          onChange={(v) => onChange('audioEnabled', v)}
        />
      </div>
    </div>
  );
}

/**
 * Reusable live session protocol status badge + hot-switcher bar for any remote desktop toolbar.
 */
export function DesktopProtocolBar({
  protocol,
  connected,
  airhandTransport,
  allowSessionSwitch,
  supportedProtocols,
  onSelectProtocol,
}: {
  protocol: DesktopProtocolKind;
  connected: boolean;
  airhandTransport?: 'quic' | 'ws' | '';
  allowSessionSwitch: boolean;
  supportedProtocols: DesktopProtocolKind[];
  onSelectProtocol: (next: DesktopProtocolKind) => void;
}) {
  const labels = { airhand: 'Airhand', weylus: 'RDev · Weylus', mjpeg: 'MJPEG' };
  const canSwitch = allowSessionSwitch && supportedProtocols.length > 1;
  return (
    <div role="group" aria-label="桌面协议" className="inline-flex items-center gap-2">
      {canSwitch ? (
        <div className="inline-flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed p-0.5">
          {supportedProtocols.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={p === protocol}
              onClick={() => { if (p !== protocol) onSelectProtocol(p); }}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                p === protocol
                  ? 'bg-card text-[var(--a-primary-text,var(--foreground))] shadow-[var(--a-shadow-btn)]'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {labels[p]}
            </button>
          ))}
        </div>
      ) : <span className="font-medium">{labels[protocol]}</span>}
      {connected && protocol === 'airhand' && airhandTransport && (
        <span className="font-mono text-2xs text-muted-foreground">
          {airhandTransport === 'quic' ? 'QUIC' : 'WSS'}
        </span>
      )}
    </div>
  );
}
