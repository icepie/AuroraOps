/**
 * Per-device remote desktop session preferences (works identically in Web browser
 * and Electron desktop server edition).
 *
 * Includes opt-in toggles for:
 * - `preventSleep`: inhibit host display/system sleep during active remote assistance
 * - `lockOnDisconnect`: automatically lock host workstation when remote session ends
 * - `audioEnabled`: one-way host audio loopback toggle (defaults to muted)
 */

export interface DesktopSessionOptions {
  preventSleep: boolean;
  lockOnDisconnect: boolean;
  audioEnabled: boolean;
  fps: number;
  quality: number;
}

export const DEFAULT_DESKTOP_SESSION_OPTIONS: DesktopSessionOptions = {
  preventSleep: false,
  lockOnDisconnect: false,
  audioEnabled: false,
  fps: 12,
  quality: 75,
};

const STORAGE_PREFIX = 'auroraops:desktop-opts:v1:';

export function loadDesktopSessionOptions(
  deviceId: string | number,
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): DesktopSessionOptions {
  if (!storage) return { ...DEFAULT_DESKTOP_SESSION_OPTIONS };
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${deviceId}`);
    if (!raw) return { ...DEFAULT_DESKTOP_SESSION_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<DesktopSessionOptions>;
    return {
      preventSleep: Boolean(parsed.preventSleep),
      lockOnDisconnect: Boolean(parsed.lockOnDisconnect),
      audioEnabled: Boolean(parsed.audioEnabled),
      fps: typeof parsed.fps === 'number' && parsed.fps >= 1 && parsed.fps <= 60 ? Math.round(parsed.fps) : DEFAULT_DESKTOP_SESSION_OPTIONS.fps,
      quality: typeof parsed.quality === 'number' && parsed.quality >= 10 && parsed.quality <= 95 ? Math.round(parsed.quality) : DEFAULT_DESKTOP_SESSION_OPTIONS.quality,
    };
  } catch {
    return { ...DEFAULT_DESKTOP_SESSION_OPTIONS };
  }
}

export function saveDesktopSessionOptions(
  deviceId: string | number,
  opts: DesktopSessionOptions,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(`${STORAGE_PREFIX}${deviceId}`, JSON.stringify(opts));
  } catch {
    // Ignore quota/private-mode storage errors.
  }
}

/**
 * Appends optional session guard flags (`preventSleep`, `lockOnDisconnect`) to
 * the desktop WebSocket URL query parameters.
 */
export function appendDesktopSessionGuardParams(
  params: URLSearchParams,
  opts: Pick<DesktopSessionOptions, 'preventSleep' | 'lockOnDisconnect'>,
): URLSearchParams {
  if (opts.preventSleep) {
    params.set('preventSleep', '1');
  } else {
    params.delete('preventSleep');
  }
  if (opts.lockOnDisconnect) {
    params.set('lockOnDisconnect', '1');
  } else {
    params.delete('lockOnDisconnect');
  }
  return params;
}

/**
 * Builds a live `config` patch frame to toggle `preventSleep` or `lockOnDisconnect`
 * mid-session without reconnecting.
 */
export function buildDesktopGuardConfigPatch(
  patch: Partial<Pick<DesktopSessionOptions, 'preventSleep' | 'lockOnDisconnect'>>,
  requestId?: number,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: 'config' };
  if (requestId && requestId > 0) payload.requestId = requestId;
  if (typeof patch.preventSleep === 'boolean') payload.preventSleep = patch.preventSleep;
  if (typeof patch.lockOnDisconnect === 'boolean') payload.lockOnDisconnect = patch.lockOnDisconnect;
  return payload;
}
