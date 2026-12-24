import type { MutableRefObject, RefObject } from 'react';
import { Icon, cn } from '../../../components/ui';

export interface MjpegDesktopStageProps {
  active: boolean;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  lastMoveSentRef: MutableRefObject<number>;
  hasFrame: boolean;
  fit: 'fit' | 'fill' | 'actual';
  controlling: boolean;
  showCursor: boolean;
  remoteCssCursor?: string | null;
  state: 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
  errorMsg?: string;
  disconnected: boolean;
  mapPointerCoords: (clientX: number, clientY: number) => { x: number; y: number } | null;
  sendInput: (payload: Record<string, unknown>) => void;
}

/**
 * Reusable MJPEG binary `<canvas>` remote desktop stage (compat fallback protocol).
 */
export function MjpegDesktopStage({
  active,
  canvasRef,
  stageRef,
  lastMoveSentRef,
  hasFrame,
  fit,
  controlling,
  showCursor,
  remoteCssCursor,
  state,
  errorMsg,
  disconnected,
  mapPointerCoords,
  sendInput,
}: MjpegDesktopStageProps) {
  return (
    <>
      <canvas
        ref={canvasRef}
        onContextMenu={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          const now = performance.now();
          if (now - lastMoveSentRef.current < 20) return;
          const pt = mapPointerCoords(e.clientX, e.clientY);
          if (!pt) return;
          lastMoveSentRef.current = now;
          sendInput({ type: 'mouse_move', x: pt.x, y: pt.y });
        }}
        onPointerDown={(e) => {
          stageRef.current?.focus();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
          const pt = mapPointerCoords(e.clientX, e.clientY);
          if (!pt) return;
          sendInput({ type: 'mouse_down', x: pt.x, y: pt.y, button: e.button });
        }}
        onPointerUp={(e) => {
          try {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            /* ignore */
          }
          const pt = mapPointerCoords(e.clientX, e.clientY);
          if (!pt) return;
          sendInput({ type: 'mouse_up', x: pt.x, y: pt.y, button: e.button });
        }}
        onWheel={(e) => {
          if (!controlling) return;
          e.preventDefault();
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
        style={
          controlling && showCursor && remoteCssCursor ? { cursor: remoteCssCursor } : undefined
        }
        className={cn(
          'rounded-lg border border-border-seam bg-black',
          (!active || !hasFrame) && 'hidden',
          fit === 'fit'
            ? 'h-full w-full object-contain'
            : fit === 'fill'
              ? 'h-full w-full object-fill'
              : 'max-w-none',
          controlling
            ? !showCursor
              ? 'cursor-none'
              : remoteCssCursor
                ? undefined
                : 'cursor-default'
            : 'cursor-default',
        )}
      />

      {active && !hasFrame && (
        <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
          <Icon name="device" size={28} className="opacity-60" />
          <span>
            {state === 'connecting'
              ? '正在建立远程桌面通道并等待首帧画面…'
              : errorMsg ||
                (disconnected
                  ? '已主动断开连接，点击右上角「连接」重新接入。'
                  : '暂无画面输出，请确认设备在线并已登录桌面会话。')}
          </span>
        </div>
      )}
    </>
  );
}
