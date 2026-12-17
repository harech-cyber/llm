import { useEffect, type ReactNode } from 'react';
import { IconClose } from './Icons';

interface ModalShellProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: ReactNode;
  readonly closeLabel: string;
  readonly maxWidthClass?: string;
  readonly busy?: boolean;
  readonly testId?: string;
  readonly closeTestId?: string;
  readonly titleId?: string;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}

export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  icon,
  closeLabel,
  maxWidthClass = 'sm:max-w-lg',
  busy = false,
  testId,
  closeTestId,
  titleId,
  footer,
  children,
}: ModalShellProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[var(--color-scrim)] backdrop-blur-xs p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-label={titleId ? undefined : title}
        data-testid={testId}
        className={`animate-modal-enter w-full ${maxWidthClass} max-h-[92vh] rounded-t-[28px] sm:rounded-[20px] bg-[var(--color-surface)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] flex flex-col overflow-hidden pb-safe sm:pb-0`}
      >
        {/* Mobile Sheet Grabber */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-[var(--color-border)]" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 sm:py-4 border-b border-[var(--color-border)] flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {icon && (
              <span className="w-10 h-10 rounded-[14px] bg-[var(--color-accent-soft)] text-[var(--color-primary)] inline-flex items-center justify-center shrink-0">
                {icon}
              </span>
            )}
            <div className="min-w-0">
              <h2
                id={titleId}
                className="text-base sm:text-lg font-bold text-[var(--color-text)] truncate"
              >
                {title}
              </h2>
              {subtitle && (
                <p className="text-xs sm:text-[13px] text-[var(--color-text-muted)] mt-0.5 leading-snug">
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={closeLabel}
            data-testid={closeTestId}
            className="touch-target shrink-0 -m-1 inline-flex items-center justify-center rounded-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] disabled:opacity-40 cursor-pointer transition-colors"
          >
            <IconClose size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">{children}</div>

        {/* Footer */}
        {footer && (
          <div className="px-5 py-4 border-t border-[var(--color-border)] bg-[var(--color-surface)] shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
