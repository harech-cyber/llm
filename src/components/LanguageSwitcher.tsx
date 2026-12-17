import { useEffect, useId, useRef, useState } from 'react';
import type { SupportedLocale } from '../config';
import { useI18n } from '../i18n/I18nContext';
import { IconCheck, IconChevronDown, IconGlobe } from './ui/Icons';

interface LanguageSwitcherProps {
  readonly compact?: boolean;
  readonly fullWidth?: boolean;
  readonly align?: 'start' | 'end';
}

export function LanguageSwitcher({
  compact = false,
  fullWidth = false,
  align = 'end',
}: LanguageSwitcherProps) {
  const { locale, locales, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const currentMeta = locales.find((item) => item.code === locale) ?? locales[0];

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={containerRef}
      className={`relative ${fullWidth ? 'w-full' : 'inline-block shrink-0'}`}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={`${t.nav.languageLabel}: ${currentMeta.nativeLabel}`}
        data-testid="language-dropdown-trigger"
        className={`touch-target min-h-[44px] inline-flex items-center justify-between gap-2 px-3 rounded-[12px] border transition-[color,background-color,border-color,transform] duration-200 active:scale-[0.98] cursor-pointer whitespace-nowrap ${
          fullWidth ? 'w-full' : ''
        } ${
          open
            ? 'border-[var(--color-primary)] bg-[var(--color-surface)] text-[var(--color-text)] shadow-[var(--shadow-subtle)]'
            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] hover:border-[var(--color-primary)] text-[var(--color-text)]'
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <IconGlobe size={16} className="text-[var(--color-primary)]" />
          <span className="text-xs sm:text-sm font-semibold truncate">
            {compact && !fullWidth ? currentMeta.shortLabel : currentMeta.nativeLabel}
          </span>
        </span>
        <IconChevronDown
          size={15}
          className={`text-[var(--color-text-muted)] transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={t.nav.languageLabel}
          data-testid="language-dropdown-menu"
          className={`absolute top-full mt-1.5 z-50 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-elevated)] p-1.5 flex flex-col gap-1 animate-modal-enter ${
            fullWidth ? 'inset-x-0' : align === 'start' ? 'start-0 min-w-[168px]' : 'end-0 min-w-[168px]'
          }`}
        >
          {locales.map((item) => {
            const active = item.code === locale;
            return (
              <button
                key={item.code}
                type="button"
                role="option"
                aria-selected={active}
                data-testid={`language-option-${item.code}`}
                onClick={() => {
                  setLocale(item.code as SupportedLocale);
                  setOpen(false);
                }}
                className={`min-h-[44px] w-full px-3 rounded-[10px] inline-flex items-center justify-between gap-3 text-sm transition-[color,background-color,transform] duration-200 active:scale-[0.98] cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[var(--color-accent-soft)] text-[var(--color-primary)] font-semibold'
                    : 'text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] font-medium'
                }`}
              >
                <span>{item.nativeLabel}</span>
                {active && <IconCheck size={15} className="text-[var(--color-primary)]" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
