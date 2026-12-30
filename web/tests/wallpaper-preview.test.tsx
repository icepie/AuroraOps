// @vitest-environment happy-dom
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PREVIEW_RESOLUTION,
  analyzeWallpaperSuitability,
  formatAspectRatio,
  getFitModeGrade,
  getOrientationLabel,
  type FitMode,
  type PreviewResolution,
} from '../src/features/devices/wallpaper/wallpaper-helpers';
import { WallpaperMonitorPreview } from '../src/features/devices/wallpaper/WallpaperMonitorPreview';
import { DEFAULT_WATERMARK_CONFIG } from '../src/features/devices/wallpaper-watermark';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('wallpaper suitability & aspect ratio helpers', () => {
  it('formats common aspect ratios and orientation labels cleanly', () => {
    expect(formatAspectRatio(1920, 1080)).toBe('16:9');
    expect(formatAspectRatio(1920, 1200)).toBe('16:10');
    expect(formatAspectRatio(1280, 1024)).toBe('5:4');
    expect(formatAspectRatio(2560, 1080)).toBe('21:9');
    expect(formatAspectRatio(1080, 1920)).toBe('9:16');
    expect(getOrientationLabel(1920, 1080)).toBe('横图');
    expect(getOrientationLabel(1080, 1920)).toBe('竖图');
    expect(getOrientationLabel(1000, 1000)).toBe('方图');
  });

  it('rates native 1080p wallpaper on 1080p screen as good and warns on 4K upscaling', () => {
    const nativeFit = analyzeWallpaperSuitability({ w: 1920, h: 1080 }, { width: 1920, height: 1080 }, 'fill');
    expect(nativeFit.grade).toBe('good');
    expect(nativeFit.verdictLabel).toBe('推荐设置');
    expect(nativeFit.recommendedFit).toBeNull();

    const upscaled4K = analyzeWallpaperSuitability({ w: 1920, h: 1080 }, { width: 3840, height: 2160 }, 'fill');
    expect(upscaled4K.grade).toBe('poor');
    expect(upscaled4K.clarityTone).toBe('poor');
    expect(upscaled4K.scaleFactor).toBeCloseTo(2, 2);
  });

  it('flags stretch distortion on mismatched aspect ratios and recommends fill', () => {
    const stretched = analyzeWallpaperSuitability({ w: 1920, h: 1080 }, { width: 1280, height: 1024 }, 'stretch');
    expect(stretched.grade).toBe('poor');
    expect(stretched.distortionPct).toBeGreaterThan(30);
    expect(stretched.recommendedFit).toBe('fill');
    expect(getFitModeGrade({ w: 1920, h: 1080 }, { width: 1280, height: 1024 }, 'fill')).toBe('fair');
  });

  it('warns when file size exceeds 10MB', () => {
    const heavy = analyzeWallpaperSuitability(
      { w: 3840, h: 2160 },
      { width: 1920, height: 1080 },
      'fill',
      14 * 1024 * 1024,
    );
    expect(heavy.grade).toBe('good');
    expect(heavy.fileSizeWarning).toContain('14.0 MB');
  });
});

describe('WallpaperMonitorPreview resolution switching', () => {
  function Harness() {
    const monitorRef = useRef<HTMLDivElement>(null);
    const [res, setRes] = useState<PreviewResolution>(DEFAULT_PREVIEW_RESOLUTION);
    const [fit, setFit] = useState<FitMode>('fill');
    const [wm, setWm] = useState({ ...DEFAULT_WATERMARK_CONFIG, mode: 'text' as const, xPct: 50, yPct: 50 });
    return (
      <WallpaperMonitorPreview
        monitorRef={monitorRef}
        previewUrl="data:image/png;base64,iVBORw0KGgo="
        previewReady
        imageDims={{ w: 1920, h: 1080 }}
        targetResolution={res}
        onSelectResolution={setRes}
        fit={fit}
        onSelectFit={setFit}
        dragging={false}
        onDragOver={() => {}}
        onDragLeave={() => {}}
        onDrop={() => {}}
        onPickLocalFile={() => {}}
        onImageLoaded={() => {}}
        watermarkActive
        wm={wm}
        showWmLogo={false}
        showWmText
        logoPreview=""
        previewWatermarkText="脉点终端 · 内部专用"
        onWatermarkChange={(patch) => setWm((prev) => ({ ...prev, ...patch }))}
      />
    );
  }

  it('switches preview resolution presets, updates suitability verdict, and supports custom & fullscreen views', () => {
    act(() => root.render(<Harness />));

    expect(container.textContent).toContain('推荐设置');
    expect(container.textContent).toContain('1920 × 1080');

    // Switch to 4K preset -> 1080p source should trigger blur warning
    const btn4k = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('3840×2160'),
    );
    expect(btn4k).toBeDefined();
    act(() => btn4k!.click());
    expect(container.textContent).toContain('不推荐');
    expect(container.textContent).toContain('3840 × 2160');

    // Expand multi-aspect quick compare strip
    const compareBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('多比例速览'),
    );
    expect(compareBtn).toBeDefined();
    act(() => compareBtn!.click());
    expect(container.textContent).toContain('常见显示器比例速览');

    // Open and close fullscreen preview via ESC
    const fsBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('全屏预览'),
    );
    expect(fsBtn).toBeDefined();
    act(() => fsBtn!.click());
    expect(container.querySelector('[role="dialog"][aria-label="壁纸全屏预览"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="壁纸全屏预览"]')).toBeNull();

    // Watermark editor supports keyboard arrow nudging and clean w-max sizing
    const wmEl = container.querySelector<HTMLDivElement>('[role="button"][aria-label*="可拖拽水印"]');
    expect(wmEl).not.toBeNull();
    expect(wmEl!.className).toContain('w-max');
    act(() => {
      wmEl!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    });
    expect(wmEl!.style.left).toBe('48%');
  });
});
