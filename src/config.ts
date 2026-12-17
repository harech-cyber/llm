export type SupportedLocale = 'ar' | 'en' | 'fr';

export interface BrandConfig {
  readonly id: string;
  readonly defaultLocale: SupportedLocale;
  readonly names: Record<SupportedLocale, string>;
  readonly colors: {
    readonly canvas: string;
    readonly canvasMuted: string;
    readonly surface: string;
    readonly frosted: string;
    readonly border: string;
    readonly text: string;
    readonly textMuted: string;
    readonly accentTeal: string;
    readonly accentTealHover: string;
    readonly accentTealSoft: string;
    readonly accentSlate: string;
    readonly accentSlateHover: string;
  };
  readonly logo: {
    readonly cornerRadius: number;
    readonly peelColor: string;
    readonly badgeColor: string;
    readonly markColor: string;
  };
}

export const BRAND_CONFIG: BrandConfig = {
  id: 'stikers',
  defaultLocale: 'ar',
  names: {
    ar: 'ستيكرز',
    en: 'stikers',
    fr: 'stikers',
  },
  colors: {
    canvas: '#F9FAFB',
    canvasMuted: '#F3F4F6',
    surface: '#FFFFFF',
    frosted: 'rgba(255, 255, 255, 0.85)',
    border: '#E5E7EB',
    text: '#111827',
    textMuted: '#4B5563',
    accentTeal: '#0D9488',
    accentTealHover: '#0F766E',
    accentTealSoft: 'rgba(13, 148, 136, 0.10)',
    accentSlate: '#1E293B',
    accentSlateHover: '#0F172A',
  },
  logo: {
    cornerRadius: 10,
    peelColor: '#1E293B',
    badgeColor: '#0D9488',
    markColor: '#FFFFFF',
  },
};

export function syncBrandCssVariables(
  config: BrandConfig = BRAND_CONFIG,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root) return;
  const { colors } = config;
  root.style.setProperty('--color-canvas', colors.canvas);
  root.style.setProperty('--color-canvas-muted', colors.canvasMuted);
  root.style.setProperty('--color-surface', colors.surface);
  root.style.setProperty('--color-frosted', colors.frosted);
  root.style.setProperty('--color-border', colors.border);
  root.style.setProperty('--color-text', colors.text);
  root.style.setProperty('--color-text-muted', colors.textMuted);
  root.style.setProperty('--color-accent-teal', colors.accentTeal);
  root.style.setProperty('--color-accent-teal-hover', colors.accentTealHover);
  root.style.setProperty('--color-accent-teal-soft', colors.accentTealSoft);
  root.style.setProperty('--color-accent-slate', colors.accentSlate);
  root.style.setProperty('--color-accent-slate-hover', colors.accentSlateHover);
}
