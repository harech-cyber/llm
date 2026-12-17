import { IconMinus, IconPlus } from './Icons';

interface StepperProps {
  readonly label?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly onDecrement: () => void;
  readonly onIncrement: () => void;
  readonly decrementTestId?: string;
  readonly incrementTestId?: string;
  readonly valueTestId?: string;
  readonly decrementDisabled?: boolean;
  readonly incrementDisabled?: boolean;
}

export function Stepper({
  label,
  value,
  min = 0,
  max = 999,
  onDecrement,
  onIncrement,
  decrementTestId,
  incrementTestId,
  valueTestId,
  decrementDisabled,
  incrementDisabled,
}: StepperProps) {
  const isDecDisabled = decrementDisabled ?? value <= min;
  const isIncDisabled = incrementDisabled ?? value >= max;

  return (
    <div className="flex flex-col gap-1">
      {label && <span className="text-xs text-[var(--color-text-muted)]">{label}</span>}
      <div className="inline-flex items-center justify-between p-1 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-bg)]">
        <button
          type="button"
          disabled={isDecDisabled}
          onClick={onDecrement}
          aria-label={label ? `${label} -` : '-'}
          data-testid={decrementTestId}
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
        >
          <IconMinus size={16} />
        </button>
        <span
          data-testid={valueTestId}
          className="text-sm font-semibold tabular-nums text-[var(--color-text)] px-2"
        >
          {value}
        </span>
        <button
          type="button"
          disabled={isIncDisabled}
          onClick={onIncrement}
          aria-label={label ? `${label} +` : '+'}
          data-testid={incrementTestId}
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
        >
          <IconPlus size={16} />
        </button>
      </div>
    </div>
  );
}
