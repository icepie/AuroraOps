/* Shared desktop workspace constants, storage helpers, and keyboard/source utilities. */
import type { DesktopProtocolKind } from '../protocols';
import type { WeylusSelectOption } from '../desktop-weylus';

export const DEVICE_SOURCES_STORAGE_KEY = 'auroraops.desktop.device-sources.v1';
export const WEYLUS_SOURCES_STORAGE_KEY = 'auroraops.desktop.weylus-sources.v1';

export type DesktopState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
export type DesktopProtocol = DesktopProtocolKind;

export interface SpecialKeyCombo {
  label: string;
  keys: {
    key: string;
    code: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
  }[];
}

export function loadStringMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function saveStringMap(key: string, map: Record<string, string>) {
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function isFormField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

export const GPU_MOD_CODES: Record<
  'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey',
  ReadonlySet<string>
> = {
  ctrlKey: new Set(['ControlLeft', 'ControlRight', 'Control']),
  altKey: new Set(['AltLeft', 'AltRight', 'Alt', 'AltGraph']),
  shiftKey: new Set(['ShiftLeft', 'ShiftRight', 'Shift']),
  metaKey: new Set(['MetaLeft', 'MetaRight', 'Meta', 'OSLeft', 'OSRight']),
};

export const GPU_MOD_FLAGS = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'] as const;

export function isGpuModifier(held: Record<string, unknown>): boolean {
  const code = String(held.code || held.key || '');
  return GPU_MOD_FLAGS.some((flag) => GPU_MOD_CODES[flag].has(code));
}

export const SPECIAL_KEYS: SpecialKeyCombo[] = [
  {
    label: 'Ctrl+Alt+Del',
    keys: [
      { key: 'Control', code: 'ControlLeft', ctrlKey: true },
      { key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: true },
      { key: 'Delete', code: 'Delete', ctrlKey: true, altKey: true },
    ],
  },
  {
    label: 'Alt+Tab',
    keys: [
      { key: 'Alt', code: 'AltLeft', altKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
    ],
  },
  {
    label: 'Win',
    keys: [{ key: 'Meta', code: 'MetaLeft', metaKey: true }],
  },
  {
    label: 'Esc',
    keys: [{ key: 'Escape', code: 'Escape' }],
  },
];

export function withAutoOption(options: WeylusSelectOption[] | undefined): WeylusSelectOption[] {
  const filtered = (options || []).filter((o) => o && o.value && o.value !== 'auto');
  return [{ value: 'auto', label: '自动' }, ...filtered];
}
