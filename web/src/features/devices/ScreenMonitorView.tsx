/* 32-way Screen Monitor Wall (manual opt-in, strictly capped at 32 simultaneous tiles, auto-pauses when hidden). */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { OsIcon } from '../../components/bb/os-icon';
import { useSession } from '../../state/session';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  Icon,
  SegmentedControl,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { paintBlobToCanvas, parseDesktopBinaryFrame } from './desktop-frame';
import { timeLabel } from './device-model';
import { StatusDot } from './monitor-primitives';

export const MAX_SCREEN_TILES = 32;

export type ScreenGridPreset = 'auto' | '2x2' | '3x3' | '4x4' | '8x4';

const GRID_CLASS: Record<Exclude<ScreenGridPreset, 'auto'>, string> = {
  '2x2': 'grid-cols-1 sm:grid-cols-2',
  '3x3': 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  '4x4': 'grid-cols-2 lg:grid-cols-4',
  '8x4': 'grid-cols-2 sm:grid-cols-4 xl:grid-cols-8',
};

function autoGridCols(count: number): 1 | 2 | 3 | 4 | 8 {
  if (count <= 1) return 1;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  if (count <= 16) return 4;
  return 8;
}

function autoGridClass(count: number): string {
  const cols = autoGridCols(count);
  if (cols === 1) return 'grid-cols-1';
  if (cols === 2) return 'grid-cols-1 sm:grid-cols-2';
  if (cols === 3) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
  if (cols === 4) return 'grid-cols-2 lg:grid-cols-4';
  return 'grid-cols-2 sm:grid-cols-4 xl:grid-cols-8';
}

function presetCols(preset: ScreenGridPreset, count: number): 1 | 2 | 3 | 4 | 8 {
  if (preset === 'auto') return autoGridCols(count);
  if (preset === '2x2') return 2;
  if (preset === '3x3') return 3;
  if (preset === '4x4') return 4;
  return 8;
}

function tileStreamProfile(cols: 1 | 2 | 3 | 4 | 8, focused: boolean): { fps: string; quality: string; maxWidth: string } {
  if (focused || cols === 1) {
    return { fps: '6', quality: '84', maxWidth: '1920' };
  }
  if (cols === 2) {
    return { fps: '2', quality: '78', maxWidth: '1280' };
  }
  if (cols === 3) {
    return { fps: '2', quality: '74', maxWidth: '960' };
  }
  if (cols === 4) {
    return { fps: '1', quality: '70', maxWidth: '720' };
  }
  return { fps: '1', quality: '64', maxWidth: '480' };
}

function rememberedDeviceSource(deviceId: number): string {
  try {
    const raw = window.localStorage.getItem('auroraops.desktop.device-sources.v1');
    if (!raw) return '';
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const v = parsed?.[String(deviceId)];
    return typeof v === 'string' ? v.trim() : '';
  } catch {
    return '';
  }
}

const monitorApi = () => createApiClient(window.location.href);

