import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly active?: boolean;
  readonly children: ReactNode;
}

export function Chip({ active = false, className = '', children, type = 'button', ...rest }: ChipProps) {
  return (
    <button
      type={type}
      aria-pressed={active}
      className={`min-h-[44px] px-3 rounded-[10px] border text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-[color,background-color,border-color,transform] duration-200 active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none ${
        active
          ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
          : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:border-[var(--color-primary)]'
      } ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
