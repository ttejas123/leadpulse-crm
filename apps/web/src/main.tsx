import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { router } from './app/router';
import { SessionProvider } from './app/session';
import { ToastProvider } from './components/ui';
import { ApiError } from './lib/errors';
import { readPrefs } from './features/settings/SettingsPages';
import { initTheme } from './lib/theme';
import './styles/global.css';

initTheme();
document.documentElement.dataset.reducedMotion = String(readPrefs().reducedMotion);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      // Don't retry client errors (401/403/404/409/422); retry transient failures briefly.
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