function ScreenTileFeed({
  device,
  paused,
  focused,
  cols,
}: {
  device: DeviceRow;
  paused: boolean;
  focused: boolean;
  cols: 1 | 2 | 3 | 4 | 8;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paintingRef = useRef(false);
  const pendingBlobRef = useRef<Blob | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [feedError, setFeedError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const profile = tileStreamProfile(cols, focused);
  const latestProfileRef = useRef(profile);
  latestProfileRef.current = profile;

  /* Live reconfigure when grid preset or zoom changes without tearing down the WebSocket */
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'config',
        fps: Number(profile.fps),
        quality: Number(profile.quality),
        maxWidth: Number(profile.maxWidth),
        maxHeight: 0,
      }),
    );
  }, [profile.fps, profile.quality, profile.maxWidth]);

  useEffect(() => {
    if (!token || !device.online || paused || typeof WebSocket === 'undefined') {
      return;
    }
    let cancelled = false;
    setFeedError('');

    const schedulePaint = (blob: Blob) => {
      pendingBlobRef.current = blob;
      if (paintingRef.current) return;
      const drain = async () => {
        paintingRef.current = true;
        try {
          while (pendingBlobRef.current) {
            const next = pendingBlobRef.current;
            pendingBlobRef.current = null;
            const canvas = canvasRef.current;
            if (canvas) {
              await paintBlobToCanvas(canvas, next);
            }
          }
        } catch {
          /* ignore */
        } finally {
          paintingRef.current = false;
        }
      };
      void drain();
    };

    monitorApi()<{ sessionId: string }>('/opsDevice/desktop/create', {
      token,
      method: 'POST',
      body: { deviceId: device.id },
    })
      .then((created) => {
        if (cancelled) return;
        const cur = latestProfileRef.current;
        const query: Record<string, string> = {
          sessionId: created.sessionId,
          fps: cur.fps,
          quality: cur.quality,
          maxWidth: cur.maxWidth,
          thumbnail: '1',
          binary: '1',
        };
        const source = rememberedDeviceSource(device.id);
        if (source) query.source = source;
        const wsUrl = buildAdminWSUrl('/opsDevice/desktop/ws', query);
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token }));
        });

        ws.addEventListener('message', (event) => {
          if (cancelled) return;
          if (event.data instanceof ArrayBuffer) {
            const parsed = parseDesktopBinaryFrame(event.data);
            if (parsed) {
              setHasFrame((prev) => (prev ? prev : true));
              setFeedError('');
              schedulePaint(parsed.jpegBlob);
            }
            return;
          }
          if (typeof event.data !== 'string') return;
          try {
            const msg = JSON.parse(event.data) as { type?: string; data?: string; error?: string };
            if (msg.type === 'frame' && msg.data) {
              const raw = atob(msg.data);
              const arr = new Uint8Array(raw.length);
              for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
              setHasFrame(true);
              setFeedError('');
              schedulePaint(new Blob([arr], { type: 'image/jpeg' }));
            } else if (msg.type === 'closed' && msg.error) {
              setFeedError(msg.error);
            }
          } catch {
            /* ignore */
          }
        });
        ws.addEventListener('error', () => {
          if (!cancelled) setFeedError('画面通道连接失败');
        });
        ws.addEventListener('close', () => {
          if (!cancelled) {
            setFeedError((prev) => prev || '画面通道已断开');
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setFeedError(err instanceof Error ? err.message : '无法建立屏幕订阅');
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
  }, [token, device.id, device.online, paused, retrySeq]);

  return (
    <div
      className={cn(
        'relative flex items-center justify-center overflow-hidden',
        hasFrame && device.online ? 'bg-black' : 'bg-surface-recessed/70 p-4 text-center',
        focused ? 'min-h-[420px]' : 'aspect-video min-h-[140px]',
      )}
    >
      <canvas
        ref={canvasRef}
        aria-label={`${device.name} 实时画面`}
        className={cn('h-full w-full object-contain', (!hasFrame || !device.online) && 'hidden')}
      />
      {hasFrame && device.online ? (
        <div className="absolute right-2 bottom-2 flex items-center gap-1.5 opacity-85">
          <Link
            to={`/ops/desktop?deviceId=${device.id}`}
            className="rounded border border-border-seam bg-card/90 px-2 py-0.5 text-[11px] text-foreground no-underline hover:bg-card"
          >
            远程桌面
          </Link>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-2">
          <Icon
            name="device"
            size={focused ? 28 : 20}
            className="text-muted-foreground/60"
          />
          <div className="space-y-0.5 text-xs">
            <div className={cn('font-medium', feedError ? 'text-destructive-text' : 'text-foreground')}>
              {!device.online
                ? '设备离线'
                : paused
                  ? '画面订阅已暂停'
                  : feedError || '正在拉取实时屏幕画面…'}
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              {device.ip || device.hostname || `#${device.id}`} · {timeLabel(device.heartbeatAt)}
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            {feedError && device.online && !paused && (
              <button
                type="button"
                onClick={() => setRetrySeq((s) => s + 1)}
                className="cursor-pointer rounded-md border border-border-seam bg-card px-2 py-1 text-[11px] text-foreground hover:bg-state-hover"
              >
                重试
              </button>
            )}
            <Link
              to={`/ops/desktop?deviceId=${device.id}`}
              className="rounded-md border border-border-seam bg-card px-2 py-1 text-[11px] text-foreground no-underline hover:bg-state-hover"
            >
              远程桌面
            </Link>
            <Link
              to={`/ops/telemetry?deviceId=${device.id}`}
              className="rounded-md border border-border-seam bg-card px-2 py-1 text-[11px] text-muted-foreground no-underline hover:bg-state-hover hover:text-foreground"
            >
              性能监控
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export interface ScreenMonitorViewProps {
  devices: DeviceRow[];
  watchedIds: number[];
  onChangeWatchedIds: (next: number[]) => void;
}

export function ScreenMonitorView({
  devices,
  watchedIds,
  onChangeWatchedIds,
}: ScreenMonitorViewProps) {
  const [preset, setPreset] = useState<ScreenGridPreset>('auto');
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [limitNotice, setLimitNotice] = useState('');
  const [paused, setPaused] = useState(false);
  const [userCleared, setUserCleared] = useState(false);
  const dismissedIdsRef = useRef<Set<number>>(new Set());
  const [pageHidden, setPageHidden] = useState(
    () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  );

  // Auto-join available devices (online first, up to MAX_SCREEN_TILES) without requiring manual selection.
  useEffect(() => {
    if (userCleared || devices.length === 0) return;
    const validIds = new Set(devices.map((d) => d.id));
    const kept = watchedIds.filter((id) => validIds.has(id) && !dismissedIdsRef.current.has(id));
    if (kept.length >= MAX_SCREEN_TILES) return;

    const existing = new Set(kept);
    const orderedCandidates = [...devices]
      .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
      .filter((d) => !existing.has(d.id) && !dismissedIdsRef.current.has(d.id))
      .slice(0, MAX_SCREEN_TILES - kept.length)
      .map((d) => d.id);

    if (orderedCandidates.length === 0 && kept.length === watchedIds.length) return;
    onChangeWatchedIds([...kept, ...orderedCandidates]);
  }, [devices, watchedIds, userCleared, onChangeWatchedIds]);

  // Auto-pause screen subscriptions when the browser tab is hidden.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => {
      setPageHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const deviceMap = useMemo(() => {
    const map = new Map<number, DeviceRow>();
    for (const d of devices) map.set(d.id, d);
    return map;
  }, [devices]);

  const watchedDevices = useMemo(
    () =>
      watchedIds
        .slice(0, MAX_SCREEN_TILES)
        .map((id) => deviceMap.get(id))
        .filter((d): d is DeviceRow => Boolean(d)),
    [watchedIds, deviceMap],
  );

  const focusedDevice = focusedId ? watchedDevices.find((d) => d.id === focusedId) ?? null : null;
  const effectivePaused = paused || pageHidden;

  function addDevice(id: number) {
    if (watchedIds.includes(id)) return;
    if (watchedIds.length >= MAX_SCREEN_TILES) {
      const msg = `屏幕监控最多同时查看 ${MAX_SCREEN_TILES} 路画面，请先移除已有窗口后再添加。`;
      setLimitNotice(msg);
      appToast.warning(msg);
      return;
    }
    dismissedIdsRef.current.delete(id);
    setUserCleared(false);
    setLimitNotice('');
    onChangeWatchedIds([...watchedIds, id]);
  }

  function removeDevice(id: number) {
    dismissedIdsRef.current.add(id);
    setLimitNotice('');
    if (focusedId === id) setFocusedId(null);
    onChangeWatchedIds(watchedIds.filter((item) => item !== id));
  }

  function restoreAllVisible() {
    dismissedIdsRef.current.clear();
    setUserCleared(false);
    setLimitNotice('');
    const candidates = [...devices]
      .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
      .slice(0, MAX_SCREEN_TILES)
      .map((d) => d.id);
    onChangeWatchedIds(candidates);
  }

  const activeCols = focusedDevice !== null ? 1 : presetCols(preset, watchedDevices.length);
  const gridClasses =
    focusedDevice !== null
      ? 'grid-cols-1'
      : preset === 'auto'
        ? autoGridClass(watchedDevices.length)
        : GRID_CLASS[preset];

  const tilesToRender = focusedDevice ? [focusedDevice] : watchedDevices;

  return (
    <div className="space-y-3" data-screen-monitor-view="">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-2.5 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={watchedDevices.length >= MAX_SCREEN_TILES ? 'warning' : 'info'}>
              {watchedDevices.length} / {MAX_SCREEN_TILES} 路同屏
            </Badge>
            <Button kind="primary" onClick={() => setPickerOpen((v) => !v)}>
              <Icon name="plus" size={14} />
              {pickerOpen ? '收起设备选择' : '添加监控设备'}
            </Button>
            <Button onClick={restoreAllVisible} disabled={devices.length === 0}>
              全部加入
            </Button>
            {watchedDevices.length > 0 && (
              <Button
                kind="quiet"
                onClick={() => {
                  setFocusedId(null);
                  setLimitNotice('');
                  setUserCleared(true);
                  onChangeWatchedIds([]);
                }}
              >
                清空画面
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<ScreenGridPreset>
              value={preset}
              onChange={(next) => {
                setFocusedId(null);
                setPreset(next);
              }}
              ariaLabel="屏幕监控网格布局"
              options={[
                { value: 'auto', label: '自动' },
                { value: '2x2', label: '2×2' },
                { value: '3x3', label: '3×3' },
                { value: '4x4', label: '4×4' },
                { value: '8x4', label: '8×4' },
              ]}
            />
            <Button onClick={() => setPaused((p) => !p)}>
              <Icon name={effectivePaused ? 'activity' : 'clock'} size={14} />
              {effectivePaused ? '恢复订阅' : '暂停刷新'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {limitNotice && (
        <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
          {limitNotice}
        </AlertBanner>
      )}

      {pickerOpen && (
        <Card>
          <CardContent className="space-y-2 p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">
                从当前筛选设备中选择加入画面墙（最多 {MAX_SCREEN_TILES} 路）
              </span>
              <span className="text-muted-foreground">
                共 {devices.length} 台设备
              </span>
            </div>
            <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
              {devices.map((d) => {
                const active = watchedIds.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => (active ? removeDevice(d.id) : addDevice(d.id))}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors',
                      active
                        ? 'border-primary/50 bg-state-active font-medium text-foreground'
                        : 'border-border-seam bg-card text-muted-foreground hover:bg-state-hover hover:text-foreground',
                    )}
                  >
                    <StatusDot online={Boolean(d.online)} className="size-1.5" />
                    <span className="max-w-44 truncate">{d.name}</span>
                    <Icon name={active ? 'check' : 'plus'} size={12} />
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {watchedDevices.length === 0 ? (
        <Card className="p-8">
          <Empty
            title="屏幕监控墙当前为空"
            text={
              devices.length === 0
                ? '当前筛选范围内暂无受管设备，请调整筛选条件后再查看。'
                : `已清空画面墙。点击「全部加入」或「添加监控设备」恢复查看，最多支持 ${MAX_SCREEN_TILES} 路同屏。`
            }
            action={
              devices.length > 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button kind="primary" onClick={restoreAllVisible}>
                    全部加入
                  </Button>
                  <Button onClick={() => setPickerOpen(true)}>选择设备</Button>
                </div>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className={cn('grid gap-3', gridClasses)} data-screen-grid="">
          {tilesToRender.map((device) => {
            const isFocused = focusedDevice?.id === device.id;
            return (
              <Card
                key={device.id}
                data-screen-tile={device.id}
                className="flex flex-col overflow-hidden"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-2.5 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusDot
                      online={Boolean(device.online)}
                      pulse={Boolean(device.online) && !effectivePaused}
                      className="size-2"
                    />
                    <OsIcon osName={device.osName} className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">{device.name}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip label={isFocused ? '退出单路放大' : '单路放大'}>
                      <button
                        type="button"
                        aria-label={isFocused ? `退出放大 ${device.name}` : `放大查看 ${device.name}`}
                        onClick={() => setFocusedId(isFocused ? null : device.id)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-state-hover hover:text-foreground"
                      >
                        <Icon name={isFocused ? 'rows' : 'out'} size={12} />
                      </button>
                    </Tooltip>
                    <Tooltip label="移出画面墙">
                      <button
                        type="button"
                        aria-label={`移出 ${device.name}`}
                        onClick={() => removeDevice(device.id)}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-state-hover hover:text-destructive-text"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </Tooltip>
                  </div>
                </div>

                <ScreenTileFeed
                  device={device}
                  paused={effectivePaused}
                  focused={isFocused}
                  cols={isFocused ? 1 : activeCols}
                />
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
