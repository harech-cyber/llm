import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BRAND_CONFIG, type SupportedLocale } from '../config';
import {
  LOCALE_META,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  applyDocumentLocale,
  resolveInitialLocale,
} from './locales';
import type { LocaleMeta, TextDirection, TranslationDictionary } from './types';

interface I18nContextValue {
  readonly locale: SupportedLocale;
  readonly dir: TextDirection;
  readonly meta: LocaleMeta;
  readonly brandName: string;
  readonly t: TranslationDictionary;
  readonly locales: readonly LocaleMeta[];
  readonly setLocale: (next: SupportedLocale) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLocale(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistLocale(locale: SupportedLocale): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota / private mode errors safely
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<SupportedLocale>(() =>
    resolveInitialLocale(readStoredLocale()),
  );

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  const setLocale = useCallback((next: SupportedLocale) => {
    setLocaleState(next);
    persistLocale(next);
    applyDocumentLocale(next);
  }, []);

  const value = useMemo<I18nContextValue>(() => {
    const meta = LOCALE_META[locale];
    return {
      locale,
      dir: meta.dir,
      meta,
      brandName: BRAND_CONFIG.names[locale],
      t: TRANSLATIONS[locale],
      locales: SUPPORTED_LOCALES.map((code) => LOCALE_META[code]),
      setLocale,
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}
