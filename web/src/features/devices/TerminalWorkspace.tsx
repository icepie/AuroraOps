/* RDev-inspired interactive xterm.js remote terminal workspace wired to /admin/opsDevice/terminal/create + WS. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { Badge, Button, Card, Icon, cn } from '../../components/ui';
import { useSession } from '../../state/session';

const request = () => createApiClient(window.location.href);

type TermState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function TerminalWorkspace({
  device,
  online,
}: {
  device: Device;
  online: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [state, setState] = useState<TermState>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [dims, setDims] = useState({ cols: 80, rows: 24 });
  const [connectSeq, setConnectSeq] = useState(0);

  const connect = useCallback(async () => {
    if (!token || !device.id) return;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }

    setState('connecting');
    setErrorMsg('');

    const cols = termRef.current?.cols || 80;
    const rows = termRef.current?.rows || 24;
    setDims({ cols, rows });

    try {
      const created = await request()<{ sessionId: string; deviceId: number; wsPath: string }>(
        '/opsDevice/terminal/create',
        {
          token,
          method: 'POST',
          body: { deviceId: device.id, cols, rows },
        },
      );

      const wsUrl = buildAdminWSUrl('/opsDevice/terminal/ws', {
        sessionId: created.sessionId,
        token,
        cols: String(cols),
        rows: String(rows),
      });

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        setState('connected');
        termRef.current?.focus();
      });

      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            data?: string;
            online?: boolean;
            error?: string;
          };
          if (msg.type === 'ready') {
            if (msg.online === false) {
              setState('error');
              setErrorMsg('目标设备当前未建立在线控制通道，请确认客户端运行正常。');
              termRef.current?.writeln('\r\n\x1b[33m[AuroraOps] 设备当前未在线，等待重连…\x1b[0m');
            }
          } else if (msg.type === 'output' && msg.data) {
            termRef.current?.write(decodeBase64Bytes(msg.data));
          } else if (msg.type === 'exit') {
            setState('closed');
            if (msg.error) {
              setErrorMsg(msg.error);
              termRef.current?.writeln(`\r\n\x1b[31m[AuroraOps] 会话结束: ${msg.error}\x1b[0m`);
            } else {
              termRef.current?.writeln('\r\n\x1b[90m[AuroraOps] 远程终端会话已结束。\x1b[0m');
            }
          }
        } catch {
          /* ignore */
        }
      });

      ws.addEventListener('close', () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          setState((prev) => (prev === 'error' ? prev : 'closed'));
        }
      });

      ws.addEventListener('error', () => {
        setState('error');
        setErrorMsg('终端 WebSocket 连接异常中断。');
      });
    } catch (err) {
      setState('error');
      setErrorMsg(err instanceof Error ? err.message : '无法创建远程终端会话');
    }
  }, [token, device.id]);

  // Mount xterm.js instance once per device
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#58a6ff',
        selectionBackground: 'rgba(88, 166, 255, 0.28)',
      },
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);
    try {
      fit.fit();
    } catch {
      /* ignore hidden container */
    }

    termRef.current = term;
    fitRef.current = fit;
    setDims({ cols: term.cols, rows: term.rows });

    const dataDisp = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data: encodeBase64Utf8(data) }));
      }
    });

    const resizeDisp = term.onResize(({ cols, rows }) => {
      setDims({ cols, rows });
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            try {
              fit.fit();
            } catch {
              /* ignore */
            }
          })
        : null;
    ro?.observe(el);

    return () => {
      ro?.disconnect();
      dataDisp.dispose();
      resizeDisp.dispose();
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [device.id]);

  // Auto-connect when mounted or reconnecting
  useEffect(() => {
    void connect();
    return () => {
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    };
  }, [connect, connectSeq]);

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
      ? '终端已连接'
      : state === 'connecting'
        ? '正在连接…'
        : state === 'error'
          ? '连接异常'
          : '已断开';

  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge dot tone={statusTone}>
            {statusLabel}
          </Badge>
          <span className="font-medium text-foreground">
            {device.name} (#{device.id})
          </span>
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {dims.cols}×{dims.rows}
          </span>
          {!online && (
            <Badge pill tone="warning">
              设备离线
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            kind="quiet"
            onClick={() => {
              termRef.current?.clear();
              termRef.current?.focus();
            }}
          >
            清屏
          </Button>
          <Button
            onClick={() => {
              termRef.current?.reset();
              setConnectSeq((s) => s + 1);
            }}
          >
            <Icon name="refresh" size={14} />
            重新连接
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="border-b border-border-seam bg-destructive/10 px-3.5 py-2 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      <div
        ref={hostRef}
        data-terminal-canvas=""
        onClick={() => termRef.current?.focus()}
        className={cn(
          'h-[62vh] min-h-[420px] w-full overflow-hidden bg-[#0d1117] p-2',
        )}
      />
    </Card>
  );
}
