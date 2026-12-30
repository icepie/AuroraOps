// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import i18n, { LOCALE_STORAGE_KEY, getCurrentLocale, resources, setLocale } from '../src/i18n';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenKeys(v as Record<string, unknown>, nextKey));
    } else {
      out[nextKey] = String(v ?? '');
    }
  }
  return out;
}

function extractVars(text: string): string[] {
  const vars = new Set<string>();
  const rx = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    vars.add(m[1]);
  }
  return [...vars].sort();
}

afterEach(async () => {
  window.localStorage.clear();
  await setLocale('zh-CN');
});

describe('i18n parity and runtime switching', () => {
  it('maintains 100% key parity, non-empty values, and matching interpolation variables across zh-CN and en-US', () => {
    const zhNamespaces = Object.keys(resources['zh-CN']).sort();
    const enNamespaces = Object.keys(resources['en-US']).sort();
    expect(enNamespaces).toEqual(zhNamespaces);

    for (const ns of zhNamespaces as Array<keyof (typeof resources)['zh-CN']>) {
      const zhFlat = flattenKeys(resources['zh-CN'][ns] as Record<string, unknown>);
      const enFlat = flattenKeys(resources['en-US'][ns] as Record<string, unknown>);

      expect(Object.keys(enFlat).sort()).toEqual(Object.keys(zhFlat).sort());

      for (const [key, zhVal] of Object.entries(zhFlat)) {
        const enVal = enFlat[key];
        expect(zhVal.trim().length, `empty zh-CN value at ${ns}:${key}`).toBeGreaterThan(0);
        expect(enVal.trim().length, `empty en-US value at ${ns}:${key}`).toBeGreaterThan(0);
        expect(extractVars(enVal), `interpolation mismatch at ${ns}:${key}`).toEqual(extractVars(zhVal));
      }
    }
  });

  it('switches locale cleanly, persists to localStorage, and updates document.documentElement.lang', async () => {
    expect(getCurrentLocale()).toBe('zh-CN');
    expect(i18n.t('nav:home')).toBe('首页');

    await setLocale('en-US');
    expect(getCurrentLocale()).toBe('en-US');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(i18n.t('nav:home')).toBe('Home');
    expect(i18n.t('auth:login.heading')).toBe('Sign in to Console');
    expect(i18n.t('dashboard:kpi.managedDevices')).toBe('Managed Devices');
  });
});
