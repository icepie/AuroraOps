/* Shared types, constants, and image/watermark helpers for WallpaperSettingsPage. */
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
