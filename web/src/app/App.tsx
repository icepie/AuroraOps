import { useLayoutEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { DevicesPage } from '../features/devices/DevicesPage';
import { DeviceDetails } from '../features/devices/DeviceDetails';
import { LoginPage } from '../features/login/LoginPage';
import { SessionProvider } from '../state/session';
import { TooltipProvider } from '../components/ui';
import { useWorkspace } from '../state/workspace';
import { WorkspaceShell } from './WorkspaceShell';

const query = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 20_000, retry: false },
  },
});

export function App() {
  const theme = useWorkspace((state) => state.theme);
  useLayoutEffect(() => {
    const preference = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (preference.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (theme !== 'system') return;
    preference.addEventListener('change', apply);
    return () => preference.removeEventListener('change', apply);
  }, [theme]);
  return (
    <QueryClientProvider client={query}>
      <TooltipProvider>
        <SessionProvider>
          <HashRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<WorkspaceShell />}>
              <Route index element={<Navigate to="/devices" replace />} />
              <Route path="/devices" element={<DevicesPage />} />
              <Route path="/devices/:id" element={<DeviceDetails />} />
            </Route>
            <Route path="*" element={<Navigate to="/devices" replace />} />
          </Routes>
          </HashRouter>
        </SessionProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
