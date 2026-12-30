/* Shared types, constants, resolution presets, suitability analysis, and image/watermark helpers for WallpaperSettingsPage. */
import {
  DEFAULT_WATERMARK_CONFIG,
  type WallpaperWatermarkConfig,
} from '../wallpaper-watermark';

export type FitMode = 'fill' | 'fit' | 'stretch' | 'center' | 'tile';

export interface WallpaperPushResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  message: string;
}

export interface WallpaperReceipt {
  jobId: string;
  status: 'running' | 'completed';
  total: number;
  succeeded: number;
  failed: number;
  results: WallpaperPushResult[];
}

export type WallpaperCheck = { deviceIds?: number[]; autoRestore: boolean; count: number };
export type WallpaperPush =
  | { deviceIds: number[]; count: number }
  | { retryJobId: string; count: number; deviceIds: number[] };

export interface WallpaperPolicy {
  id: number;
  serverFilePath: string;
  fit: FitMode;
  watermarkJson?: string;
  autoOnEnroll: boolean;
  autoOnOnline: boolean;
  enforceEnabled: boolean;
  enforceIntervalMin: number;
  lastEnforceAt?: string;
  lastEnforceSummary?: string;
  version: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface WallpaperDeviceStatus {
  deviceId: number;
  policyVersion: number;
  status: string;
  message: string;
  currentPath: string;
  driftStatus: 'matched' | 'drifted' | 'unknown' | 'pending' | string;
  checkedAt?: string;
}

export interface WallpaperPreset {
  id: number;
  name: string;
  description: string;
  serverFilePath: string;
  fit: FitMode;
  watermarkJson?: string;
  autoOnEnroll: boolean;
  autoOnOnline: boolean;
  updatedBy?: string;
  updatedAt?: string;
}

export interface PreviewResolution {
  id: string;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  ratioLabel: string;
  tag?: string;
}

export const PREVIEW_RESOLUTIONS: PreviewResolution[] = [
  { id: '1920x1080', label: '1920×1080', shortLabel: '1080P', width: 1920, height: 1080, ratioLabel: '16:9', tag: '主流办公' },
  { id: '2560x1440', label: '2560×1440', shortLabel: '2K', width: 2560, height: 1440, ratioLabel: '16:9', tag: '高分屏' },
  { id: '3840x2160', label: '3840×2160', shortLabel: '4K', width: 3840, height: 2160, ratioLabel: '16:9', tag: '超清屏' },
  { id: '1920x1200', label: '1920×1200', shortLabel: '16:10', width: 1920, height: 1200, ratioLabel: '16:10', tag: '笔记本' },
  { id: '1280x1024', label: '1280×1024', shortLabel: '5:4', width: 1280, height: 1024, ratioLabel: '5:4', tag: '传统普屏' },
  { id: '2560x1080', label: '2560×1080', shortLabel: '21:9', width: 2560, height: 1080, ratioLabel: '21:9', tag: '带鱼屏' },
  { id: '1080x1920', label: '1080×1920', shortLabel: '竖屏', width: 1080, height: 1920, ratioLabel: '9:16', tag: '副屏/展示' },
];

export const MULTI_ASPECT_COMPARE_IDS = ['1920x1080', '1920x1200', '1280x1024', '2560x1080'] as const;

export const DEFAULT_PREVIEW_RESOLUTION = PREVIEW_RESOLUTIONS[0];

export const FIT_MODES: Array<{ value: FitMode; label: string; desc: string }> = [
  { value: 'fill', label: '填充（推荐）', desc: '等比缩放铺满全屏，无黑边' },
  { value: 'fit', label: '适应屏幕', desc: '完整显示画面，边缘留黑' },
  { value: 'stretch', label: '拉伸铺满', desc: '强制拉伸至屏幕宽高' },
  { value: 'center', label: '居中显示', desc: '按原图尺寸居中展示' },
  { value: 'tile', label: '平铺', desc: '重复平铺铺满桌面' },
];

export const WATERMARK_ANCHORS: Array<{ label: string; xPct: number; yPct: number }> = [
  { label: '左上', xPct: 14, yPct: 14 },
  { label: '右上', xPct: 86, yPct: 14 },
  { label: '居中', xPct: 50, yPct: 50 },
  { label: '左下', xPct: 14, yPct: 84 },
  { label: '右下', xPct: 86, yPct: 84 },
];

export const WATERMARK_COLORS = ['#ffffff', '#0f172a', '#38bdf8', '#facc15', '#f43f5e'];

const KNOWN_RATIOS: Array<{ ratio: number; label: string }> = [
  { ratio: 16 / 9, label: '16:9' },
  { ratio: 16 / 10, label: '16:10' },
  { ratio: 21 / 9, label: '21:9' },
  { ratio: 32 / 9, label: '32:9' },
  { ratio: 4 / 3, label: '4:3' },
  { ratio: 5 / 4, label: '5:4' },
  { ratio: 3 / 2, label: '3:2' },
  { ratio: 1, label: '1:1' },
  { ratio: 9 / 16, label: '9:16' },
  { ratio: 10 / 16, label: '10:16' },
  { ratio: 3 / 4, label: '3:4' },
  { ratio: 2 / 3, label: '2:3' },
];

export function formatAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '—';
  const r = width / height;
  for (const known of KNOWN_RATIOS) {
    if (Math.abs(r - known.ratio) / known.ratio <= 0.025) {
      return known.label;
    }
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const w = Math.round(width);
  const h = Math.round(height);
  const d = gcd(w, h);
  const rw = w / d;
  const rh = h / d;
  if (rw <= 32 && rh <= 32) return `${rw}:${rh}`;
  return r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`;
}

export function getOrientationLabel(width: number, height: number): '横图' | '竖图' | '方图' {
  if (width <= 0 || height <= 0) return '横图';
  if (Math.abs(width - height) / Math.max(width, height) <= 0.05) return '方图';
  return width > height ? '横图' : '竖图';
}

export function detectCurrentScreenResolution(): PreviewResolution | null {
  if (typeof window === 'undefined' || !window.screen) return null;
  const rawW = Number(window.screen.width) || 0;
  const rawH = Number(window.screen.height) || 0;
  if (rawW < 640 || rawH < 480) return null;
  const dpr = Number(window.devicePixelRatio) || 1;
  const physW = Math.round(rawW * (dpr > 1 && dpr <= 4 ? dpr : 1));
  const physH = Math.round(rawH * (dpr > 1 && dpr <= 4 ? dpr : 1));
  const width = physW >= 640 && physW <= 7680 ? physW : Math.round(rawW);
  const height = physH >= 480 && physH <= 4320 ? physH : Math.round(rawH);
  return {
    id: 'current-screen',
    label: `${width}×${height}`,
    shortLabel: '当前屏',
    width,
    height,
    ratioLabel: formatAspectRatio(width, height),
    tag: '本机屏幕',
  };
}

export function clampResolutionDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(640, Math.min(7680, Math.round(value)));
}

export type SuitabilityGrade = 'good' | 'fair' | 'poor';

export interface WallpaperSuitability {
  grade: SuitabilityGrade;
  verdictLabel: string;
  headline: string;
  clarityLabel: string;
  clarityTone: SuitabilityGrade;
  scaleFactor: number;
  framingLabel: string;
  framingTone: SuitabilityGrade;
  cropWidthPct: number;
  cropHeightPct: number;
  cropTotalPct: number;
  letterboxPct: number;
  distortionPct: number;
  recommendedFit: FitMode | null;
  recommendedReason: string;
  fileSizeWarning: string;
}

function scoreClarity(scale: number): { tone: SuitabilityGrade; label: string } {
  if (scale <= 1.02) {
    return {
      tone: 'good',
      label: scale < 0.98 ? `清晰充足（原图大于屏幕 ${(1 / scale).toFixed(2)}×）` : '原生点对点清晰（1.0×）',
    };
  }
  if (scale <= 1.35) {
    return {
      tone: 'fair',
      label: `需轻微放大 ${scale.toFixed(2)}×（可接受）`,
    };
  }
  return {
    tone: 'poor',
    label: `需放大 ${scale.toFixed(2)}×（易发虚模糊）`,
  };
}

function worstGrade(a: SuitabilityGrade, b: SuitabilityGrade): SuitabilityGrade {
  const rank: Record<SuitabilityGrade, number> = { good: 0, fair: 1, poor: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export function analyzeWallpaperSuitability(
  image: { w: number; h: number },
  target: { width: number; height: number },
  fit: FitMode,
  fileSizeBytes?: number,
): WallpaperSuitability {
  const iw = Math.max(1, image.w);
  const ih = Math.max(1, image.h);
  const tw = Math.max(1, target.width);
  const th = Math.max(1, target.height);

  const scaleX = tw / iw;
  const scaleY = th / ih;

  let scaleFactor = 1;
  let clarity = scoreClarity(1);
  let framingTone: SuitabilityGrade = 'good';
  let framingLabel = '比例完全匹配';
  let cropWidthPct = 0;
  let cropHeightPct = 0;
  let cropTotalPct = 0;
  let letterboxPct = 0;
  let distortionPct = 0;

  if (fit === 'fill') {
    scaleFactor = Math.max(scaleX, scaleY);
    clarity = scoreClarity(scaleFactor);
    const renderedW = iw * scaleFactor;
    const renderedH = ih * scaleFactor;
    cropWidthPct = Math.max(0, (1 - tw / renderedW) * 100);
    cropHeightPct = Math.max(0, (1 - th / renderedH) * 100);
    cropTotalPct = Math.max(0, (1 - (tw * th) / (renderedW * renderedH)) * 100);

    if (cropTotalPct <= 3) {
      framingTone = 'good';
      framingLabel = '比例贴合，几乎无裁切';
    } else if (cropTotalPct <= 18) {
      framingTone = 'good';
      framingLabel = cropWidthPct > cropHeightPct
        ? `左右微裁 ${Math.round(cropWidthPct)}%`
        : `上下微裁 ${Math.round(cropHeightPct)}%`;
    } else if (cropTotalPct <= 40) {
      framingTone = 'fair';
      framingLabel = cropWidthPct > cropHeightPct
        ? `左右裁切 ${Math.round(cropWidthPct)}%`
        : `上下裁切 ${Math.round(cropHeightPct)}%`;
    } else {
      framingTone = 'poor';
      framingLabel = cropWidthPct > cropHeightPct
        ? `左右大幅裁切 ${Math.round(cropWidthPct)}%`
        : `上下大幅裁切 ${Math.round(cropHeightPct)}%`;
    }
  } else if (fit === 'fit') {
    scaleFactor = Math.min(scaleX, scaleY);
    clarity = scoreClarity(scaleFactor);
    const renderedW = iw * scaleFactor;
    const renderedH = ih * scaleFactor;
    letterboxPct = Math.max(0, (1 - (renderedW * renderedH) / (tw * th)) * 100);
    const sideBars = renderedW < tw - 1;

    if (letterboxPct <= 2) {
      framingTone = 'good';
      framingLabel = '完整铺满，无黑边';
    } else if (letterboxPct <= 22) {
      framingTone = 'fair';
      framingLabel = `${sideBars ? '左右' : '上下'}留黑 ${Math.round(letterboxPct)}%`;
    } else {
      framingTone = 'poor';
      framingLabel = `${sideBars ? '左右' : '上下'}大面积留黑 ${Math.round(letterboxPct)}%`;
    }
  } else if (fit === 'stretch') {
    scaleFactor = Math.max(scaleX, scaleY);
    clarity = scoreClarity(scaleFactor);
    const ratioDiff = Math.max(scaleX / scaleY, scaleY / scaleX) - 1;
    distortionPct = ratioDiff * 100;

    if (distortionPct <= 3) {
      framingTone = 'good';
      framingLabel = '比例一致，无明显变形';
    } else if (distortionPct <= 12) {
      framingTone = 'fair';
      framingLabel = `${scaleX > scaleY ? '横向' : '纵向'}拉伸变形 ${Math.round(distortionPct)}%`;
    } else {
      framingTone = 'poor';
      framingLabel = `${scaleX > scaleY ? '横向' : '纵向'}严重变形 ${Math.round(distortionPct)}%`;
    }
  } else if (fit === 'center') {
    scaleFactor = 1;
    clarity = { tone: 'good', label: '按原图 1:1 像素显示（不缩放）' };
    const covX = iw / tw;
    const covY = ih / th;
    if (Math.abs(covX - 1) <= 0.03 && Math.abs(covY - 1) <= 0.03) {
      framingTone = 'good';
      framingLabel = '分辨率与屏幕完全一致';
    } else if (covX < 0.72 || covY < 0.72) {
      framingTone = 'poor';
      framingLabel = `画面仅占屏幕 ${Math.round(Math.min(covX, 1) * Math.min(covY, 1) * 100)}%，四周留黑偏多`;
    } else if (covX > 1.35 || covY > 1.35) {
      framingTone = 'poor';
      framingLabel = `原图超出屏幕 ${Math.round((Math.max(covX, covY) - 1) * 100)}%，边缘将被截断`;
    } else {
      framingTone = 'fair';
      framingLabel = covX < 1 || covY < 1 ? '边缘略留黑边' : '边缘轻微超出屏幕';
    }
  } else {
    // tile
    scaleFactor = 1;
    clarity = { tone: 'good', label: '按原图 1:1 像素重复平铺' };
    const cols = tw / iw;
    const rows = th / ih;
    if (cols >= 1.8 && rows >= 1.8) {
      framingTone = 'good';
      framingLabel = `单屏平铺约 ${cols.toFixed(1)} × ${rows.toFixed(1)} 块（适合纹理底图）`;
    } else if (Math.abs(cols - 1) <= 0.05 && Math.abs(rows - 1) <= 0.05) {
      framingTone = 'good';
      framingLabel = '单块刚好铺满整屏';
    } else if (iw > tw || ih > th) {
      framingTone = 'fair';
      framingLabel = '原图大于屏幕，仅显示左上局部';
    } else {
      framingTone = 'fair';
      framingLabel = `单屏重复 ${cols.toFixed(1)} × ${rows.toFixed(1)} 块，接缝可能明显`;
    }
  }

  const grade = worstGrade(clarity.tone, framingTone);
  const verdictLabel = grade === 'good' ? '推荐设置' : grade === 'fair' ? '可用 · 建议确认' : '不推荐';

  let headline = '当前壁纸与目标分辨率匹配良好，可直接下发。';
  if (grade === 'fair') {
    headline = clarity.tone === 'fair' && framingTone === 'good'
      ? '比例合适，但原图分辨率略低于目标屏幕，近看可能略有缩放感。'
      : '整体可用，建议留意下方裁切/留黑区域是否遮挡主体内容。';
  } else if (grade === 'poor') {
    if (clarity.tone === 'poor' && framingTone === 'poor') {
      headline = '清晰度不足且比例差异大，建议更换更高清、同方向壁纸。';
    } else if (clarity.tone === 'poor') {
      headline = '原图像素远低于目标屏幕分辨率，设为壁纸后会明显模糊。';
    } else {
      headline = '当前适配模式会导致严重裁切、留黑或拉伸变形，建议调整模式或换图。';
    }
  }

  // Determine if another fit mode scores better on this target resolution
  let recommendedFit: FitMode | null = null;
  let recommendedReason = '';
  if (grade !== 'good') {
    const candidates: FitMode[] = ['fill', 'fit', 'center'];
    const rank: Record<SuitabilityGrade, number> = { good: 0, fair: 1, poor: 2 };
    let bestMode: FitMode | null = null;
    let bestRank = rank[grade];
    for (const candidate of candidates) {
      if (candidate === fit) continue;
      const g = getFitModeGrade(image, target, candidate);
      if (rank[g] < bestRank) {
        bestRank = rank[g];
        bestMode = candidate;
      }
    }
    if (bestMode) {
      recommendedFit = bestMode;
      const modeName = FIT_MODES.find((m) => m.value === bestMode)?.label.replace('（推荐）', '') ?? bestMode;
      recommendedReason = bestMode === 'fill'
        ? `改为「${modeName}」可消除黑边与变形`
        : bestMode === 'fit'
          ? `改为「${modeName}」可完整保留画面不被大幅裁切`
          : `改为「${modeName}」可按原图 1:1 清晰展示`;
    }
  }

  const fileSizeWarning = fileSizeBytes && fileSizeBytes > 10 * 1024 * 1024
    ? `图片体积较大（${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MB），批量下发耗时较长，建议压缩至 10 MB 以内`
    : '';

  return {
    grade,
    verdictLabel,
    headline,
    clarityLabel: clarity.label,
    clarityTone: clarity.tone,
    scaleFactor,
    framingLabel,
    framingTone,
    cropWidthPct,
    cropHeightPct,
    cropTotalPct,
    letterboxPct,
    distortionPct,
    recommendedFit,
    recommendedReason,
    fileSizeWarning,
  };
}

export function getFitModeGrade(
  image: { w: number; h: number },
  target: { width: number; height: number },
  fit: FitMode,
): SuitabilityGrade {
  const iw = Math.max(1, image.w);
  const ih = Math.max(1, image.h);
  const tw = Math.max(1, target.width);
  const th = Math.max(1, target.height);
  const scaleX = tw / iw;
  const scaleY = th / ih;

  if (fit === 'fill') {
    const s = Math.max(scaleX, scaleY);
    const crop = Math.max(0, (1 - (tw * th) / (iw * s * ih * s)) * 100);
    const cTone = scoreClarity(s).tone;
    const fTone: SuitabilityGrade = crop <= 18 ? 'good' : crop <= 40 ? 'fair' : 'poor';
    return worstGrade(cTone, fTone);
  }
  if (fit === 'fit') {
    const s = Math.min(scaleX, scaleY);
    const lb = Math.max(0, (1 - (iw * s * ih * s) / (tw * th)) * 100);
    const cTone = scoreClarity(s).tone;
    const fTone: SuitabilityGrade = lb <= 2 ? 'good' : lb <= 22 ? 'fair' : 'poor';
    return worstGrade(cTone, fTone);
  }
  if (fit === 'stretch') {
    const s = Math.max(scaleX, scaleY);
    const dist = (Math.max(scaleX / scaleY, scaleY / scaleX) - 1) * 100;
    const cTone = scoreClarity(s).tone;
    const fTone: SuitabilityGrade = dist <= 3 ? 'good' : dist <= 12 ? 'fair' : 'poor';
    return worstGrade(cTone, fTone);
  }
  if (fit === 'center') {
    const covX = iw / tw;
    const covY = ih / th;
    if (Math.abs(covX - 1) <= 0.03 && Math.abs(covY - 1) <= 0.03) return 'good';
    if (covX < 0.72 || covY < 0.72 || covX > 1.35 || covY > 1.35) return 'poor';
    return 'fair';
  }
  // tile
  const cols = tw / iw;
  const rows = th / ih;
  if ((cols >= 1.8 && rows >= 1.8) || (Math.abs(cols - 1) <= 0.05 && Math.abs(rows - 1) <= 0.05)) return 'good';
  return 'fair';
}

export function imageFromURL(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取图片，请选择有效的图片文件'));
    image.src = url;
  });
}

export async function rasterLogo(url: string): Promise<File> {
  const img = await imageFromURL(url);
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法转换水印标志');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法转换水印标志');
  return new File([blob], `logo-${Date.now()}.png`, { type: 'image/png' });
}

export function readWatermark(json?: string): WallpaperWatermarkConfig {
  if (!json) return { ...DEFAULT_WATERMARK_CONFIG };
  try {
    const parsed = JSON.parse(json) as Partial<WallpaperWatermarkConfig>;
    return {
      ...DEFAULT_WATERMARK_CONFIG,
      ...parsed,
      logoUrl: parsed.logoUrl && !parsed.logoUrl.startsWith('blob:') ? parsed.logoUrl : '',
    };
  } catch {
    return { ...DEFAULT_WATERMARK_CONFIG };
  }
}
