import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import Moveable from 'moveable';
import { cn } from '../../../components/ui';
import type { WallpaperWatermarkConfig } from '../wallpaper-watermark';
import './wallpaper-moveable.css';

export interface WallpaperWatermarkEditorProps {
  containerRef: RefObject<HTMLDivElement | null>;
  boxSize: { w: number; h: number };
  wm: WallpaperWatermarkConfig;
  showWmLogo: boolean;
  showWmText: boolean;
  logoPreview: string;
  previewWatermarkText: string;
  singleFontPx: number;
  singleLogoPx: number;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  onChangeWatermark: (patch: Partial<WallpaperWatermarkConfig>) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function normalizeAngle(deg: number): number {
  let a = (((deg + 180) % 360) + 360) % 360 - 180;
  if (a < -45) a = -45;
  if (a > 45) a = 45;
  return Math.round(a);
}

/**
 * Mature Moveable-powered single-watermark canvas editor.
 * Provides offset-preserving drag, magnetic center/margin snap guidelines,
 * proportional corner scaling, top/bottom rotation handle with degree snapping,
 * keyboard arrow nudging, and a live interaction HUD badge.
 */
export function WallpaperWatermarkEditor({
  containerRef,
  boxSize,
  wm,
  showWmLogo,
  showWmText,
  logoPreview,
  previewWatermarkText,
  singleFontPx,
  singleLogoPx,
  selected,
  onSelect,
  onChangeWatermark,
}: WallpaperWatermarkEditorProps) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  const moveableRef = useRef<Moveable | null>(null);
  const interactingRef = useRef(false);
  const [hudText, setHudText] = useState<string>('');
  const [elSize, setElSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Latest state refs so Moveable event callbacks never capture stale closures
  const wmRef = useRef(wm);
  wmRef.current = wm;
  const boxSizeRef = useRef(boxSize);
  boxSizeRef.current = boxSize;
  const onChangeRef = useRef(onChangeWatermark);
  onChangeRef.current = onChangeWatermark;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // Track intrinsic un-rotated size of the watermark box so center (xPct, yPct) maps cleanly to (left, top)
  useLayoutEffect(() => {
    const el = targetRef.current;
    if (!el || interactingRef.current) return;
    const measure = () => {
      if (interactingRef.current) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > 0 && h > 0) {
        setElSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewWatermarkText, showWmLogo, showWmText, singleFontPx, singleLogoPx]);

  // Compute pixel left/top so watermark center stays at (xPct%, yPct%) and stays inside bounds
  const hasMeasurements = boxSize.w > 0 && boxSize.h > 0 && elSize.w > 0 && elSize.h > 0;
  const computedLeft = hasMeasurements
    ? clamp((wm.xPct / 100) * boxSize.w - elSize.w / 2, 0, Math.max(0, boxSize.w - elSize.w))
    : 0;
  const computedTop = hasMeasurements
    ? clamp((wm.yPct / 100) * boxSize.h - elSize.h / 2, 0, Math.max(0, boxSize.h - elSize.h))
    : 0;

  // Mount Moveable once per container lifecycle (selection visibility is controlled via CSS class so first-press drag always works)
  useEffect(() => {
    const container = containerRef.current;
    const target = targetRef.current;
    if (!container || !target) return;
    // Skip Moveable DOM mount when container has no layout geometry (e.g. headless happy-dom)
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const mv = new Moveable(container, {
      target,
      draggable: true,
      scalable: true,
      rotatable: true,
      keepRatio: true,
      origin: false,
      edge: false,
      throttleDrag: 0,
      throttleScale: 0,
      throttleRotate: 0,
      renderDirections: ['nw', 'ne', 'sw', 'se'],
      rotationPosition: wmRef.current.yPct < 20 ? 'bottom' : 'top',
      snappable: true,
      snapContainer: container,
      isDisplaySnapDigit: false,
      snapThreshold: 6,
      snapDirections: {
        top: true,
        left: true,
        bottom: true,
        right: true,
        center: true,
        middle: true,
      },
      snapRotationDegrees: [-45, -30, -15, 0, 15, 30, 45],
      snapRotationThreshold: 4,
      bounds: { left: 0, top: 0, right: 0, bottom: 0, position: 'css' },
      verticalGuidelines: ['6%', '50%', '94%'],
      horizontalGuidelines: ['6%', '50%', '94%'],
      zoom: 1,
    });

    let scaleStartFont = wmRef.current.fontSizePct;
    let scaleStartLogo = wmRef.current.logoScalePct;
    let lastScaleRatio = 1;
    let lastAngle = wmRef.current.angle;
    let lastCenterXPct = wmRef.current.xPct;
    let lastCenterYPct = wmRef.current.yPct;

    const commitCenterFromBox = (leftPx: number, topPx: number, el: HTMLElement | SVGElement) => {
      const b = boxSizeRef.current;
      const bw = b.w || container.clientWidth || 1;
      const bh = b.h || container.clientHeight || 1;
      const ew = (el as HTMLElement).offsetWidth || 0;
      const eh = (el as HTMLElement).offsetHeight || 0;
      const xPct = round1(clamp(((leftPx + ew / 2) / bw) * 100, 2, 98));
      const yPct = round1(clamp(((topPx + eh / 2) / bh) * 100, 4, 96));
      lastCenterXPct = xPct;
      lastCenterYPct = yPct;
      return { xPct, yPct };
    };

    mv.on('dragStart', () => {
      interactingRef.current = true;
      onSelectRef.current(true);
      lastCenterXPct = wmRef.current.xPct;
      lastCenterYPct = wmRef.current.yPct;
    });

    mv.on('drag', (e) => {
      const el = e.target as HTMLElement;
      el.style.left = `${e.left}px`;
      el.style.top = `${e.top}px`;
      const { xPct, yPct } = commitCenterFromBox(e.left, e.top, el);
      setHudText(`X ${Math.round(xPct)}% · Y ${Math.round(yPct)}%`);
    });

    mv.on('dragEnd', (e) => {
      interactingRef.current = false;
      setHudText('');
      if (e.isDrag) {
        onChangeRef.current({ xPct: lastCenterXPct, yPct: lastCenterYPct });
      }
      requestAnimationFrame(() => mv.updateRect());
    });

    mv.on('scaleStart', () => {
      interactingRef.current = true;
      onSelectRef.current(true);
      scaleStartFont = wmRef.current.fontSizePct;
      scaleStartLogo = wmRef.current.logoScalePct;
      lastScaleRatio = 1;
      lastCenterXPct = wmRef.current.xPct;
      lastCenterYPct = wmRef.current.yPct;
    });

    mv.on('scale', (e) => {
      const el = e.target as HTMLElement;
      const ratio = (Math.abs(e.scale[0]) + Math.abs(e.scale[1])) / 2;
      lastScaleRatio = clamp(ratio, 0.35, 3.5);
      el.style.left = `${e.drag.left}px`;
      el.style.top = `${e.drag.top}px`;
      el.style.transform = `rotate(${wmRef.current.angle}deg) scale(${lastScaleRatio})`;
      commitCenterFromBox(e.drag.left, e.drag.top, el);
      const nextFont = round1(clamp(scaleStartFont * lastScaleRatio, 1.5, 8));
      const nextLogo = Math.round(clamp(scaleStartLogo * lastScaleRatio, 5, 30));
      setHudText(
        wmRef.current.mode === 'logo'
          ? `Logo ${nextLogo}%`
          : wmRef.current.mode === 'both'
            ? `字号 ${nextFont.toFixed(1)}% · Logo ${nextLogo}%`
            : `字号 ${nextFont.toFixed(1)}%`,
      );
    });

    mv.on('scaleEnd', (e) => {
      interactingRef.current = false;
      setHudText('');
      const el = e.target as HTMLElement;
      el.style.transform = `rotate(${wmRef.current.angle}deg)`;
      if (e.isDrag) {
        const nextFont = round1(clamp(scaleStartFont * lastScaleRatio, 1.5, 8));
        const nextLogo = Math.round(clamp(scaleStartLogo * lastScaleRatio, 5, 30));
        onChangeRef.current({
          fontSizePct: nextFont,
          logoScalePct: nextLogo,
          xPct: lastCenterXPct,
          yPct: lastCenterYPct,
        });
      }
      requestAnimationFrame(() => mv.updateRect());
    });

    mv.on('rotateStart', () => {
      interactingRef.current = true;
      onSelectRef.current(true);
      lastAngle = wmRef.current.angle;
    });

    mv.on('rotate', (e) => {
      const el = e.target as HTMLElement;
      const clampedAngle = normalizeAngle(e.beforeRotate);
      lastAngle = clampedAngle;
      el.style.transform = `rotate(${clampedAngle}deg)`;
      setHudText(`旋转 ${clampedAngle}°`);
    });

    mv.on('rotateEnd', (e) => {
      interactingRef.current = false;
      setHudText('');
      if (e.isDrag) {
        onChangeRef.current({ angle: lastAngle });
      }
      requestAnimationFrame(() => mv.updateRect());
    });

    moveableRef.current = mv;
    return () => {
      mv.destroy();
      moveableRef.current = null;
    };
  }, [containerRef]);

  // Keep Moveable's selection box & rotation handle position synced with React state changes
  useEffect(() => {
    const mv = moveableRef.current;
    if (!mv || interactingRef.current) return;
    mv.setState({
      rotationPosition: wm.yPct < 20 ? 'bottom' : 'top',
    });
    const raf = requestAnimationFrame(() => {
      mv.updateRect();
    });
    return () => cancelAnimationFrame(raf);
  }, [
    selected,
    wm.xPct,
    wm.yPct,
    wm.angle,
    wm.fontSizePct,
    wm.logoScalePct,
    wm.mode,
    previewWatermarkText,
    showWmLogo,
    showWmText,
    boxSize.w,
    boxSize.h,
    elSize.w,
    elSize.h,
  ]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!selected) return;
    const step = e.shiftKey ? 2 : 0.5;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeWatermark({ xPct: round1(clamp(wm.xPct - step, 2, 98)) });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeWatermark({ xPct: round1(clamp(wm.xPct + step, 2, 98)) });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      onChangeWatermark({ yPct: round1(clamp(wm.yPct - step, 4, 96)) });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      onChangeWatermark({ yPct: round1(clamp(wm.yPct + step, 4, 96)) });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onSelect(false);
    }
  };

