import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly testId?: string;
  readonly disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly ariaLabel: string;
  readonly fullWidth?: boolean;
  readonly size?: 'sm' | 'md';
  readonly className?: string;
  readonly testId?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  fullWidth = false,
  size = 'md',
  className = '',
  testId,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
      className={`inline-flex items-center gap-1 p-1 rounded-[14px] bg-[var(--color-surface-2)] border border-[var(--color-border)] ${fullWidth ? 'w-full' : ''} ${className}`}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={opt.disabled}
            onClick={() => onChange(opt.id)}
            aria-pressed={active}
            data-testid={opt.testId}
            className={`min-h-[44px] ${size === 'sm' ? 'px-2.5 text-xs' : 'px-3.5 text-sm'} ${
              fullWidth ? 'flex-1' : ''
            } rounded-[10px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-[color,background-color,border-color,transform] duration-200 active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none ${
              active
                ? 'bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border)] shadow-[var(--shadow-subtle)]'
                : 'text-[var(--color-text)]/75 hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] border border-transparent'
            }`}
          >
            {opt.icon}
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
