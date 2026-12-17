import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'icon';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly loading?: boolean;
  readonly fullWidth?: boolean;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-on-primary)] border border-transparent',
  secondary:
    'bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] text-[var(--color-text)] border border-[var(--color-border)] hover:border-[var(--color-primary)]',
  ghost:
    'bg-transparent hover:bg-[var(--color-hover-bg)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] border border-transparent',
  danger:
    'bg-[var(--color-surface)] hover:bg-[var(--color-danger-soft)] text-[var(--color-danger)] border border-[var(--color-danger)]',
  icon:
    'bg-transparent hover:bg-[var(--color-hover-bg)] text-[var(--color-text-muted)] hover:text-[var(--color-text)] border border-transparent',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] px-3 text-xs rounded-[10px]',
  md: 'min-h-[44px] px-4 text-sm rounded-[14px]',
  lg: 'min-h-[48px] px-5 text-sm rounded-[14px]',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  fullWidth = false,
  icon,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const isIcon = variant === 'icon';
  const sizeClass = isIcon ? 'min-h-[44px] min-w-[44px] p-2 rounded-[10px]' : SIZE_CLASSES[size];

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-[color,background-color,border-color,transform] duration-200 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed disabled:pointer-events-none ${VARIANT_CLASSES[variant]} ${sizeClass} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0"
        />
      ) : (
        icon
      )}
      {children}
    </button>
  );
}
