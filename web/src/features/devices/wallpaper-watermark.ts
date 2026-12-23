/**
 * Client-side full-resolution wallpaper watermark compositing utility.
 * Supports text watermarks, logo image watermarks, or both combined,
 * in either free-draggable single position or full-screen diagonal tile mode.
 */

export type WatermarkMode = 'off' | 'text' | 'logo' | 'both';
export type WatermarkLayout = 'single' | 'tile';

export interface WallpaperWatermarkConfig {
  mode: WatermarkMode;
  layout: WatermarkLayout;
  /** Normalized center X position (0..100%) in single mode */
  xPct: number;
  /** Normalized center Y position (0..100%) in single mode */
  yPct: number;
  /** Text watermark content (supports multi-line) */
  text: string;
  /** Relative font size in percentage of image height (1.5..10) */
  fontSizePct: number;
  /** CSS hex color for text */
  color: string;
  /** Opacity 0.05..1 */
  opacity: number;
  /** Rotation degrees (-60..60) */
  angle: number;
  /** Logo preview URL (object URL, data URL, or same-origin branding URL) */
  logoUrl: string;
  /** Archived Logo path in Server Files (壁纸/logos/...) for server-side per-device rendering */
  logoServerFilePath?: string;
  /** Logo width as percentage of wallpaper width (4..35) */
  logoScalePct: number;
  /** Spacing factor for tile mode (1.0..2.5) */
  tileGap: number;
}

export const WATERMARK_VARIABLES: Array<{ token: string; label: string }> = [
  { token: '{deviceName}', label: '电脑名称' },
  { token: '{hostname}', label: '主机名' },
  { token: '{ip}', label: 'IP 地址' },
  { token: '{department}', label: '部门' },
  { token: '{location}', label: '位置' },
  { token: '{os}', label: '操作系统' },
  { token: '{date}', label: '日期' },
];

export function hasDynamicWatermarkVars(text: string): boolean {
  return WATERMARK_VARIABLES.some((v) => text.includes(v.token));
}

export function resolveWatermarkPreviewText(
  tpl: string,
  sample?: { name?: string; hostname?: string; ip?: string; osName?: string; location?: string },
): string {
  const devName = sample?.name?.trim() || sample?.hostname?.trim() || '脉点电脑';
  const host = sample?.hostname?.trim() || devName;
  const today = new Date().toISOString().slice(0, 10);
  return tpl
    .replaceAll('{deviceName}', devName)
    .replaceAll('{hostname}', host)
    .replaceAll('{ip}', sample?.ip?.trim() || '192.168.1.100')
    .replaceAll('{mac}', '00:11:22:33:44:55')
    .replaceAll('{department}', '研发部')
    .replaceAll('{location}', sample?.location?.trim() || '默认机房')
    .replaceAll('{os}', sample?.osName?.trim() || 'Kylin V10')
    .replaceAll('{date}', today);
}

export const DEFAULT_WATERMARK_CONFIG: WallpaperWatermarkConfig = {
  mode: 'off',
  layout: 'single',
  xPct: 84,
  yPct: 86,
  text: '{deviceName} · 内部专用',
  fontSizePct: 3.2,
  color: '#ffffff',
  opacity: 0.72,
  angle: 0,
  logoUrl: '',
  logoServerFilePath: '',
  logoScalePct: 12,
  tileGap: 1.5,
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('加载图片失败'));
    img.src = src;
  });
}

function drawWatermarkUnit(
  ctx: CanvasRenderingContext2D,
  cfg: WallpaperWatermarkConfig,
  canvasW: number,
  canvasH: number,
  logoImg: HTMLImageElement | null,
) {
  const showLogo = (cfg.mode === 'logo' || cfg.mode === 'both') && Boolean(logoImg);
  const showText = (cfg.mode === 'text' || cfg.mode === 'both') && cfg.text.trim().length > 0;
  if (!showLogo && !showText) return;

  const fontSize = Math.max(12, Math.round((canvasH * cfg.fontSizePct) / 100));
  const lines = showText ? cfg.text.split(/\r?\n/).filter((l) => l.length > 0) : [];
  const lineHeight = fontSize * 1.28;

  let logoW = 0;
  let logoH = 0;
  if (showLogo && logoImg && logoImg.naturalWidth > 0 && logoImg.naturalHeight > 0) {
    logoW = Math.max(24, Math.round((canvasW * cfg.logoScalePct) / 100));
    logoH = Math.round((logoW * logoImg.naturalHeight) / logoImg.naturalWidth);
  }

  const gap = showLogo && showText ? Math.round(fontSize * 0.45) : 0;
  const textBlockH = lines.length * lineHeight;
  const totalH = logoH + gap + textBlockH;
  let curY = -totalH / 2;

  if (showLogo && logoImg) {
    ctx.drawImage(logoImg, -logoW / 2, curY, logoW, logoH);
    curY += logoH + gap;
  }

  if (showText && lines.length > 0) {
    ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif`;
    ctx.fillStyle = cfg.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.22));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.06));
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], 0, curY + lineHeight * (i + 0.5));
    }
  }
}

/**
 * Composites the watermark onto the full-resolution wallpaper and returns a File
 * ready to upload to the Server Files library ("壁纸/") and push to devices.
 */
export async function renderWatermarkedWallpaper(
  sourceUrl: string,
  baseFilename: string,
  cfg: WallpaperWatermarkConfig,
): Promise<File> {
  const baseImg = await loadImage(sourceUrl);
  const w = baseImg.naturalWidth || 1920;
  const h = baseImg.naturalHeight || 1080;

  let logoImg: HTMLImageElement | null = null;
  if ((cfg.mode === 'logo' || cfg.mode === 'both') && cfg.logoUrl) {
    try {
      logoImg = await loadImage(cfg.logoUrl);
    } catch {
      logoImg = null;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 渲染');

  ctx.drawImage(baseImg, 0, 0, w, h);

  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0.05, cfg.opacity));

  const rad = (cfg.angle * Math.PI) / 180;
  if (cfg.layout === 'tile') {
    const stepX = Math.max(220, Math.round(w / (3.2 / Math.max(0.8, cfg.tileGap))));
    const stepY = Math.max(140, Math.round(h / (3.2 / Math.max(0.8, cfg.tileGap))));
    for (let y = stepY * 0.4; y < h + stepY; y += stepY) {
      const rowOffset = Math.round(y / stepY) % 2 === 1 ? stepX * 0.5 : 0;
      for (let x = -stepX * 0.5 + rowOffset; x < w + stepX; x += stepX) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rad);
        drawWatermarkUnit(ctx, cfg, w, h, logoImg);
        ctx.restore();
      }
    }
  } else {
    const cx = (w * Math.min(100, Math.max(0, cfg.xPct))) / 100;
    const cy = (h * Math.min(100, Math.max(0, cfg.yPct))) / 100;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    drawWatermarkUnit(ctx, cfg, w, h, logoImg);
    ctx.restore();
  }
  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('导出带水印壁纸失败'))),
      'image/png',
    );
  });

  const stem = baseFilename.replace(/\.[^.]+$/, '') || 'wallpaper';
  const cleanStem = stem.replace(/-wm-\d+$/, '');
  const outName = `${cleanStem}-wm-${Date.now().toString().slice(-6)}.png`;
  return new File([blob], outName, { type: 'image/png' });
}
