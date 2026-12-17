import { useCallback, useEffect } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider } from './components/ToastContext';
import { I18nProvider } from './i18n/I18nContext';
import type { StudioIntent } from './i18n/types';
import { useHashRouter } from './router/hashRouter';
import { StudioScreen } from './screens/StudioScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';
import { useStudioStore } from './store/studioStore';
import { ThemeProvider } from './theme/ThemeContext';

function AppShell() {
  const { route, navigate } = useHashRouter();
  const hydrate = useStudioStore((s) => s.hydrate);
  const setActiveIntent = useStudioStore((s) => s.setActiveIntent);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const handleOpenStudio = useCallback(
    (intent: StudioIntent) => {
      if (intent === 'sheet') {
        setActiveIntent(intent, 'sheet');
      } else if (intent === 'cutout') {
        setActiveIntent(intent, 'cutout');
      } else {
        setActiveIntent(intent);
      }
      navigate('/studio');
    },
    [navigate, setActiveIntent],
  );

  const handleBackHome = useCallback(() => {
    navigate('/welcome');
  }, [navigate]);

  if (route === '/studio') {
    return <StudioScreen onBackHome={handleBackHome} />;
  }

  return <WelcomeScreen onOpenStudio={handleOpenStudio} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <AppShell />
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
