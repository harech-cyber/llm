import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { IconClose } from './ui/Icons';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastAction {
  readonly label?: string;
  readonly onUndo: () => void;
}

interface ToastItem {
  readonly id: number;
  readonly message: string;
  readonly tone: ToastTone;
  readonly action?: ToastAction;
}

interface ToastContextValue {
  readonly showToast: (message: string, tone?: ToastTone, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const { t, locale } = useI18n();
  const ui = getUiCopy(locale);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, tone: ToastTone = 'info', action?: ToastAction) => {
      const id = nextIdRef.current++;
      setToasts((prev) => [...prev.slice(-2), { id, message, tone, action }]);
      window.setTimeout(() => {
        dismissToast(id);
      }, action ? 5000 : 3200);
    },
    [dismissToast],
  );

  const value = useMemo<ToastContextValue>(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="fixed bottom-[calc(182px+env(safe-area-inset-bottom,0px))] lg:bottom-5 inset-x-4 sm:inset-x-auto sm:start-1/2 sm:-translate-x-1/2 rtl:sm:translate-x-1/2 z-50 flex flex-col items-center gap-2 pointer-events-none"
      >
        {toasts.map((toast) => {
          const borderTone =
            toast.tone === 'error'
              ? 'border-[var(--color-danger)]'
              : toast.tone === 'success'
                ? 'border-[var(--color-primary)]'
                : 'border-[var(--color-border)]';

          return (
            <div
              key={toast.id}
              role="status"
              className={`animate-modal-enter pointer-events-auto frosted-panel flex items-center justify-between gap-2.5 ps-4 pe-2 py-1.5 rounded-[14px] border ${borderTone} shadow-[var(--shadow-elevated)] text-sm text-[var(--color-text)] max-w-sm`}
            >
              <span className="leading-snug">{toast.message}</span>
              <div className="flex items-center gap-1 shrink-0">
                {toast.action && (
                  <button
                    type="button"
                    onClick={() => {
                      toast.action?.onUndo();
                      dismissToast(toast.id);
                    }}
                    data-testid="toast-undo-button"
                    className="min-h-[44px] px-3 rounded-[10px] bg-[var(--color-accent-soft)] hover:opacity-90 active:scale-[0.97] text-[var(--color-primary)] text-xs font-semibold cursor-pointer transition-[opacity,transform]"
                  >
                    {toast.action.label ?? ui.undoToastButton}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label={t.system.closeToast}
                  className="touch-target shrink-0 inline-flex items-center justify-center rounded-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
                >
                  <IconClose size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}
