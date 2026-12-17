import type { ReactNode } from 'react';

interface SwitchProps {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: ReactNode;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  testId,
  className = '',
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      title={description}
      data-testid={testId}
      className={`min-h-[44px] w-full px-3 py-2 rounded-[14px] border flex items-center justify-between gap-3 text-start transition-[color,background-color,border-color,transform] duration-200 active:scale-[0.99] cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
        checked
          ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-text)]'
          : 'border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)] hover:border-[var(--color-primary)]'
      } ${className}`}
    >
      <span className="text-xs sm:text-sm font-semibold leading-snug">{label}</span>
      <span
        aria-hidden="true"
        className={`w-10 h-6 rounded-full p-0.5 transition-colors duration-200 flex items-center shrink-0 ${
          checked ? 'bg-[var(--color-primary)] justify-end' : 'bg-[var(--color-switch-track)] justify-start'
        }`}
      >
        <span className="w-5 h-5 rounded-full bg-[var(--color-switch-thumb)] shadow-xs transition-transform duration-200" />
      </span>
    </button>
  );
}
