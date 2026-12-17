import { useCallback, useEffect, useState } from 'react';

export type AppRoute = '/welcome' | '/studio';

export function parseHashRoute(hash: string, search: string = ''): AppRoute {
  const normalized = hash.trim().toLowerCase();
  if (normalized === '#/studio' || normalized.startsWith('#/studio?') || normalized.startsWith('#/studio/')) {
    return '/studio';
  }
  if (normalized === '#/welcome' || normalized.startsWith('#/welcome?') || normalized.startsWith('#/welcome/')) {
    return '/welcome';
  }
  if (search) {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    if (params.get('autostart') === '1') {
      return '/studio';
    }
  }
  return '/welcome';
}

export function formatHashForRoute(route: AppRoute): string {
  return `#${route}`;
}

export function useHashRouter(): {
  route: AppRoute;
  navigate: (next: AppRoute) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() => {
    if (typeof window === 'undefined') return '/welcome';
    return parseHashRoute(window.location.hash, window.location.search);
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const currentHash = window.location.hash;
    const expected = formatHashForRoute(route);
    if (!currentHash || currentHash === '#' || currentHash === '#/') {
      window.history.replaceState(null, '', expected + window.location.search);
    }

    const handleHashChange = () => {
      const nextRoute = parseHashRoute(window.location.hash, window.location.search);
      setRoute(nextRoute);
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [route]);

  const navigate = useCallback((next: AppRoute) => {
    const targetHash = formatHashForRoute(next);
    if (typeof window !== 'undefined' && window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute(next);
  }, []);

  return { route, navigate };
}
