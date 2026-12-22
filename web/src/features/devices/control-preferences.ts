/* Shared preferences for Device Control (batch execution timeout, power confirmation, remembered screen sources). */

export const CONTROL_PREFS_STORAGE_KEY = 'auroraops.control.prefs.v1';
const DEVICE_SOURCES_STORAGE_KEY = 'auroraops.desktop.device-sources.v1';
const WEYLUS_SOURCES_STORAGE_KEY = 'auroraops.desktop.weylus-sources.v1';

export interface DeviceControlPreferences {
  batchDefaultTimeoutSec: number;
  confirmHighRiskPower: boolean;
}

export const DEFAULT_CONTROL_PREFERENCES: DeviceControlPreferences = {
  batchDefaultTimeoutSec: 30,
  confirmHighRiskPower: true,
};

export function loadControlPreferences(): DeviceControlPreferences {
  try {
    const raw = window.localStorage.getItem(CONTROL_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_CONTROL_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<DeviceControlPreferences>;
    const timeout = Number(parsed.batchDefaultTimeoutSec);
    return {
      batchDefaultTimeoutSec:
        Number.isFinite(timeout) && timeout >= 5 && timeout <= 600
          ? Math.round(timeout)
          : DEFAULT_CONTROL_PREFERENCES.batchDefaultTimeoutSec,
      confirmHighRiskPower: parsed.confirmHighRiskPower !== false,
    };
  } catch {
    return DEFAULT_CONTROL_PREFERENCES;
  }
}

export function saveControlPreferences(next: DeviceControlPreferences): void {
  try {
    window.localStorage.setItem(CONTROL_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore restricted storage */
  }
}

export function countRememberedScreenSources(): number {
  const ids = new Set<string>();
  for (const key of [DEVICE_SOURCES_STORAGE_KEY, WEYLUS_SOURCES_STORAGE_KEY]) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const k of Object.keys(parsed)) ids.add(k);
      }
    } catch {
      /* ignore */
    }
  }
  return ids.size;
}

export function clearRememberedScreenSources(): void {
  try {
    window.localStorage.removeItem(DEVICE_SOURCES_STORAGE_KEY);
    window.localStorage.removeItem(WEYLUS_SOURCES_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
