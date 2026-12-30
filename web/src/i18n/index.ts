import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import zhCommon from './zh-CN/common.json';
import zhNav from './zh-CN/nav.json';
import zhAuth from './zh-CN/auth.json';
import zhDashboard from './zh-CN/dashboard.json';
import enCommon from './en-US/common.json';
import enNav from './en-US/nav.json';
import enAuth from './en-US/auth.json';
import enDashboard from './en-US/dashboard.json';

export const resources = {
  'zh-CN': {
    common: zhCommon,
    nav: zhNav,
    auth: zhAuth,
    dashboard: zhDashboard,
  },
  'en-US': {
    common: enCommon,
    nav: enNav,
    auth: enAuth,
    dashboard: enDashboard,
  },
} as const;

export const LOCALE_STORAGE_KEY = 'auroraops.locale';
export const LOCALES = ['zh-CN', 'en-US'] as const;
export type Locale = (typeof LOCALES)[number];

export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/**
 * Resolution priority: ?lang= query param > saved localStorage preference > default 'zh-CN'.
 * Keeping default 'zh-CN' guarantees deterministic Chinese rendering in SSR/test environments
 * while letting users switch cleanly to 'en-US' at runtime.
 */
export function detectLocale(): Locale {
  try {
    if (typeof window !== 'undefined') {
      const fromUrl = new URLSearchParams(window.location.search).get('lang');
      if (isLocale(fromUrl)) return fromUrl;
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isLocale(saved)) return saved;
    }
  } catch {
    /* ignore storage errors in private mode */
  }
  return 'zh-CN';
}

function applyLocaleSideEffects(lng: string) {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lng;
    }
  } catch {
    /* non-DOM environment */
  }
}

void i18n.use(initReactI18next).init({
  resources,
  lng: detectLocale(),
  supportedLngs: [...LOCALES],
  fallbackLng: 'zh-CN',
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  returnEmptyString: false,
  react: { useSuspense: false },
});

applyLocaleSideEffects(i18n.language);
i18n.on('languageChanged', applyLocaleSideEffects);

export async function setLocale(locale: Locale): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    /* ignore storage failures */
  }
  await i18n.changeLanguage(locale);
}

export function getCurrentLocale(): Locale {
  return isLocale(i18n.language) ? i18n.language : 'zh-CN';
}

export default i18n;
