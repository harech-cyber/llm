import type { ReactNode } from 'react';

interface EmptyStateProps {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
  readonly illustration?: 'cutout' | 'sheet' | 'library';
}

export function EmptyState({
  title,
  description,
  action,
  illustration = 'cutout',
}: EmptyStateProps) {
  return (
    <div className="w-full max-w-md rounded-[20px] border border-dashed border-[var(--color-border)] bg-[var(--color-surface)] p-6 sm:p-8 text-center shadow-[var(--shadow-subtle)] flex flex-col items-center gap-3">
      <div className="w-16 h-16 flex items-center justify-center" aria-hidden="true">
        {illustration === 'sheet' ? (
          <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
            <rect
              x="12"
              y="8"
              width="40"
              height="48"
              rx="6"
              fill="var(--color-accent-soft)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <rect
              x="19"
              y="16"
              width="12"
              height="12"
              rx="3"
              fill="var(--color-surface)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <rect
              x="35"
              y="16"
              width="10"
              height="16"
              rx="3"
              fill="var(--color-surface)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <rect
              x="19"
              y="33"
              width="12"
              height="14"
              rx="3"
              fill="var(--color-surface)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
              strokeDasharray="3 2"
            />
          </svg>
        ) : illustration === 'library' ? (
          <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
            <rect
              x="10"
              y="16"
              width="44"
              height="36"
              rx="8"
              fill="var(--color-accent-soft)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <circle
              cx="32"
              cy="34"
              r="10"
              fill="var(--color-surface)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <path
              d="M32 29V39M27 34H37"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
            <rect
              x="10"
              y="12"
              width="44"
              height="40"
              rx="8"
              fill="var(--color-accent-soft)"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
            />
            <circle cx="24" cy="26" r="3.5" fill="var(--color-primary)" />
            <path
              d="M15 44L27 32L35 39L42 33L49 44"
              stroke="var(--color-primary)"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="text-base sm:text-lg font-bold text-[var(--color-text)]">{title}</h3>
        <p className="text-sm text-[var(--color-text-muted)] leading-relaxed">{description}</p>
      </div>

      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
