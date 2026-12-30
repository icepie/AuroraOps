import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { Badge, Button, Icon, Input, cn } from '../../../components/ui';
import type { WallpaperWatermarkConfig } from '../wallpaper-watermark';
import {
  FIT_MODES,
  MULTI_ASPECT_COMPARE_IDS,
  PREVIEW_RESOLUTIONS,
  analyzeWallpaperSuitability,
  clampResolutionDimension,
  detectCurrentScreenResolution,
  formatAspectRatio,
  getFitModeGrade,
  type FitMode,
  type PreviewResolution,
  type SuitabilityGrade,
} from './wallpaper-helpers';

export interface WallpaperPreviewSurfaceProps {
  surfaceRef?: RefObject<HTMLDivElement | null>;
  previewUrl: string;
  previewReady: boolean;
  imageDims: { w: number; h: number } | null;
  targetResolution: { width: number; height: number };
  fit: FitMode;
  watermarkActive: boolean;
  wm: WallpaperWatermarkConfig;
  wmDragging?: boolean;
  showWmLogo: boolean;
  showWmText: boolean;
  logoPreview: string;
  previewWatermarkText: string;
  interactiveWatermark?: boolean;
  onImageLoaded?: (dims: { w: number; h: number }) => void;
  onWatermarkPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
  onWatermarkPointerMove?: (e: PointerEvent<HTMLDivElement>) => void;
  onWatermarkPointerUp?: (e: PointerEvent<HTMLDivElement>) => void;
  className?: string;
}

/**
 * Pixel-proportionally accurate wallpaper + watermark preview surface.
 * Matches target screen aspect ratio and scales center/tile/watermark sizes
 * relative to the actual rendered box size.
 */
