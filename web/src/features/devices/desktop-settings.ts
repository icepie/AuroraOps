import type { ClipboardSyncMode } from './desktop-clipboard';

export const DESKTOP_SETTINGS_STORAGE_KEY = 'auroraops.desktop.settings.v1';

type ResolutionMode = 'auto' | 'manual';
type ViewFitMode = 'fit' | 'actual';

export interface DesktopSettings {
  mode: ResolutionMode;
  fps: number;
  quality: number;
  maxWidth: number;
  maxHeight: number;
  control: boolean;
  showCursor: boolean;
  pointerLock: boolean;
  globalMouse: boolean;
  clipboardMode: ClipboardSyncMode;
  fit: ViewFitMode;
  lowLatency: boolean;
  encoder: string;
  pointerBackend: string;
  keyboardBackend: string;
  gpuAdvancedOpen: boolean;
  gpuEnableVideo: boolean;
  gpuStretch: boolean;
  gpuEnableMouse: boolean;
  gpuEnablePen: boolean;
  gpuEnableTouch: boolean;
  gpuScale: number;
  gpuFrameRate: number;
  gpuMinPressure: number;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  mode: 'auto',
  fps: 30,
  quality: 82,
  maxWidth: 0,
  maxHeight: 0,
  control: true,
  showCursor: true,
  pointerLock: false,
  globalMouse: false,
  clipboardMode: 'off',
  fit: 'fit',
  lowLatency: true,
  encoder: 'auto',
  pointerBackend: 'auto',
  keyboardBackend: 'auto',
  gpuAdvancedOpen: false,
  gpuEnableVideo: true,
  gpuStretch: false,
  gpuEnableMouse: true,
  gpuEnablePen: true,
  gpuEnableTouch: true,
  gpuScale: 0,
  gpuFrameRate: 60,
  gpuMinPressure: 0,
};

export function clampInt(raw: string | number, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function clampFloat(raw: string | number, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function loadDesktopSettings(): DesktopSettings {
  try {
    const raw = window.localStorage.getItem(DESKTOP_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_DESKTOP_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
    const clipMode =
      parsed.clipboardMode === 'remote-to-local' ||
      parsed.clipboardMode === 'local-to-remote' ||
      parsed.clipboardMode === 'bidirectional'
        ? parsed.clipboardMode
        : 'off';
    const pointerLock = parsed.pointerLock === true;
    const globalMouse = !pointerLock && parsed.globalMouse === true;
    return {
      mode: parsed.mode === 'manual' ? 'manual' : 'auto',
      fps: clampInt(parsed.fps ?? 30, 1, 240, 30),
      quality: clampInt(parsed.quality ?? 82, 20, 95, 82),
      maxWidth: clampInt(parsed.maxWidth ?? 0, 0, 15360, 0),
      maxHeight: clampInt(parsed.maxHeight ?? 0, 0, 8640, 0),
      control: parsed.control !== false,
      showCursor: parsed.showCursor !== false,
      pointerLock,
      globalMouse,
      clipboardMode: clipMode,
      fit: parsed.fit === 'actual' ? 'actual' : 'fit',
      lowLatency: parsed.lowLatency !== false,
      encoder: typeof parsed.encoder === 'string' && parsed.encoder ? parsed.encoder : 'auto',
      pointerBackend:
        typeof parsed.pointerBackend === 'string' && parsed.pointerBackend
          ? parsed.pointerBackend
          : 'auto',
      keyboardBackend:
        typeof parsed.keyboardBackend === 'string' && parsed.keyboardBackend
          ? parsed.keyboardBackend
          : 'auto',
      gpuAdvancedOpen: parsed.gpuAdvancedOpen === true,
      gpuEnableVideo: parsed.gpuEnableVideo !== false,
      gpuStretch: parsed.gpuStretch === true,
      gpuEnableMouse: parsed.gpuEnableMouse !== false,
      gpuEnablePen: parsed.gpuEnablePen !== false,
      gpuEnableTouch: parsed.gpuEnableTouch !== false,
      gpuScale: clampFloat(parsed.gpuScale ?? 0, 0, 4, 0),
      gpuFrameRate: clampInt(parsed.gpuFrameRate ?? 60, 0, 240, 60),
      gpuMinPressure: clampFloat(parsed.gpuMinPressure ?? 0, 0, 1, 0),
    };
  } catch {
    return DEFAULT_DESKTOP_SETTINGS;
  }
}

export function saveDesktopSettings(next: DesktopSettings) {
  try {
    window.localStorage.setItem(DESKTOP_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}
