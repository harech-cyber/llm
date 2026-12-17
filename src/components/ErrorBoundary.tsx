import { Component, type ErrorInfo, type ReactNode } from 'react';
import { TRANSLATIONS, resolveInitialLocale } from '../i18n/locales';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'Unknown UI error',
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Contained workspace error:', error, info);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let storedLocale: string | null = null;
    try {
      storedLocale = typeof window !== 'undefined' ? window.localStorage.getItem('stikers_locale') : null;
    } catch {
      storedLocale = null;
    }
    const locale = resolveInitialLocale(storedLocale);
    const copy = TRANSLATIONS[locale].system;

    return (
      <div
        role="alert"
        className="min-h-screen flex items-center justify-center p-6 bg-[var(--color-bg)] text-[var(--color-text)]"
      >
        <div className="max-w-md w-full bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[20px] p-6 shadow-[var(--shadow-elevated)] text-center">
          <h1 className="font-heading text-lg font-bold mb-2">{copy.errorBoundaryTitle}</h1>
          <p className="text-sm text-[var(--color-text-muted)] mb-5 leading-relaxed">
            {copy.errorBoundaryBody}
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="touch-target inline-flex items-center justify-center px-6 py-2.5 rounded-[14px] bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] active:scale-[0.98] text-[var(--color-on-primary)] text-sm font-semibold transition-[background-color,transform] cursor-pointer"
          >
            {copy.errorBoundaryRetry}
          </button>
        </div>
      </div>
    );
  }
}