  return (
    <>
      <div
        ref={targetRef}
        role="button"
        tabIndex={0}
        aria-label="可拖拽水印画布元素（支持拖拽、缩放、旋转和方向键微调）"
        onMouseDown={(e) => {
          e.stopPropagation();
          if (!selected) onSelect(true);
        }}
        onTouchStart={(e) => {
          e.stopPropagation();
          if (!selected) onSelect(true);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(true);
        }}
        onKeyDown={handleKeyDown}
        style={
          hasMeasurements
            ? {
                left: `${computedLeft}px`,
                top: `${computedTop}px`,
                opacity: wm.opacity,
                transform: `rotate(${wm.angle}deg)`,
                touchAction: 'none',
              }
            : {
                left: `${wm.xPct}%`,
                top: `${wm.yPct}%`,
                opacity: wm.opacity,
                transform: `translate(-50%, -50%) rotate(${wm.angle}deg)`,
                touchAction: 'none',
              }
        }
        title="拖拽移动、拖四角缩放、拖顶部圆点旋转，支持方向键微调"
        className={cn(
          'absolute z-10 flex w-max max-w-[88%] cursor-move flex-col items-center gap-1 rounded px-2 py-1 outline-none select-none',
          !selected && 'border border-dashed border-transparent hover:border-sky-400/75 hover:bg-black/15',
        )}
      >
        {showWmLogo && (
          <img
            src={logoPreview}
            alt="水印 Logo"
            draggable={false}
            style={{ width: `${singleLogoPx}px` }}
            className="pointer-events-none h-auto object-contain"
          />
        )}
        {showWmText && (
          <div
            style={{
              color: wm.color,
              fontSize: `${singleFontPx}px`,
              textShadow: '0 1px 4px rgba(0,0,0,0.55)',
            }}
            className="pointer-events-none whitespace-pre-wrap text-center font-semibold leading-tight"
          >
            {previewWatermarkText}
          </div>
        )}
      </div>

      {/* Live Drag / Scale / Rotate HUD Pill */}
      {hudText && (
        <div
          aria-live="off"
          className="pointer-events-none absolute bottom-2.5 left-1/2 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-zinc-950/85 px-2.5 py-0.5 font-mono text-[11px] font-medium text-white shadow-lg backdrop-blur-xs"
        >
          {hudText}
        </div>
      )}
    </>
  );
}
