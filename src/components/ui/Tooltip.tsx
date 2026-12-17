import type { ReactNode } from 'react';

interface TooltipProps {
  readonly label: string;
  readonly side?: 'top' | 'bottom' | 'end' | 'start';
  readonly children: ReactNode;
}

export function Tooltip({ label, side = 'end', children }: TooltipProps) {
  const posClass =
    side === 'top'
      ? 'bottom-full start-1/2 -translate-x-1/2 rtl:translate-x-1/2 mb-2'
      : side === 'bottom'
        ? 'top-full start-1/2 -translate-x-1/2 rtl:translate-x-1/2 mt-2'
        : side === 'start'
          ? 'end-full top-1/2 -translate-y-1/2 me-2'
          : 'start-full top-1/2 -translate-y-1/2 ms-2';

  return (
    <span className="relative inline-flex group/tooltip">
      {children}
      <span
        role="tooltip"
        className={`hidden lg:group-hover/tooltip:block lg:group-focus-within/tooltip:block pointer-events-none absolute z-50 ${posClass} px-2.5 py-1.5 rounded-[10px] bg-[var(--color-slate)] text-[var(--color-on-slate)] text-xs font-semibold whitespace-nowrap shadow-[var(--shadow-subtle)]`}
      >
        {label}
      </span>
    </span>
  );
}
