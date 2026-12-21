/* RDev-inspired GetBB interactive Remote Desktop workspace wired to /admin/opsDevice/desktop/create + WS. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { Badge, Button, Card, Icon, SegmentedControl, cn } from '../../components/ui';
import { useSession } from '../../state/session';

const request = () => createApiClient(window.location.href);

type DesktopState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
type QualityPreset = 'smooth' | 'balanced' | 'high';

const QUALITY_CFG: Record<QualityPreset, { fps: number; quality: number; maxWidth: number }> = {
  smooth: { fps: 12, quality: 52, maxWidth: 1280 },
  balanced: { fps: 8, quality: 68, maxWidth: 1440 },
  high: { fps: 6, quality: 82, maxWidth: 1920 },
};

interface FrameMeta {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  format: string;
  viewOnly?: boolean;
  ts?: number;
}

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

  const [state, setState] = useState<DesktopState>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [frameSrc, setFrameSrc] = useState('');
  const [meta, setMeta] = useState<FrameMeta | null>(null);
  const [quality, setQuality] = useState<QualityPreset>('balanced');
  const [controlEnabled, setControlEnabled] = useState(true);
  const [fpsDisplay, setFpsDisplay] = useState(0);
  const [connectSeq, setConnectSeq] = useState(0);

  const frameCountRef = useRef(0);
  const lastMoveSentRef = useRef(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setFpsDisplay(frameCountRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const sendInput = useCallback(
    (payload: Record<string, unknown>) => {
      if (!controlEnabled || meta?.viewOnly) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    },
    [controlEnabled, meta?.viewOnly],
  );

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

  useEffect(() => {
    if (!token || !device.id) return;
    let cancelled = false;
    setState('connecting');
    setErrorMsg('');
    setFrameSrc('');

    const cfg = QUALITY_CFG[quality];
    request()<{ sessionId: string }>('/opsDevice/desktop/create', {
      token,
      method: 'POST',
      body: { deviceId: device.id },
    })
      .then((created) => {
        if (cancelled) return;
        const wsUrl = buildAdminWSUrl('/opsDevice/desktop/ws', {
          sessionId: created.sessionId,
          token,
          fps: String(cfg.fps),
          quality: String(cfg.quality),
          maxWidth: String(cfg.maxWidth),
        });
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
              if (msg.meta) setMeta(msg.meta);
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
  }, [token, device.id, quality, connectSeq]);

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
      ? '画面已连接'
      : state === 'connecting'
        ? '正在连接…'
        : state === 'error'
          ? '连接异常'
          : '已断开';

  return (
    <Card className="flex flex-col overflow-hidden" data-desktop-workspace="">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge dot tone={statusTone}>
            {statusLabel}
          </Badge>
          <span className="font-medium text-foreground">
            {device.name} (#{device.id})
          </span>
          {meta && (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {meta.sourceWidth}×{meta.sourceHeight} · {fpsDisplay} fps
            </span>
          )}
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

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<QualityPreset>
            value={quality}
            onChange={setQuality}
            ariaLabel="画质预设"
            options={[
              { value: 'smooth', label: '流畅' },
              { value: 'balanced', label: '标准' },
              { value: 'high', label: '高清' },
            ]}
          />
          <Button
            kind={controlEnabled ? 'secondary' : 'quiet'}
            disabled={Boolean(meta?.viewOnly)}
            onClick={() => setControlEnabled((v) => !v)}
          >
            {controlEnabled ? '键鼠控制：开' : '键鼠控制：关'}
          </Button>
          <Button
            kind="quiet"
            onClick={() => {
              const el = stageRef.current;
              if (!el) return;
              if (document.fullscreenElement) {
                void document.exitFullscreen?.();
              } else {
                void el.requestFullscreen?.();
              }
            }}
          >
            全屏
          </Button>
          <Button onClick={() => setConnectSeq((s) => s + 1)}>
            <Icon name="refresh" size={14} />
            重连
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="border-b border-border-seam bg-destructive/10 px-3.5 py-2 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      <div
        ref={stageRef}
        tabIndex={0}
        aria-label="远程桌面画布"
        onKeyDown={(e) => {
          if (!controlEnabled || meta?.viewOnly) return;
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
          if (!controlEnabled || meta?.viewOnly) return;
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
          'flex min-h-[460px] h-[66vh] w-full select-none items-center justify-center overflow-hidden bg-black outline-none focus-visible:ring-2 focus-visible:ring-ring',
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
            className="max-h-full max-w-full cursor-crosshair object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <Icon name="device" size={28} className="opacity-60" />
            <span>
              {state === 'connecting'
                ? '正在建立远程桌面通道并等待首帧画面…'
                : errorMsg || '暂无画面输出，请确认设备在线并已登录桌面会话。'}
            </span>
          </div>
        )}
      </div>
    </Card>
  );
}