export function WallpaperPreviewSurface({
  surfaceRef,
  previewUrl,
  previewReady,
  imageDims,
  targetResolution,
  fit,
  watermarkActive,
  wm,
  wmDragging = false,
  showWmLogo,
  showWmText,
  logoPreview,
  previewWatermarkText,
  interactiveWatermark = false,
  onImageLoaded,
  onWatermarkPointerDown,
  onWatermarkPointerMove,
  onWatermarkPointerUp,
  className,
}: WallpaperPreviewSurfaceProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 640, h: 360 });

  useEffect(() => {
    const el = surfaceRef?.current ?? internalRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [surfaceRef, targetResolution.width, targetResolution.height]);

  const setRefs = (node: HTMLDivElement | null) => {
    internalRef.current = node;
    if (surfaceRef && 'current' in surfaceRef) {
      (surfaceRef as { current: HTMLDivElement | null }).current = node;
    }
  };

  // Match wallpaper-watermark.ts formulas: fontSize = H * fontSizePct/100, logoW = W * logoScalePct/100
  const singleFontPx = Math.max(8, (boxSize.h * wm.fontSizePct) / 100);
  const singleLogoPx = Math.max(12, (boxSize.w * wm.logoScalePct) / 100);
  const tileFontPx = Math.max(7, singleFontPx * 0.72);
  const tileLogoPx = Math.max(10, singleLogoPx * 0.65);

  const centerStyle = useMemo(() => {
    if (fit !== 'center' || !imageDims || imageDims.w <= 0 || imageDims.h <= 0) return undefined;
    return {
      width: `${(imageDims.w / targetResolution.width) * 100}%`,
      height: `${(imageDims.h / targetResolution.height) * 100}%`,
      maxWidth: 'none',
    };
  }, [fit, imageDims, targetResolution.width, targetResolution.height]);

  const tileStyle = useMemo(() => {
    if (fit !== 'tile') return undefined;
    if (!imageDims || imageDims.w <= 0 || imageDims.h <= 0) {
      return {
        backgroundImage: `url(${previewUrl})`,
        backgroundRepeat: 'repeat',
        backgroundPosition: 'top left',
        backgroundSize: '25% auto',
      };
    }
    return {
      backgroundImage: `url(${previewUrl})`,
      backgroundRepeat: 'repeat',
      backgroundPosition: 'top left',
      backgroundSize: `${(imageDims.w / targetResolution.width) * 100}% ${(imageDims.h / targetResolution.height) * 100}%`,
    };
  }, [fit, imageDims, previewUrl, targetResolution.width, targetResolution.height]);

  return (
    <div
      ref={setRefs}
      style={{ aspectRatio: `${targetResolution.width} / ${targetResolution.height}` }}
      className={cn('relative w-full overflow-hidden bg-zinc-950 select-none', className)}
    >
      {previewReady && (
        <>
          {fit === 'tile' ? (
            <>
              <div className="size-full" style={tileStyle} />
              {/* Hidden image probe to ensure natural dims are captured if switching straight to tile */}
              {!imageDims && onImageLoaded && (
                <img
                  src={previewUrl}
                  alt=""
                  className="hidden"
                  onLoad={(e) =>
                    onImageLoaded({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                />
              )}
            </>
          ) : fit === 'center' && centerStyle ? (
            <img
              src={previewUrl}
              alt="壁纸实时预览"
              draggable={false}
              style={centerStyle}
              onLoad={
                onImageLoaded
                  ? (e) =>
                      onImageLoaded({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                  : undefined
              }
              className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-all duration-200"
            />
          ) : (
            <img
              src={previewUrl}
              alt="壁纸实时预览"
              draggable={false}
              onLoad={
                onImageLoaded
                  ? (e) =>
                      onImageLoaded({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      })
                  : undefined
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
              onPointerDown={interactiveWatermark ? onWatermarkPointerDown : undefined}
              onPointerMove={interactiveWatermark ? onWatermarkPointerMove : undefined}
              onPointerUp={interactiveWatermark ? onWatermarkPointerUp : undefined}
              onPointerCancel={interactiveWatermark ? onWatermarkPointerUp : undefined}
              style={{
                left: `${wm.xPct}%`,
                top: `${wm.yPct}%`,
                opacity: wm.opacity,
                transform: `translate(-50%, -50%) rotate(${wm.angle}deg)`,
              }}
              title={interactiveWatermark ? '按住鼠标可直接拖拽调整水印位置' : undefined}
              className={cn(
                'absolute z-10 flex flex-col items-center gap-1 rounded-md px-2 py-1 transition-shadow',
                interactiveWatermark && 'cursor-grab border border-dashed active:cursor-grabbing',
                interactiveWatermark &&
                  (wmDragging
                    ? 'border-sky-400 bg-black/25 shadow-lg'
                    : 'border-white/30 hover:border-sky-400/80 hover:bg-black/15'),
                !interactiveWatermark && 'pointer-events-none',
              )}
            >
              {showWmLogo && (
                <img
                  src={logoPreview}
                  alt="水印 Logo"
                  draggable={false}
                  style={{ width: `${singleLogoPx}px` }}
                  className="h-auto object-contain"
                />
              )}
              {showWmText && (
                <div
                  style={{
                    color: wm.color,
                    fontSize: `${singleFontPx}px`,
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
                      style={{ width: `${tileLogoPx}px` }}
                      className="h-auto object-contain"
                    />
                  )}
                  {showWmText && (
                    <div
                      style={{
                        color: wm.color,
                        fontSize: `${tileFontPx}px`,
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
      )}
    </div>
  );
}

const GRADE_DOT: Record<SuitabilityGrade, string> = {
  good: 'bg-emerald-500',
  fair: 'bg-amber-500',
  poor: 'bg-rose-500',
};

const GRADE_BADGE_TONE: Record<SuitabilityGrade, 'positive' | 'warning' | 'destructive'> = {
  good: 'positive',
  fair: 'warning',
  poor: 'destructive',
};

const GRADE_TEXT: Record<SuitabilityGrade, string> = {
  good: 'text-emerald-700 dark:text-emerald-400',
  fair: 'text-amber-700 dark:text-amber-400',
  poor: 'text-rose-700 dark:text-rose-400',
};

export interface WallpaperMonitorPreviewProps {
  monitorRef: RefObject<HTMLDivElement | null>;
  previewUrl: string;
  previewReady: boolean;
  imageDims: { w: number; h: number } | null;
  fileSizeBytes?: number;
  targetResolution: PreviewResolution;
  onSelectResolution: (res: PreviewResolution) => void;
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
  imageDims,
  fileSizeBytes,
  targetResolution,
  onSelectResolution,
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
  const [customOpen, setCustomOpen] = useState(false);
  const [customWidth, setCustomWidth] = useState(String(targetResolution.width));
  const [customHeight, setCustomHeight] = useState(String(targetResolution.height));
  const [showCompare, setShowCompare] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  const currentScreenRes = useMemo(() => detectCurrentScreenResolution(), []);

  const resolutionChoices = useMemo(() => {
    if (!currentScreenRes) return PREVIEW_RESOLUTIONS;
    const duplicate = PREVIEW_RESOLUTIONS.some(
      (r) => r.width === currentScreenRes.width && r.height === currentScreenRes.height,
    );
    if (duplicate) return PREVIEW_RESOLUTIONS;
    return [currentScreenRes, ...PREVIEW_RESOLUTIONS];
  }, [currentScreenRes]);

  const comparePresets = useMemo(
    () =>
      MULTI_ASPECT_COMPARE_IDS.map((id) => PREVIEW_RESOLUTIONS.find((r) => r.id === id)).filter(
        (r): r is PreviewResolution => Boolean(r),
      ),
    [],
  );

  useEffect(() => {
    setCustomWidth(String(targetResolution.width));
    setCustomHeight(String(targetResolution.height));
  }, [targetResolution.width, targetResolution.height]);

  useEffect(() => {
    if (!fullscreenOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreenOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreenOpen]);

  const suitability = useMemo(
    () => (previewReady && imageDims ? analyzeWallpaperSuitability(imageDims, targetResolution, fit, fileSizeBytes) : null),
    [previewReady, imageDims, targetResolution, fit, fileSizeBytes],
  );

  const applyCustomResolution = (wRaw: string, hRaw: string) => {
    const w = clampResolutionDimension(Number(wRaw), targetResolution.width);
    const h = clampResolutionDimension(Number(hRaw), targetResolution.height);
    setCustomWidth(String(w));
    setCustomHeight(String(h));
    const matchedPreset = resolutionChoices.find((r) => r.width === w && r.height === h);
    if (matchedPreset) {
      onSelectResolution(matchedPreset);
      return;
    }
    onSelectResolution({
      id: `custom-${w}x${h}`,
      label: `${w}×${h}`,
      shortLabel: '自定义',
      width: w,
      height: h,
      ratioLabel: formatAspectRatio(w, h),
      tag: '自定义',
    });
  };

  const swapOrientation = () => {
    applyCustomResolution(String(targetResolution.height), String(targetResolution.width));
  };

  const isCustomActive = !resolutionChoices.some(
    (r) => r.width === targetResolution.width && r.height === targetResolution.height,
  );

  // Constrain monitor max width according to aspect ratio so portrait/ultrawide screens stay balanced
  const monitorMaxWidthPx = useMemo(() => {
    const ratio = targetResolution.width / Math.max(1, targetResolution.height);
    const maxHeight = 390;
    const maxWidth = 720;
    return Math.max(210, Math.min(maxWidth, Math.round(maxHeight * ratio)));
  }, [targetResolution.width, targetResolution.height]);

  return (
    <>
      {/* Resolution Switcher Toolbar */}
      <div className="space-y-2 rounded-xl border border-border-seam bg-surface-recessed p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="预览分辨率切换">
            <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Icon name="monitor" size={13} />
              <span>预览分辨率</span>
            </span>
            {resolutionChoices.map((res) => {
              const active =
                targetResolution.width === res.width && targetResolution.height === res.height;
              const isCurrentMonitor =
                currentScreenRes &&
                currentScreenRes.width === res.width &&
                currentScreenRes.height === res.height;
              const grade =
                previewReady && imageDims ? getFitModeGrade(imageDims, res, fit) : null;
              return (
                <button
                  key={res.id}
                  type="button"
                  aria-pressed={active}
                  title={`${res.label} (${res.ratioLabel}${res.tag ? ` · ${res.tag}` : ''})`}
                  onClick={() => onSelectResolution(res)}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors',
                    active
                      ? 'border-primary/45 bg-card font-medium text-foreground shadow-xs'
                      : 'border-transparent bg-transparent text-muted-foreground hover:border-border-seam hover:bg-card/70 hover:text-foreground',
                  )}
                >
                  {grade && <span className={cn('size-1.5 rounded-full', GRADE_DOT[grade])} />}
                  <span>{res.shortLabel}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {res.width}×{res.height}
                  </span>
                  {isCurrentMonitor && (
                    <span className="rounded bg-primary/10 px-1 text-[9px] font-medium text-primary">
                      本机
                    </span>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              aria-expanded={customOpen}
              onClick={() => setCustomOpen((v) => !v)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors',
                customOpen || isCustomActive
                  ? 'border-primary/45 bg-card font-medium text-foreground shadow-xs'
                  : 'border-transparent text-muted-foreground hover:border-border-seam hover:bg-card/70 hover:text-foreground',
              )}
            >
              <span>自定义</span>
              {isCustomActive && (
                <span className="font-mono text-[10px] text-primary">
                  {targetResolution.width}×{targetResolution.height}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {previewReady && (
              <>
                <Button
                  kind="quiet"
                  className={cn(
                    'h-7 px-2 text-[11px]',
                    showCompare && 'bg-card text-foreground shadow-xs',
                  )}
                  onClick={() => setShowCompare((v) => !v)}
                >
                  <Icon name="columns" size={12} />
                  <span>{showCompare ? '收起多屏对比' : '多比例速览'}</span>
                </Button>
                <Button
                  kind="secondary"
                  className="h-7 px-2 text-[11px]"
                  onClick={() => setFullscreenOpen(true)}
                >
                  <Icon name="maximize" size={12} />
                  <span>全屏预览</span>
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Custom Resolution Input Row */}
        {customOpen && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border-seam pt-2 text-xs">
            <span className="text-[11px] text-muted-foreground">自定义目标屏幕（640–7680）：</span>
            <div className="flex items-center gap-1.5">
              <Input
                type="number"
                min={640}
                max={7680}
                aria-label="预览宽度"
                value={customWidth}
                onChange={(e) => setCustomWidth(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyCustomResolution(customWidth, customHeight);
                }}
                className="h-7 w-22 font-mono text-xs"
              />
              <span className="text-muted-foreground">×</span>
              <Input
                type="number"
                min={480}
                max={4320}
                aria-label="预览高度"
                value={customHeight}
                onChange={(e) => setCustomHeight(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyCustomResolution(customWidth, customHeight);
                }}
                className="h-7 w-22 font-mono text-xs"
              />
            </div>
            <Button
              kind="secondary"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => applyCustomResolution(customWidth, customHeight)}
            >
              应用
            </Button>
            <Button
              kind="quiet"
              className="h-7 px-2 text-[11px]"
              title="互换宽高（横屏 / 竖屏切换）"
              onClick={swapOrientation}
            >
              <Icon name="refresh" size={12} />
              <span>横竖互换</span>
            </Button>
          </div>
        )}
      </div>

      {/* Monitor Frame */}
      <div className="mx-auto transition-all duration-200" style={{ maxWidth: `${monitorMaxWidthPx}px` }}>
        <div
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onClick={() => {
            if (!previewUrl) onPickLocalFile();
          }}
          className={cn(
            'relative w-full overflow-hidden rounded-2xl border-[6px] border-zinc-800 bg-zinc-950 shadow-xl transition-all select-none',
            dragging && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
            !previewUrl && 'cursor-pointer hover:border-zinc-700',
          )}
        >
          {previewReady ? (
            <WallpaperPreviewSurface
              surfaceRef={monitorRef}
              previewUrl={previewUrl}
              previewReady={previewReady}
              imageDims={imageDims}
              targetResolution={targetResolution}
              fit={fit}
              watermarkActive={watermarkActive}
              wm={wm}
              wmDragging={wmDragging}
              showWmLogo={showWmLogo}
              showWmText={showWmText}
              logoPreview={logoPreview}
              previewWatermarkText={previewWatermarkText}
              interactiveWatermark
              onImageLoaded={onImageLoaded}
              onWatermarkPointerDown={onWatermarkPointerDown}
              onWatermarkPointerMove={onWatermarkPointerMove}
              onWatermarkPointerUp={onWatermarkPointerUp}
            />
          ) : (
            <div
              ref={monitorRef}
              style={{ aspectRatio: `${targetResolution.width} / ${targetResolution.height}` }}
              className="flex w-full flex-col items-center justify-center gap-2.5 p-6 text-center text-zinc-400"
            >
              <div className="flex size-12 items-center justify-center rounded-2xl border border-zinc-700/80 bg-zinc-900 text-zinc-300">
                <Icon name="monitor" size={24} />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-zinc-200">
                  拖拽壁纸图片到此处，或点击上传
                </p>
                <p className="text-xs text-zinc-400">
                  支持 PNG / JPG / WebP / BMP，建议分辨率 {targetResolution.width}×{targetResolution.height} 或更高
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Minimal Monitor Stand + Resolution Caption */}
        <div className="mx-auto h-3 w-20 rounded-b-md bg-zinc-800/80" />
        <div className="mx-auto h-1.5 w-36 rounded-full bg-zinc-800/60" />
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-[11px] text-muted-foreground">
          <span className="font-mono text-foreground">
            {targetResolution.width} × {targetResolution.height}
          </span>
          <span>·</span>
          <span>{targetResolution.ratioLabel}</span>
          {targetResolution.tag && (
            <>
              <span>·</span>
              <span>{targetResolution.tag}</span>
            </>
          )}
        </div>
      </div>

      {/* Suitability Diagnostic Card */}
      {suitability && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            'rounded-xl border p-3.5 transition-colors',
            suitability.grade === 'good' && 'border-emerald-500/25 bg-emerald-500/[0.04]',
            suitability.grade === 'fair' && 'border-amber-500/30 bg-amber-500/[0.05]',
            suitability.grade === 'poor' && 'border-rose-500/30 bg-rose-500/[0.05]',
          )}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge pill tone={GRADE_BADGE_TONE[suitability.grade]}>
                  {suitability.verdictLabel}
                </Badge>
                <span className="text-xs font-medium text-foreground">{suitability.headline}</span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn('size-1.5 rounded-full', GRADE_DOT[suitability.clarityTone])} />
                  <span className="text-muted-foreground">清晰度：</span>
                  <span className={cn('font-medium', GRADE_TEXT[suitability.clarityTone])}>
                    {suitability.clarityLabel}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn('size-1.5 rounded-full', GRADE_DOT[suitability.framingTone])} />
                  <span className="text-muted-foreground">画面适配：</span>
                  <span className={cn('font-medium', GRADE_TEXT[suitability.framingTone])}>
                    {suitability.framingLabel}
                  </span>
                </span>
              </div>

              {suitability.fileSizeWarning && (
                <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                  <Icon name="alert" size={12} className="shrink-0" />
                  <span>{suitability.fileSizeWarning}</span>
                </p>
              )}
            </div>

            {suitability.recommendedFit && (
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Button
                  kind="secondary"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => onSelectFit(suitability.recommendedFit!)}
                >
                  切换为「
                  {FIT_MODES.find((m) => m.value === suitability.recommendedFit)?.label.replace(
                    '（推荐）',
                    '',
                  )}
                  」
                </Button>
                <span className="text-[10px] text-muted-foreground">
                  {suitability.recommendedReason}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Multi-Aspect Quick Compare Strip */}
      {previewReady && showCompare && (
        <div className="space-y-2 rounded-xl border border-border-seam bg-surface-recessed p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">常见显示器比例速览</span>
            <span className="text-[11px] text-muted-foreground">
              点击任意缩略图可切换主预览分辨率
            </span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {comparePresets.map((res) => {
              const active =
                targetResolution.width === res.width && targetResolution.height === res.height;
              const info = imageDims ? analyzeWallpaperSuitability(imageDims, res, fit) : null;
              return (
                <button
                  key={res.id}
                  type="button"
                  onClick={() => onSelectResolution(res)}
                  className={cn(
                    'flex cursor-pointer flex-col gap-2 rounded-xl border p-2 text-left transition-colors',
                    active
                      ? 'border-primary bg-card shadow-xs'
                      : 'border-border-seam bg-card/60 hover:border-foreground/25 hover:bg-card',
                  )}
                >
                  <div className="flex h-24 w-full items-center justify-center rounded-lg bg-zinc-900/90 p-1.5">
                    <div
                      className="h-full max-w-full overflow-hidden rounded border border-zinc-700"
                      style={{ aspectRatio: `${res.width} / ${res.height}` }}
                    >
                      <WallpaperPreviewSurface
                        previewUrl={previewUrl}
                        previewReady={previewReady}
                        imageDims={imageDims}
                        targetResolution={res}
                        fit={fit}
                        watermarkActive={watermarkActive}
                        wm={wm}
                        showWmLogo={showWmLogo}
                        showWmText={showWmText}
                        logoPreview={logoPreview}
                        previewWatermarkText={previewWatermarkText}
                      />
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-medium text-foreground">
                        {res.ratioLabel} · {res.label}
                      </span>
                      {info && (
                        <span
                          className={cn('size-2 shrink-0 rounded-full', GRADE_DOT[info.grade])}
                          title={info.verdictLabel}
                        />
                      )}
                    </div>
                    {info && (
                      <p className="truncate text-[10px] text-muted-foreground">
                        {info.framingLabel}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Display Mode Cards */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">画面适配模式</span>
          <span className="text-[11px] text-muted-foreground">
            已按 {targetResolution.width}×{targetResolution.height}（{targetResolution.ratioLabel}）实时计算
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-5">
          {FIT_MODES.map((m) => {
            const active = fit === m.value;
            const grade =
              previewReady && imageDims ? getFitModeGrade(imageDims, targetResolution, m.value) : null;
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
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="text-xs font-medium text-foreground">{m.label}</span>
                  {grade && (
                    <span
                      className={cn('size-1.5 shrink-0 rounded-full', GRADE_DOT[grade])}
                      title={grade === 'good' ? '推荐' : grade === 'fair' ? '可用' : '不推荐'}
                    />
                  )}
                </div>
                <span className="mt-1 text-[10px] leading-snug text-muted-foreground">
                  {m.desc}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Fullscreen Immersive Preview Lightbox */}
      {fullscreenOpen && previewReady && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="壁纸全屏预览"
          onClick={() => setFullscreenOpen(false)}
          className="fixed inset-0 z-50 flex flex-col bg-zinc-950/92 p-4 backdrop-blur-sm sm:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="mx-auto mb-4 flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-zinc-900/90 px-3 py-2 text-zinc-100"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-zinc-300">分辨率</span>
              {resolutionChoices.map((res) => {
                const active =
                  targetResolution.width === res.width && targetResolution.height === res.height;
                return (
                  <button
                    key={res.id}
                    type="button"
                    onClick={() => onSelectResolution(res)}
                    className={cn(
                      'cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors',
                      active
                        ? 'bg-white text-zinc-950 font-medium'
                        : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                    )}
                  >
                    {res.shortLabel} {res.ratioLabel}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                {FIT_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => onSelectFit(m.value)}
                    className={cn(
                      'cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors',
                      fit === m.value
                        ? 'bg-primary text-white font-medium'
                        : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                    )}
                  >
                    {m.label.replace('（推荐）', '')}
                  </button>
                ))}
              </div>
              {suitability && (
                <Badge pill tone={GRADE_BADGE_TONE[suitability.grade]}>
                  {suitability.verdictLabel}
                </Badge>
              )}
              <button
                type="button"
                onClick={() => setFullscreenOpen(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/15 px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/10"
              >
                <Icon name="close" size={13} />
                <span>退出 (ESC)</span>
              </button>
            </div>
          </div>

          <div
            className="flex min-h-0 flex-1 items-center justify-center"
            onClick={() => setFullscreenOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                aspectRatio: `${targetResolution.width} / ${targetResolution.height}`,
                maxHeight: 'calc(100vh - 132px)',
                maxWidth: 'min(94vw, 1440px)',
                width: `min(94vw, calc((100vh - 132px) * ${targetResolution.width / targetResolution.height}))`,
              }}
              className="overflow-hidden rounded-xl border border-white/15 shadow-2xl"
            >
              <WallpaperPreviewSurface
                previewUrl={previewUrl}
                previewReady={previewReady}
                imageDims={imageDims}
                targetResolution={targetResolution}
                fit={fit}
                watermarkActive={watermarkActive}
                wm={wm}
                showWmLogo={showWmLogo}
                showWmText={showWmText}
                logoPreview={logoPreview}
                previewWatermarkText={previewWatermarkText}
              />
            </div>
          </div>

          {suitability && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="mx-auto mt-3 flex flex-wrap items-center justify-center gap-4 text-xs text-zinc-300"
            >
              <span className="font-mono text-white">
                {targetResolution.width} × {targetResolution.height} ({targetResolution.ratioLabel})
              </span>
              <span>清晰度：{suitability.clarityLabel}</span>
              <span>画面：{suitability.framingLabel}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
