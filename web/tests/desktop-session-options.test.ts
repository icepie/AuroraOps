import { describe, expect, it } from 'vitest';
import {
  appendDesktopSessionGuardParams,
  buildDesktopGuardConfigPatch,
  DEFAULT_DESKTOP_SESSION_OPTIONS,
  loadDesktopSessionOptions,
  saveDesktopSessionOptions,
} from '../src/features/devices/desktop-session-options';

describe('desktop-session-options', () => {
  it('defaults preventSleep, lockOnDisconnect and audioEnabled to opt-in false', () => {
    expect(DEFAULT_DESKTOP_SESSION_OPTIONS.preventSleep).toBe(false);
    expect(DEFAULT_DESKTOP_SESSION_OPTIONS.lockOnDisconnect).toBe(false);
    expect(DEFAULT_DESKTOP_SESSION_OPTIONS.audioEnabled).toBe(false);
  });

  it('persists per-device preferences and builds query/config payloads', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };

    saveDesktopSessionOptions(
      42,
      { preventSleep: true, lockOnDisconnect: true, audioEnabled: false, fps: 30, quality: 85 },
      storage,
    );
    const loaded = loadDesktopSessionOptions(42, storage);
    expect(loaded).toEqual({
      preventSleep: true,
      lockOnDisconnect: true,
      audioEnabled: false,
      fps: 30,
      quality: 85,
    });

    const params = appendDesktopSessionGuardParams(new URLSearchParams(), loaded);
    expect(params.get('preventSleep')).toBe('1');
    expect(params.get('lockOnDisconnect')).toBe('1');

    expect(buildDesktopGuardConfigPatch({ preventSleep: false }, 7)).toEqual({
      type: 'config',
      requestId: 7,
      preventSleep: false,
    });
  });
});
