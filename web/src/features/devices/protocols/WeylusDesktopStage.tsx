import type { CSSProperties, RefObject } from 'react';
import { Icon, cn } from '../../../components/ui';

export interface WeylusDesktopStageProps {
  viewerRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  overlayRef: RefObject<HTMLDivElement | null>;
  hasFrame: boolean;
  controlling: boolean;
  showCursor: boolean;
  objectFit: CSSProperties['objectFit'];
  state: 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
  errorMsg?: string;
  disconnected: boolean;
  onVideoDims: (dims: { w: number; h: number }) => void;
}

/**
 * Reusable Weylus (GPU H.264/fMP4 MSE `<video>` + interactive overlay) remote desktop stage.
 */
export function WeylusDesktopStage({
  viewerRef,
  videoRef,
  overlayRef,
  hasFrame,
  controlling,
  showCursor,
  objectFit,
  state,
  errorMsg,
  disconnected,
  onVideoDims,
}: WeylusDesktopStageProps) {
  return (
    <div
      ref={viewerRef}
      className="relative min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-border-seam bg-black"
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth && v.videoHeight) {
            onVideoDims({ w: v.videoWidth, h: v.videoHeight });
          }
        }}
        onResize={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth && v.videoHeight) {
            onVideoDims({ w: v.videoWidth, h: v.videoHeight });
          }
        }}
        className={cn('block h-full w-full bg-black', !hasFrame && 'hidden')}
        style={{ objectFit }}
      />
      <div
        ref={overlayRef}
        tabIndex={0}
        aria-label="远程桌面交互层"
        className={cn(
          'absolute inset-0 touch-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          controlling ? (showCursor ? 'cursor-none' : 'cursor-crosshair') : 'cursor-default',
        )}
      />
      {!hasFrame && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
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
    </div>
  );
}
