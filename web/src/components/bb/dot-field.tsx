/* Reusable Google-inspired interactive dot matrix canvas background.
 * Adapts automatically to light/dark theme tokens, DPR scaling, pointer interaction,
 * click ripples, page visibility, and prefers-reduced-motion. */
import { useEffect, useRef } from 'react';
import { cn } from './utils';

export interface InteractiveDotFieldProps {
  className?: string;
  /** Grid spacing in CSS pixels (default 24). */
  gap?: number;
  /** Base dot radius in CSS pixels (default 1.15). */
  baseRadius?: number;
  /** Pointer interaction radius in CSS pixels (default 150). */
  influenceRadius?: number;
  /** Enable gentle ambient wave + mouse interaction (default true). */
  interactive?: boolean;
}

interface Ripple {
  x: number;
  y: number;
  start: number;
}

function readThemeInk(): { r: number; g: number; b: number; isDark: boolean } {
  const root = document.documentElement;
  const isDark =
    root.dataset.theme === 'dark' ||
    root.classList.contains('dark') ||
    (!root.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
  return isDark ? { r: 245, g: 245, b: 248, isDark: true } : { r: 36, g: 36, b: 42, isDark: false };
}

export function InteractiveDotField({
  className,
  gap = 24,
  baseRadius = 1.15,
  influenceRadius = 155,
  interactive = true,
}: InteractiveDotFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let palette = readThemeInk();
    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;
    let running = false;

    const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false, strength: 0 };
    const ripples: Ripple[] = [];

    function resize() {
      if (!canvas || !host) return;
      const rect = host.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      drawFrame(performance.now(), true);
    }

    function drawFrame(now: number, staticOnly = false) {
      if (!ctx || width <= 0 || height <= 0) return;

      // Smooth pointer interpolation
      if (!staticOnly) {
        const targetStrength = pointer.active ? 1 : 0;
        pointer.strength += (targetStrength - pointer.strength) * 0.1;
        if (pointer.active) {
          if (pointer.x < -5000) {
            pointer.x = pointer.tx;
            pointer.y = pointer.ty;
          } else {
            pointer.x += (pointer.tx - pointer.x) * 0.16;
            pointer.y += (pointer.ty - pointer.y) * 0.16;
          }
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Prune completed ripples
      const rippleDuration = 950;
      for (let i = ripples.length - 1; i >= 0; i--) {
        if (now - ripples[i].start > rippleDuration) ripples.splice(i, 1);
      }

      const t = staticOnly ? 0 : now * 0.0012;
      const cols = Math.ceil(width / gap) + 1;
      const rows = Math.ceil(height / gap) + 1;
      const offsetX = ((width - (cols - 1) * gap) * 0.5) % gap;
      const offsetY = ((height - (rows - 1) * gap) * 0.5) % gap;

      const baseAlpha = palette.isDark ? 0.16 : 0.14;
      const waveAlpha = palette.isDark ? 0.08 : 0.06;
      const peakAlpha = palette.isDark ? 0.72 : 0.52;
      const radiusSq = influenceRadius * influenceRadius;
      const rgb = `${palette.r}, ${palette.g}, ${palette.b}`;

      for (let row = 0; row < rows; row++) {
        const gy = offsetY + row * gap;
        for (let col = 0; col < cols; col++) {
          const gx = offsetX + col * gap;

          // Subtle diagonal ambient breathing wave
          const wave = staticOnly
            ? 0
            : Math.sin(gx * 0.015 + gy * 0.012 - t * 1.35) * 0.5 +
              Math.cos(gx * 0.009 - gy * 0.014 + t * 0.9) * 0.5;

          let dx = 0;
          let dy = 0;
          let alpha = baseAlpha + wave * waveAlpha;
          let radius = baseRadius + wave * 0.22;

          // Mouse proximity lift + gentle repulsion displacement
          if (!staticOnly && pointer.strength > 0.005) {
            const vx = gx - pointer.x;
            const vy = gy - pointer.y;
            const distSq = vx * vx + vy * vy;
            if (distSq < radiusSq) {
              const dist = Math.sqrt(distSq);
              const falloff = 1 - dist / influenceRadius;
              const eased = falloff * falloff * (3 - 2 * falloff) * pointer.strength;
              radius += eased * 1.65;
              alpha += eased * (peakAlpha - baseAlpha);
              if (dist > 0.5) {
                const push = eased * 7.5;
                dx += (vx / dist) * push;
                dy += (vy / dist) * push;
              }
            }
          }

          // Click ripple wave
          if (!staticOnly && ripples.length > 0) {
            for (let i = 0; i < ripples.length; i++) {
              const rip = ripples[i];
              const progress = (now - rip.start) / rippleDuration;
              const ringRadius = progress * 260;
              const rx = gx - rip.x;
              const ry = gy - rip.y;
              const dist = Math.sqrt(rx * rx + ry * ry);
              const band = Math.abs(dist - ringRadius);
              if (band < 36) {
                const waveForce = (1 - band / 36) * (1 - progress);
                radius += waveForce * 1.4;
                alpha += waveForce * (palette.isDark ? 0.45 : 0.32);
                if (dist > 0.5) {
                  dx += (rx / dist) * waveForce * 5;
                  dy += (ry / dist) * waveForce * 5;
                }
              }
            }
          }

          const clampedAlpha = Math.max(0.04, Math.min(0.9, alpha));
          ctx.fillStyle = `rgba(${rgb}, ${clampedAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(gx + dx, gy + dy, Math.max(0.6, radius), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function loop(now: number) {
      if (!running) return;
      drawFrame(now, false);
      rafId = window.requestAnimationFrame(loop);
    }

    function start() {
      if (running || !interactive || reducedMotion.matches || document.visibilityState === 'hidden') {
        drawFrame(performance.now(), true);
        return;
      }
      running = true;
      rafId = window.requestAnimationFrame(loop);
    }

    function stop() {
      running = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function onPointerMove(event: PointerEvent) {
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x >= -influenceRadius && x <= rect.width + influenceRadius && y >= -influenceRadius && y <= rect.height + influenceRadius) {
        pointer.tx = x;
        pointer.ty = y;
        pointer.active = true;
      } else {
        pointer.active = false;
      }
    }

    function onPointerLeave() {
      pointer.active = false;
    }

    function onPointerDown(event: PointerEvent) {
      if (!host || !interactive || reducedMotion.matches) return;
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        ripples.push({ x, y, start: performance.now() });
        if (ripples.length > 4) ripples.shift();
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') stop();
      else start();
    }

    function onMotionChange() {
      stop();
      start();
    }

    const themeObserver = new MutationObserver(() => {
      palette = readThemeInk();
      if (!running) drawFrame(performance.now(), true);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    if (interactive) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerdown', onPointerDown, { passive: true });
      document.addEventListener('pointerleave', onPointerLeave);
      document.addEventListener('visibilitychange', onVisibilityChange);
      reducedMotion.addEventListener('change', onMotionChange);
    }

    start();

    return () => {
      stop();
      resizeObserver.disconnect();
      themeObserver.disconnect();
      if (interactive) {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerdown', onPointerDown);
        document.removeEventListener('pointerleave', onPointerLeave);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        reducedMotion.removeEventListener('change', onMotionChange);
      }
    };
  }, [gap, baseRadius, influenceRadius, interactive]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn('pointer-events-none absolute inset-0 h-full w-full', className)}
    />
  );
}
