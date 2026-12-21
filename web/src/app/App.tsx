import { useLayoutEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { DevicesPage } from '../features/devices/DevicesPage';
import { DeviceDetails } from '../features/devices/DeviceDetails';
import { DeviceContextWorkspacePage, DeviceScanPage } from '../features/devices/DeviceContextPages';
import { BatchOperationsPage } from '../features/devices/BatchOperationsPage';
import { EnrollmentSettingsPage } from '../features/enrollment/EnrollmentSettingsPage';
import { LoginPage } from '../features/login/LoginPage';
import { SessionProvider } from '../state/session';
import { Toaster, TooltipProvider } from '../components/ui';
import { useWorkspace } from '../state/workspace';
import { AccessDenied, CustomLinkPage, RouteAccess, WorkspaceIndex, WorkspaceShell } from './WorkspaceShell';
import { LoginAppearanceSettingsPage } from '../features/settings/login-appearance-settings-page';
import { BrandingSettingsPage } from '../features/settings/branding-settings-page';
import { BrandingDocument } from '../features/settings/branding';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { DeptAdminPage, HardwarePage, PostAdminPage } from '../features/admin/related';
import { AccessSettingsPage, usePublicEntry } from '../features/settings/access-settings-page';
import { PublicDownloadPage } from '../features/releases/public-download-page';
import { ReleaseAdminPage } from '../features/releases/release-admin-page';
import { OnlineUsersPage, ServiceMonitorPage } from '../features/monitor';
import { PersonalSettingsPage } from '../features/profile/personal-settings-page';
import { MenuAdminPage, RoleAdminPage, UserAdminPage } from '../features/admin';
import { LocationAdminPage } from '../features/locations/LocationAdminPage';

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
        {window.location.pathname === "/" ? <DownloadEntry /> : <SessionProvider>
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
                  <Route path="/ops/batch" element={<BatchOperationsPage />} />
                </Route>
                <Route element={<RouteAccess route="devices" detail />}>
                  <Route path="/devices/:id" element={<DeviceDetails />} />
                </Route>
                <Route element={<RouteAccess route="deviceScan" />}>
                  <Route path="/ops/scan" element={<DeviceScanPage />} />
                </Route>
                <Route element={<RouteAccess route="deviceDesktop" />}>
                  <Route path="/ops/desktop" element={<DeviceContextWorkspacePage kind="desktop" />} />
                </Route>
                <Route element={<RouteAccess route="deviceTerminal" />}>
                  <Route path="/ops/terminal" element={<DeviceContextWorkspacePage kind="terminal" />} />
                </Route>
                <Route element={<RouteAccess route="deviceFiles" />}>
                  <Route path="/ops/files" element={<DeviceContextWorkspacePage kind="files" />} />
                </Route>
                <Route element={<RouteAccess route="deviceTelemetry" />}>
                  <Route path="/ops/telemetry" element={<DeviceContextWorkspacePage kind="telemetry" />} />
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
                <Route element={<RouteAccess route="locations" />}>
                  <Route path="/ops/location" element={<LocationAdminPage />} />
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
                <Route element={<RouteAccess route="deviceEnrollment" />}>
                  <Route path="/settings/enrollment" element={<EnrollmentSettingsPage />} />
                </Route>
                <Route element={<RouteAccess route="loginAppearance" />}>
                  <Route path="/settings/login-appearance" element={<LoginAppearanceSettingsPage />} />
                </Route>
                <Route element={<RouteAccess route="accessSettings" />}>
                  <Route path="/settings/access" element={<AccessSettingsPage />} />
                </Route>
                <Route element={<RouteAccess route="releases" />}>
                  <Route path="/settings/releases" element={<ReleaseAdminPage />} />
                </Route>
                <Route element={<RouteAccess route="online" />}>
                  <Route path="/monitor/online" element={<OnlineUsersPage />} />
                </Route>
                <Route element={<RouteAccess route="monitor" />}>
                  <Route path="/monitor/service" element={<ServiceMonitorPage />} />
                </Route>
                <Route path="/account/settings" element={<PersonalSettingsPage />} />
                <Route path="/links/:id" element={<CustomLinkPage />} />
                <Route path="*" element={<AccessDenied />} />
              </Route>
            </Routes>
          </HashRouter>
        </SessionProvider>}
        <Toaster ariaLabel="操作通知" />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function DownloadEntry() {
  const entry = usePublicEntry();
  return <PublicDownloadPage adminPath={entry.data ?? '/admin'} />;
}
