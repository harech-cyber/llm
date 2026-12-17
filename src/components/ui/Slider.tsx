import { useState, type InputHTMLAttributes } from 'react';

interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> {
  readonly label?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly valueSuffix?: string;
  readonly onChangeValue: (next: number) => void;
  readonly testId?: string;
  readonly valueTestId?: string;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  valueSuffix = '',
  onChangeValue,
  testId,
  valueTestId,
  id,
  className = '',
  ...rest
}: SliderProps) {
  const [dragging, setDragging] = useState(false);
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      {label && (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={id} className="text-xs sm:text-[13px] font-semibold text-[var(--color-text)]">
            {label}
          </label>
          <span
            data-testid={valueTestId}
            className="text-xs sm:text-[13px] font-semibold tabular-nums text-[var(--color-primary)]"
          >
            {value}
            {valueSuffix ? ` ${valueSuffix}` : ''}
          </span>
        </div>
      )}

      <div className="relative flex items-center min-h-[44px]">
        {dragging && (
          <div
            aria-hidden="true"
            style={{ insetInlineStart: `calc(${pct}% - 20px)` }}
            className="pointer-events-none absolute -top-7 z-10 min-w-[40px] px-2 py-0.5 rounded-[10px] bg-[var(--color-slate)] text-[var(--color-on-slate)] text-xs font-semibold tabular-nums text-center shadow-[var(--shadow-subtle)]"
          >
            {value}
            {valueSuffix ? ` ${valueSuffix}` : ''}
          </div>
        )}
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          data-testid={testId}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          onChange={(e) => onChangeValue(Number.parseFloat(e.target.value))}
          style={{
            background: `linear-gradient(to right, var(--color-primary) 0%, var(--color-primary) ${pct}%, var(--color-surface-2) ${pct}%, var(--color-surface-2) 100%)`,
          }}
          className="ui-slider w-full"
          {...rest}
        />
      </div>
    </div>
  );
}
