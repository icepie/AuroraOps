import { useLayoutEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { DevicesPage } from '../features/devices/DevicesPage';
import { DeviceDetails } from '../features/devices/DeviceDetails';
import { LoginPage } from '../features/login/LoginPage';
import { SessionProvider } from '../state/session';
import { TooltipProvider } from '../components/ui';
import { useWorkspace } from '../state/workspace';
import { AccessDenied, RouteAccess, WorkspaceIndex, WorkspaceShell } from './WorkspaceShell';
import { BrandingSettingsPage } from '../features/settings/branding-settings-page';
import { BrandingDocument } from '../features/settings/branding';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { DeptAdminPage, HardwarePage, PostAdminPage } from '../features/admin/related';
import { MenuAdminPage, RoleAdminPage, UserAdminPage } from '../features/admin';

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
      <BrandingDocument />
      <TooltipProvider>
        <SessionProvider>
          <HashRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route element={<WorkspaceShell />}>
                <Route index element={<WorkspaceIndex />} />
                <Route element={<RouteAccess route="dashboard" />}>
                  <Route path="/dashboard" element={<DashboardPage />} />
                  <Route path="/dashboard/console" element={<Navigate to="/dashboard" replace />} />
                </Route>
                <Route element={<RouteAccess route="devices" />}>
                  <Route path="/devices" element={<DevicesPage />} />
                  <Route path="/ops/device" element={<Navigate to="/devices" replace />} />
                </Route>
                <Route element={<RouteAccess route="devices" detail />}>
                  <Route path="/devices/:id" element={<DeviceDetails />} />
                </Route>
                <Route element={<RouteAccess route="users" />}>
                  <Route path="/org/user" element={<UserAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="departments" />}>
                  <Route path="/org/dept" element={<DeptAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="posts" />}>
                  <Route path="/org/post" element={<PostAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="hardware" />}>
                  <Route path="/ops/hardware" element={<HardwarePage />} />
                </Route>
                <Route element={<RouteAccess route="roles" />}>
                  <Route path="/permission/role" element={<RoleAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="menus" />}>
                  <Route path="/permission/menu" element={<MenuAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="branding" />}>
                  <Route path="/settings/branding" element={<BrandingSettingsPage />} />
                </Route>
                <Route path="*" element={<AccessDenied />} />
              </Route>
            </Routes>
          </HashRouter>
        </SessionProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
