import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { useTheme } from '../theme/ThemeContext';
import { IconAutoTheme, IconMoon, IconSun } from './ui/Icons';
import { Tooltip } from './ui/Tooltip';

interface ThemeToggleProps {
  readonly showLabel?: boolean;
}

export function ThemeToggle({ showLabel = false }: ThemeToggleProps) {
  const { locale } = useI18n();
  const { mode, cycleMode } = useTheme();
  const ui = getUiCopy(locale);

  const modeLabel =
    mode === 'auto' ? ui.themeAuto : mode === 'light' ? ui.themeLight : ui.themeDark;

  const icon =
    mode === 'auto' ? (
      <IconAutoTheme size={18} />
    ) : mode === 'light' ? (
      <IconSun size={18} />
    ) : (
      <IconMoon size={18} />
    );

  return (
    <Tooltip label={`${ui.themeToggleHint}: ${modeLabel}`} side="bottom">
      <button
        type="button"
        onClick={cycleMode}
        aria-label={`${ui.themeToggleHint}: ${modeLabel}`}
        data-testid="theme-quick-toggle"
        data-theme-mode={mode}
        className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] hover:border-[var(--color-primary)] active:scale-[0.97] text-[var(--color-text)] text-xs font-semibold cursor-pointer transition-[color,background-color,border-color,transform] duration-200 shrink-0"
      >
        {icon}
        {showLabel && <span className="whitespace-nowrap">{modeLabel}</span>}
      </button>
    </Tooltip>
  );
}
