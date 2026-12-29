import type { DragEvent, PointerEvent, RefObject } from 'react';
import { Icon, cn } from '../../../components/ui';
import type { WallpaperWatermarkConfig } from '../wallpaper-watermark';
import { FIT_MODES, type FitMode } from './wallpaper-helpers';

export interface WallpaperMonitorPreviewProps {
  monitorRef: RefObject<HTMLDivElement | null>;
  previewUrl: string;
  previewReady: boolean;
  fit: FitMode;
  onSelectFit: (fit: FitMode) => void;
  dragging: boolean;
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
  onPickLocalFile: () => void;
  onImageLoaded: (dims: { w: number; h: number }) => void;
  watermarkActive: boolean;
  wm: WallpaperWatermarkConfig;
  wmDragging: boolean;
  showWmLogo: boolean;
  showWmText: boolean;
  logoPreview: string;
  previewWatermarkText: string;
  onWatermarkPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
  onWatermarkPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
  onWatermarkPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
}

export function WallpaperMonitorPreview({
  monitorRef,
  previewUrl,
  previewReady,
  fit,
  onSelectFit,
  dragging,
  onDragOver,
  onDragLeave,
  onDrop,
  onPickLocalFile,
  onImageLoaded,
  watermarkActive,
  wm,
  wmDragging,
  showWmLogo,
  showWmText,
  logoPreview,
  previewWatermarkText,
  onWatermarkPointerDown,
  onWatermarkPointerMove,
  onWatermarkPointerUp,
}: WallpaperMonitorPreviewProps) {
  return (
    <>
      <div className="mx-auto max-w-2xl">
        <div
          ref={monitorRef}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onClick={() => {
            if (!previewUrl) onPickLocalFile();
          }}
          className={cn(
            'relative aspect-video w-full overflow-hidden rounded-2xl border-[6px] border-zinc-800 bg-zinc-950 shadow-xl transition-all select-none',
            dragging && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
            !previewUrl && 'cursor-pointer hover:border-zinc-700',
          )}
        >
          {previewReady ? (
            <>
              {fit === 'tile' ? (
                <div
                  className="size-full"
                  style={{
                    backgroundImage: `url(${previewUrl})`,
                    backgroundRepeat: 'repeat',
                    backgroundSize: '180px auto',
                  }}
                />
              ) : (
                <img
                  src={previewUrl}
                  alt="壁纸实时预览"
                  draggable={false}
                  onLoad={(e) =>
                    onImageLoaded({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  className={cn(
                    'size-full transition-all duration-200',
                    fit === 'fill' && 'object-cover',
                    fit === 'fit' && 'object-contain',
                    fit === 'stretch' && 'object-fill',
                    fit === 'center' && 'object-none object-center',
                  )}
                />
              )}

              {/* Live Watermark Overlay */}
              {watermarkActive && wm.layout === 'single' && (
                <div
                  onPointerDown={onWatermarkPointerDown}
                  onPointerMove={onWatermarkPointerMove}
                  onPointerUp={onWatermarkPointerUp}
                  onPointerCancel={onWatermarkPointerUp}
                  style={{
                    left: `${wm.xPct}%`,
                    top: `${wm.yPct}%`,
                    opacity: wm.opacity,
                    transform: `translate(-50%, -50%) rotate(${wm.angle}deg)`,
                  }}
                  title="按住鼠标可直接拖拽调整水印位置"
                  className={cn(
                    'absolute z-10 flex cursor-grab flex-col items-center gap-1 rounded-md border border-dashed px-2 py-1 transition-shadow active:cursor-grabbing',
                    wmDragging
                      ? 'border-sky-400 bg-black/25 shadow-lg'
                      : 'border-white/30 hover:border-sky-400/80 hover:bg-black/15',
                  )}
                >
                  {showWmLogo && (
                    <img
                      src={logoPreview}
                      alt="水印 Logo"
                      draggable={false}
                      style={{ width: `${Math.max(24, wm.logoScalePct * 5.2)}px` }}
                      className="h-auto object-contain"
                    />
                  )}
                  {showWmText && (
                    <div
                      style={{
                        color: wm.color,
                        fontSize: `${Math.max(10, wm.fontSizePct * 3.6)}px`,
                        textShadow: '0 1px 4px rgba(0,0,0,0.55)',
                      }}
                      className="whitespace-pre-wrap text-center font-semibold leading-tight"
                    >
                      {previewWatermarkText}
                    </div>
                  )}
                </div>
              )}

              {watermarkActive && wm.layout === 'tile' && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 grid grid-cols-3 grid-rows-3 items-center justify-items-center overflow-hidden p-4"
                  style={{ opacity: wm.opacity }}
                >
                  {Array.from({ length: 9 }).map((_, idx) => (
                    <div
                      key={idx}
                      style={{ transform: `rotate(${wm.angle}deg)` }}
                      className="flex flex-col items-center gap-0.5"
                    >
                      {showWmLogo && (
                        <img
                          src={logoPreview}
                          alt=""
                          draggable={false}
                          style={{ width: `${Math.max(18, wm.logoScalePct * 3.2)}px` }}
                          className="h-auto object-contain"
                        />
                      )}
                      {showWmText && (
                        <div
                          style={{
                            color: wm.color,
                            fontSize: `${Math.max(9, wm.fontSizePct * 2.6)}px`,
                            textShadow: '0 1px 3px rgba(0,0,0,0.45)',
                          }}
                          className="whitespace-pre-wrap text-center font-semibold leading-tight"
                        >
                          {previewWatermarkText}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="flex size-full flex-col items-center justify-center gap-2.5 p-6 text-center text-zinc-400">
              <div className="flex size-12 items-center justify-center rounded-2xl border border-zinc-700/80 bg-zinc-900 text-zinc-300">
                <Icon name="monitor" size={24} />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-zinc-200">
                  拖拽壁纸图片到此处，或点击上传
                </p>
                <p className="text-xs text-zinc-400">
                  支持 PNG / JPG / WebP / BMP，建议分辨率 1920×1080 或更高
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Minimal Monitor Stand */}
        <div className="mx-auto h-3 w-20 rounded-b-md bg-zinc-800/80" />
        <div className="mx-auto h-1.5 w-36 rounded-full bg-zinc-800/60" />
      </div>

      {/* Display Mode Cards */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">画面适配模式</span>
          <span className="text-[11px] text-muted-foreground">
            实时预览不同分辨率终端上的展示效果
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-5">
          {FIT_MODES.map((m) => {
            const active = fit === m.value;
            return (
              <button
                key={m.value}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectFit(m.value)}
                className={cn(
                  'flex cursor-pointer flex-col items-start rounded-xl border p-2.5 text-left transition-colors',
                  active
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border-seam bg-surface-recessed text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                )}
              >
                <span className="text-xs font-medium text-foreground">{m.label}</span>
                <span className="mt-1 text-[10px] leading-snug text-muted-foreground">
                  {m.desc}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
