/* RDev-aligned interactive Remote Desktop workspace with collapsible settings drawer, multi-monitor source, FPS/quality/resolution controls, fit/1:1 view, screenshot, special keys, and DesktopSessionBar. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { SingleSelect } from '../../components/patterns';
import { Badge, Button, Card, Icon, Input, Tooltip, appToast, cn } from '../../components/ui';
import { useSession } from '../../state/session';
import { formatRate } from './monitor-primitives';

const request = () => createApiClient(window.location.href);

const SETTINGS_STORAGE_KEY = 'auroraops.desktop.settings.v1';
const DEVICE_SOURCES_STORAGE_KEY = 'auroraops.desktop.device-sources.v1';

type DesktopState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
type ResolutionMode = 'auto' | 'manual';
type ViewFitMode = 'fit' | 'actual';

interface DesktopSource {
  id: string;
  name?: string;
  width?: number;
  height?: number;
  primary?: boolean;
}

interface FrameMeta {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  format: string;
  viewOnly?: boolean;
  inputBackend?: string;
  source?: string;
  sources?: DesktopSource[];
  ts?: number;
}

interface DesktopSettings {
  mode: ResolutionMode;
  fps: number;
  quality: number;
  maxWidth: number;
  maxHeight: number;
  control: boolean;
  showCursor: boolean;
  fit: ViewFitMode;
}

const DEFAULT_SETTINGS: DesktopSettings = {
  mode: 'auto',
  fps: 12,
  quality: 82,
  maxWidth: 0,
  maxHeight: 0,
  control: true,
  showCursor: true,
  fit: 'fit',
};

function clampInt(raw: string | number, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function loadSettings(): DesktopSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
    return {
      mode: parsed.mode === 'manual' ? 'manual' : 'auto',
      fps: clampInt(parsed.fps ?? 12, 1, 60, 12),
      quality: clampInt(parsed.quality ?? 82, 20, 95, 82),
      maxWidth: clampInt(parsed.maxWidth ?? 0, 0, 7680, 0),
      maxHeight: clampInt(parsed.maxHeight ?? 0, 0, 4320, 0),
      control: parsed.control !== false,
      showCursor: parsed.showCursor !== false,
      fit: parsed.fit === 'actual' ? 'actual' : 'fit',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(next: DesktopSettings) {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function loadDeviceSources(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(DEVICE_SOURCES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveDeviceSources(map: Record<string, string>) {
  try {
    window.localStorage.setItem(DEVICE_SOURCES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function InlineSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap select-none text-xs text-foreground',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          checked ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block size-3 rounded-full bg-background shadow-xs transition-transform',
            checked ? 'translate-x-3' : 'translate-x-0.5',
          )}
        />
      </button>
      <span>{label}</span>
    </label>
  );
}

const SPECIAL_KEYS: { label: string; keys: { key: string; code: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }[] }[] = [
  {
    label: 'Ctrl+Alt+Del',
    keys: [
      { key: 'Control', code: 'ControlLeft', ctrlKey: true },
      { key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: true },
      { key: 'Delete', code: 'Delete', ctrlKey: true, altKey: true },
    ],
  },
  {
    label: 'Alt+Tab',
    keys: [
      { key: 'Alt', code: 'AltLeft', altKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
    ],
  },
  {
    label: 'Win',
    keys: [{ key: 'Meta', code: 'MetaLeft', metaKey: true }],
  },
  {
    label: 'Esc',
    keys: [{ key: 'Escape', code: 'Escape' }],
  },
];

export function DesktopWorkspace({
  device,
  online,
}: {
  device: Device;
  online: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const wsRef = useRef<WebSocket | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<DesktopSettings>(() => loadSettings());
  const [deviceSources, setDeviceSources] = useState<Record<string, string>>(() => loadDeviceSources());
  const [fpsDraft, setFpsDraft] = useState(() => String(loadSettings().fps));
  const [qualityDraft, setQualityDraft] = useState(() => String(loadSettings().quality));
  const [maxWidthDraft, setMaxWidthDraft] = useState(() => String(loadSettings().maxWidth));
  const [maxHeightDraft, setMaxHeightDraft] = useState(() => String(loadSettings().maxHeight));

  const deviceSourceKey = String(device.id);
  const selectedSource = deviceSources[deviceSourceKey] ?? '';

  const [state, setState] = useState<DesktopState>('idle');
  const [disconnected, setDisconnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [frameSrc, setFrameSrc] = useState('');
  const [meta, setMeta] = useState<FrameMeta | null>(null);
  const [sources, setSources] = useState<DesktopSource[]>([]);
  const [fpsDisplay, setFpsDisplay] = useState(0);
  const [bpsDisplay, setBpsDisplay] = useState(0);
  const [connectSeq, setConnectSeq] = useState(0);

  const frameCountRef = useRef(0);
  const frameBytesRef = useRef(0);
  const lastMoveSentRef = useRef(0);

  const updateSettings = useCallback((patch: Partial<DesktopSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const updateDeviceSource = useCallback(
    (source: string) => {
      const key = String(device.id);
      setDeviceSources((prev) => {
        const next = { ...prev, ...loadDeviceSources() };
        if (source) {
          next[key] = source;
        } else {
          delete next[key];
        }
        saveDeviceSources(next);
        return next;
      });
    },
    [device.id],
  );

  /* Clear ephemeral session state when switching to a different device */
  useEffect(() => {
    setDisconnected(false);
    setErrorMsg('');
    setFrameSrc('');
    setMeta(null);
    setSources([]);
  }, [device.id]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setFpsDisplay(frameCountRef.current);
      setBpsDisplay(frameBytesRef.current);
      frameCountRef.current = 0;
      frameBytesRef.current = 0;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const controlling = state === 'connected' && settings.control && !meta?.viewOnly;

  const sendInput = useCallback(
    (payload: Record<string, unknown>) => {
      if (!settings.control || meta?.viewOnly) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    },
    [settings.control, meta?.viewOnly],
  );

  const sendSpecialKeyCombo = (combo: (typeof SPECIAL_KEYS)[number]) => {
    if (!controlling) return;
    for (const k of combo.keys) {
      sendInput({ type: 'key_down', ...k });
    }
    for (let i = combo.keys.length - 1; i >= 0; i--) {
      sendInput({ type: 'key_up', ...combo.keys[i] });
    }
    stageRef.current?.focus();
  };

  const mapPointerCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const img = imgRef.current;
      if (!img || !meta || meta.sourceWidth <= 0 || meta.sourceHeight <= 0) return null;
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      return {
        x: Math.round(rx * meta.sourceWidth),
        y: Math.round(ry * meta.sourceHeight),
      };
    },
    [meta],
  );

  const [stageWidth, setStageWidth] = useState(1920);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let timer: number | undefined;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const bucketed = Math.round((w * dpr) / 160) * 160;
        setStageWidth(clampInt(bucketed, 1280, 3840, 1920));
      }
    };
    measure();
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 300);
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  /* Compute effective capture maxWidth/maxHeight from auto vs manual mode */
  const effectiveBounds = useMemo(() => {
    if (settings.mode === 'manual') {
      return { maxWidth: settings.maxWidth, maxHeight: settings.maxHeight };
    }
    return { maxWidth: stageWidth, maxHeight: 0 };
  }, [settings.mode, settings.maxWidth, settings.maxHeight, stageWidth]);

  useEffect(() => {
    if (!token || !device.id || disconnected) return;
    let cancelled = false;
    setState('connecting');
    setErrorMsg('');

    request()<{ sessionId: string }>('/opsDevice/desktop/create', {
      token,
      method: 'POST',
      body: { deviceId: device.id },
    })
      .then((created) => {
        if (cancelled) return;
        const query: Record<string, string> = {
          sessionId: created.sessionId,
          token,
          fps: String(settings.fps),
          quality: String(settings.quality),
          maxWidth: String(effectiveBounds.maxWidth),
          maxHeight: String(effectiveBounds.maxHeight),
        };
        if (selectedSource) query.source = selectedSource;

        const wsUrl = buildAdminWSUrl('/opsDevice/desktop/ws', query);
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          if (!cancelled) setState('connected');
        });

        ws.addEventListener('message', (event) => {
          if (cancelled || typeof event.data !== 'string') return;
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              online?: boolean;
              meta?: FrameMeta;
              data?: string;
              error?: string;
            };
            if (msg.type === 'ready') {
              if (msg.online === false) {
                setState('error');
                setErrorMsg('目标设备当前未建立在线控制通道，请确认客户端运行正常。');
              }
            } else if (msg.type === 'frame' && msg.data) {
              frameCountRef.current += 1;
              frameBytesRef.current += Math.round((msg.data.length * 3) / 4);
              if (msg.meta) {
                setMeta(msg.meta);
                if (Array.isArray(msg.meta.sources) && msg.meta.sources.length > 0) {
                  setSources(msg.meta.sources);
                }
              }
              setFrameSrc(`data:image/jpeg;base64,${msg.data}`);
              setState('connected');
            } else if (msg.type === 'closed') {
              setState('closed');
              if (msg.error) setErrorMsg(msg.error);
            }
          } catch {
            /* ignore */
          }
        });

        ws.addEventListener('close', () => {
          if (!cancelled && wsRef.current === ws) {
            wsRef.current = null;
            setState((prev) => (prev === 'error' ? prev : 'closed'));
          }
        });

        ws.addEventListener('error', () => {
          if (!cancelled) {
            setState('error');
            setErrorMsg('远程桌面连接异常中断。');
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setState('error');
          setErrorMsg(err instanceof Error ? err.message : '无法建立远程桌面会话');
        }
      });

    return () => {
      cancelled = true;
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    };
  }, [
    token,
    device.id,
    disconnected,
    selectedSource,
    settings.fps,
    settings.quality,
    effectiveBounds.maxWidth,
    effectiveBounds.maxHeight,
    connectSeq,
  ]);

  const handleScreenshot = () => {
    if (!frameSrc) {
      appToast.warning('当前尚无画面可截图');
      return;
    }
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = frameSrc;
    a.download = `${device.name || `device-${device.id}`}-${stamp}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    appToast.success('已保存远程桌面截图');
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const sourceSelectOptions = useMemo(() => {
    const base = [{ value: '', label: '自动（主显示器）' }];
    let hasSelected = selectedSource === '';
    for (const s of sources) {
      if (s.id === selectedSource) hasSelected = true;
      const dims = s.width && s.height ? ` (${s.width}×${s.height})` : '';
      const primary = s.primary ? ' · 主屏' : '';
      base.push({
        value: s.id,
        label: `${s.name || s.id}${dims}${primary}`,
      });
    }
    if (!hasSelected && selectedSource) {
      base.push({
        value: selectedSource,
        label: `${selectedSource}（已记住）`,
      });
    }
    return base;
  }, [sources, selectedSource]);

  const statusTone =
    state === 'connected'
      ? 'positive'
      : state === 'connecting'
        ? 'info'
        : state === 'error'
          ? 'destructive'
          : 'neutral';
  const statusLabel =
    state === 'connected'
      ? '已连接'
      : state === 'connecting'
        ? '连接中…'
        : state === 'error'
          ? '连接异常'
          : '已断开';

  const streamInfo = meta
    ? [
        `${meta.sourceWidth}×${meta.sourceHeight}${
          meta.width !== meta.sourceWidth ? ` → ${meta.width}×${meta.height}` : ''
        }`,
        meta.format.toUpperCase(),
        meta.viewOnly ? '仅查看' : meta.inputBackend ? `输入：${meta.inputBackend}` : '键鼠可用',
      ].join(' · ')
    : '';

  const frameLine = state === 'connected' ? `${fpsDisplay} fps · ${formatRate(bpsDisplay)}` : '';

  return (
    <Card className="flex h-[calc(100vh-14.5rem)] min-h-[500px] flex-col overflow-hidden" data-desktop-workspace="">
      {/* Row 1: RDev Primary Toolbar (stable, never reflows on frame stats) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge dot tone={statusTone}>
            {statusLabel}
          </Badge>
          <span className="font-medium text-foreground">
            {device.name} (#{device.id})
          </span>
          {meta?.viewOnly && (
            <Badge pill tone="warning">
              仅查看（设备未开放输入权限）
            </Badge>
          )}
          {!online && (
            <Badge pill tone="warning">
              设备离线
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            kind={settingsOpen ? 'secondary' : 'quiet'}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <Icon name="settings" size={14} />
            <span>控制选项</span>
          </Button>
          <Tooltip label="保存当前画面截图">
            <Button kind="quiet" disabled={!frameSrc} onClick={handleScreenshot}>
              <Icon name="download" size={14} />
              <span>截图</span>
            </Button>
          </Tooltip>
          <Button kind="quiet" onClick={handleFullscreen}>
            全屏
          </Button>
          {state === 'connected' || state === 'connecting' ? (
            <Button
              kind="quiet"
              onClick={() => {
                setDisconnected(true);
                try {
                  wsRef.current?.close();
                } catch {
                  /* ignore */
                }
                setState('closed');
              }}
            >
              断开
            </Button>
          ) : null}
          <Button
            onClick={() => {
              setDisconnected(false);
              setConnectSeq((s) => s + 1);
            }}
          >
            <Icon name="refresh" size={14} />
            <span>{disconnected ? '连接' : '重连'}</span>
          </Button>
        </div>
      </div>

      {/* Row 2: RDev Collapsible Control & Quality Options Panel */}
      {settingsOpen && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-seam bg-background px-3.5 py-2.5 text-xs">
          <SingleSelect
            label="显示源"
            layout="inline"
            size="compact"
            value={selectedSource}
            options={sourceSelectOptions}
            onValueChange={(source) => updateDeviceSource(source)}
          />

          <SingleSelect
            label="分辨率"
            layout="inline"
            size="compact"
            value={settings.mode}
            options={[
              { value: 'auto', label: '自适应' },
              { value: 'manual', label: '手动' },
            ]}
            onValueChange={(mode) => updateSettings({ mode })}
          />

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>帧率</span>
            <Input
              type="number"
              min={1}
              max={60}
              value={fpsDraft}
              onChange={(e) => setFpsDraft(e.target.value)}
              onBlur={() => {
                const clamped = clampInt(fpsDraft, 1, 60, settings.fps);
                setFpsDraft(String(clamped));
                if (clamped !== settings.fps) updateSettings({ fps: clamped });
              }}
              className="h-7 w-16 px-2 text-xs tabular-nums"
            />
          </label>

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>画质</span>
            <Input
              type="number"
              min={20}
              max={95}
              value={qualityDraft}
              onChange={(e) => setQualityDraft(e.target.value)}
              onBlur={() => {
                const clamped = clampInt(qualityDraft, 20, 95, settings.quality);
                setQualityDraft(String(clamped));
                if (clamped !== settings.quality) updateSettings({ quality: clamped });
              }}
              className="h-7 w-16 px-2 text-xs tabular-nums"
            />
          </label>

          <fieldset
            disabled={settings.mode !== 'manual'}
            className={cn(
              'm-0 flex flex-wrap items-center gap-3 border-0 p-0',
              settings.mode !== 'manual' && 'opacity-45',
            )}
          >
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大宽</span>
              <Input
                type="number"
                min={0}
                max={7680}
                placeholder="0"
                value={maxWidthDraft}
                onChange={(e) => setMaxWidthDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxWidthDraft, 0, 7680, settings.maxWidth);
                  setMaxWidthDraft(String(clamped));
                  if (clamped !== settings.maxWidth) updateSettings({ maxWidth: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大高</span>
              <Input
                type="number"
                min={0}
                max={4320}
                placeholder="0"
                value={maxHeightDraft}
                onChange={(e) => setMaxHeightDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxHeightDraft, 0, 4320, settings.maxHeight);
                  setMaxHeightDraft(String(clamped));
                  if (clamped !== settings.maxHeight) updateSettings({ maxHeight: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
          </fieldset>

          <SingleSelect
            label="视图"
            layout="inline"
            size="compact"
            value={settings.fit}
            options={[
              { value: 'fit', label: '适应窗口' },
              { value: 'actual', label: '实际大小 1:1' },
            ]}
            onValueChange={(fit) => updateSettings({ fit })}
          />

          <InlineSwitch
            label="键鼠控制"
            checked={settings.control && !meta?.viewOnly}
            disabled={Boolean(meta?.viewOnly)}
            onChange={(control) => updateSettings({ control })}
          />

          <InlineSwitch
            label="显示光标"
            checked={settings.showCursor}
            onChange={(showCursor) => updateSettings({ showCursor })}
          />

          <div className="flex flex-wrap items-center gap-1 border-l border-border-seam pl-3">
            <span className="mr-1 text-muted-foreground">组合键</span>
            {SPECIAL_KEYS.map((combo) => (
              <Button
                key={combo.label}
                kind="quiet"
                disabled={!controlling}
                onClick={() => sendSpecialKeyCombo(combo)}
                className="h-7 px-2 font-mono text-2xs"
              >
                {combo.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="border-b border-border-seam bg-surface-destructive px-3.5 py-2 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      {/* Stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        aria-label="远程桌面画布"
        onKeyDown={(e) => {
          if (!controlling) return;
          e.preventDefault();
          sendInput({
            type: 'key_down',
            key: e.key,
            code: e.code,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
            metaKey: e.metaKey,
          });
        }}
        onKeyUp={(e) => {
          if (!controlling) return;
          e.preventDefault();
          sendInput({
            type: 'key_up',
            key: e.key,
            code: e.code,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
            metaKey: e.metaKey,
          });
        }}
        className={cn(
          'flex min-h-0 flex-1 select-none overflow-auto bg-surface-recessed p-2 sm:p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          settings.fit === 'actual' ? 'items-start justify-start' : 'items-center justify-center',
        )}
      >
        {frameSrc ? (
          <img
            ref={imgRef}
            src={frameSrc}
            alt={`${device.name} 远程桌面画面`}
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
            onMouseMove={(e) => {
              const now = performance.now();
              if (now - lastMoveSentRef.current < 24) return;
              const pt = mapPointerCoords(e.clientX, e.clientY);
              if (!pt) return;
              lastMoveSentRef.current = now;
              sendInput({ type: 'mouse_move', x: pt.x, y: pt.y });
            }}
            onMouseDown={(e) => {
              stageRef.current?.focus();
              const pt = mapPointerCoords(e.clientX, e.clientY);
              if (!pt) return;
              sendInput({ type: 'mouse_down', x: pt.x, y: pt.y, button: e.button });
            }}
            onMouseUp={(e) => {
              const pt = mapPointerCoords(e.clientX, e.clientY);
              if (!pt) return;
              sendInput({ type: 'mouse_up', x: pt.x, y: pt.y, button: e.button });
            }}
            onWheel={(e) => {
              const pt = mapPointerCoords(e.clientX, e.clientY);
              if (!pt) return;
              sendInput({
                type: 'wheel',
                x: pt.x,
                y: pt.y,
                deltaX: Math.round(e.deltaX),
                deltaY: Math.round(e.deltaY),
              });
            }}
            className={cn(
              'rounded-lg border border-border-seam bg-black',
              settings.fit === 'fit' ? 'max-h-full max-w-full object-contain' : 'max-w-none',
              controlling ? (settings.showCursor ? 'cursor-crosshair' : 'cursor-none') : 'cursor-default',
            )}
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <Icon name="device" size={28} className="opacity-60" />
            <span>
              {state === 'connecting'
                ? '正在建立远程桌面通道并等待首帧画面…'
                : errorMsg || (disconnected ? '已主动断开连接，点击右上角「连接」重新接入。' : '暂无画面输出，请确认设备在线并已登录桌面会话。')}
            </span>
          </div>
        )}
      </div>

      {/* Row 3: RDev DesktopSessionBar (control ownership + stream info + live fps/rate) */}
      {(controlling || streamInfo || frameLine) && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-seam bg-sidebar px-3.5 py-1.5 text-xs text-muted-foreground">
          {controlling && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-timeline-accent/40 bg-timeline-accent/10 px-2 py-0.5 text-timeline-accent">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
              正在控制中
              <button
                type="button"
                onClick={() => updateSettings({ control: false })}
                className="cursor-pointer rounded underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                释放控制
              </button>
            </span>
          )}
          {streamInfo && (
            <span className="min-w-0 truncate font-mono text-2xs" title={streamInfo}>
              {streamInfo}
            </span>
          )}
          {frameLine && (
            <span className="ml-auto shrink-0 font-mono text-2xs tabular-nums">
              {frameLine}
            </span>
          )}
        </div>
      )}
    </Card>
  );
}
