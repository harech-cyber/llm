interface ProgressBarProps {
  readonly value: number | null;
  readonly label?: string;
  readonly testId?: string;
}

export function ProgressBar({ value, label, testId }: ProgressBarProps) {
  const clamped = value !== null ? Math.max(0, Math.min(100, value)) : 45;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value ?? undefined}
      data-testid={testId}
      className="w-full h-2.5 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border)] overflow-hidden"
    >
      <div
        className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-200"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

interface ProgressRingProps {
  readonly value: number;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly showLabel?: boolean;
}

export function ProgressRing({
  value,
  size = 36,
  strokeWidth = 3.5,
  showLabel = true,
}: ProgressRingProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const r = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-border)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset] duration-200"
        />
      </svg>
      {showLabel && (
        <span className="absolute text-[10px] font-bold tabular-nums text-[var(--color-text)]">
          {Math.round(clamped)}%
        </span>
      )}
    </div>
  );
}
