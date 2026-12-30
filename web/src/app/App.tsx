import { Component, Suspense, lazy, useLayoutEffect, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import '../i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { LoginPage } from '../features/login/LoginPage';
import { SessionProvider } from '../state/session';
import { Button, Feedback, PanelLoadingSkeleton, Toaster, TooltipProvider } from '../components/ui';
import { useWorkspace } from '../state/workspace';
import { AccessDenied, CustomLinkPage, RouteAccess, WorkspaceIndex, WorkspaceShell } from './WorkspaceShell';
import { BrandingDocument } from '../features/settings/branding';

const CHUNK_RELOAD_KEY = 'auroraops.chunk-reload';

function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      const mod = await loader();
      try {
        window.sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      } catch {
        /* ignore */
      }
      return mod;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isChunkError =
        /dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to fetch/i.test(
          msg,
        );
      if (isChunkError && typeof window !== 'undefined') {
        try {
          if (!window.sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
            window.sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
            window.location.reload();
            return new Promise<{ default: T }>(() => {});
          }
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  });
}

class RouteErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : '页面渲染异常',
    };
  }

  componentDidCatch(_error: unknown, _info: ErrorInfo) {
    /* surfaced via fallback UI */
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center p-6">
          <div className="w-full max-w-md">
            <Feedback title="页面加载异常或版本已更新">
              <p className="mb-3 text-xs text-muted-foreground">
                {this.state.message || '请刷新页面以获取最新前端资源。'}
              </p>
              <Button
                kind="primary"
                onClick={() => {
                  try {
                    window.sessionStorage.removeItem(CHUNK_RELOAD_KEY);
                  } catch {
                    /* ignore */
                  }
                  window.location.reload();
                }}
              >
                刷新页面
              </Button>
            </Feedback>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const DashboardPage = lazyWithRetry(() =>
  import('../features/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const DevicesPage = lazyWithRetry(() =>
  import('../features/devices/DevicesPage').then((m) => ({ default: m.DevicesPage })),
);
const DeviceDetails = lazyWithRetry(() =>
  import('../features/devices/DeviceDetails').then((m) => ({ default: m.DeviceDetails })),
);
const DeviceContextWorkspacePage = lazyWithRetry(() =>
  import('../features/devices/DeviceContextPages').then((m) => ({ default: m.DeviceContextWorkspacePage })),
);
const DeviceScanPage = lazyWithRetry(() =>
  import('../features/devices/DeviceScanPage').then((m) => ({ default: m.DeviceScanPage })),
);
const BatchOperationsPage = lazyWithRetry(() =>
  import('../features/devices/BatchOperationsPage').then((m) => ({ default: m.BatchOperationsPage })),
);
const ScheduledTasksPage = lazyWithRetry(() =>
  import('../features/devices/ScheduledTasksPage').then((m) => ({ default: m.ScheduledTasksPage })),
);
const WallpaperSettingsPage = lazyWithRetry(() =>
  import('../features/devices/WallpaperSettingsPage').then((m) => ({ default: m.WallpaperSettingsPage })),
);
const SoftwareDeployPage = lazyWithRetry(() =>
  import('../features/software/SoftwareDeployPage').then((m) => ({ default: m.SoftwareDeployPage })),
);
const ServerFilesPage = lazyWithRetry(() =>
  import('../features/serverfiles/ServerFilesPage').then((m) => ({ default: m.ServerFilesPage })),
);
const ChatWorkspacePage = lazyWithRetry(() =>
  import('../features/chat/ChatWorkspacePage').then((m) => ({ default: m.ChatWorkspacePage })),
);
const AgentWorkspacePage = lazyWithRetry(() =>
  import('../features/agent/AgentWorkspacePage').then((m) => ({ default: m.AgentWorkspacePage })),
);
const AgentSettingsPage = lazyWithRetry(() =>
  import('../features/settings/agent-settings-page').then((m) => ({ default: m.AgentSettingsPage })),
);
const DeviceControlSettingsPage = lazyWithRetry(() =>
  import('../features/devices/DeviceControlSettingsPage').then((m) => ({
    default: m.DeviceControlSettingsPage,
  })),
);
const EnrollmentSettingsPage = lazyWithRetry(() =>
  import('../features/enrollment/EnrollmentSettingsPage').then((m) => ({ default: m.EnrollmentSettingsPage })),
);
const LoginAppearanceSettingsPage = lazyWithRetry(() =>
  import('../features/settings/login-appearance-settings-page').then((m) => ({ default: m.LoginAppearanceSettingsPage })),
);
const BrandingSettingsPage = lazyWithRetry(() =>
  import('../features/settings/branding-settings-page').then((m) => ({ default: m.BrandingSettingsPage })),
);
const AccessSettingsPage = lazyWithRetry(() =>
  import('../features/settings/access-settings-page').then((m) => ({ default: m.AccessSettingsPage })),
);
const DeptAdminPage = lazyWithRetry(() =>
  import('../features/admin/related').then((m) => ({ default: m.DeptAdminPage })),
);
const AssetOverviewPage = lazyWithRetry(() =>
  import('../features/assets/AssetOverviewPage').then((m) => ({
    default: m.AssetOverviewPage,
  })),
);
const AssetLedgerPage = lazyWithRetry(() =>
  import('../features/assets/AssetLedgerPage').then((m) => ({
    default: m.AssetLedgerPage,
  })),
);
const AssetPeripheralsPage = lazyWithRetry(() =>
  import('../features/assets/AssetPeripheralsPage').then((m) => ({
    default: m.AssetPeripheralsPage,
  })),
);
const AssetChangesPage = lazyWithRetry(() =>
  import('../features/assets/AssetChangesPage').then((m) => ({
    default: m.AssetChangesPage,
  })),
);
const PostAdminPage = lazyWithRetry(() =>
  import('../features/admin/related').then((m) => ({ default: m.PostAdminPage })),
);
const UserAdminPage = lazyWithRetry(() =>
  import('../features/admin').then((m) => ({ default: m.UserAdminPage })),
);
const RoleAdminPage = lazyWithRetry(() =>
  import('../features/admin').then((m) => ({ default: m.RoleAdminPage })),
);
const MenuAdminPage = lazyWithRetry(() =>
  import('../features/admin').then((m) => ({ default: m.MenuAdminPage })),
);
const LocationAdminPage = lazyWithRetry(() =>
  import('../features/locations/LocationAdminPage').then((m) => ({ default: m.LocationAdminPage })),
);
const ReleaseAdminPage = lazyWithRetry(() =>
  import('../features/releases/release-admin-page').then((m) => ({ default: m.ReleaseAdminPage })),
);
const OnlineUsersPage = lazyWithRetry(() =>
  import('../features/monitor').then((m) => ({ default: m.OnlineUsersPage })),
);
const ServiceMonitorPage = lazyWithRetry(() =>
  import('../features/monitor').then((m) => ({ default: m.ServiceMonitorPage })),
);
const AuditLogsPage = lazyWithRetry(() =>
  import('../features/monitor/AuditLogsPage').then((m) => ({ default: m.AuditLogsPage })),
);
const PersonalSettingsPage = lazyWithRetry(() =>
  import('../features/profile/personal-settings-page').then((m) => ({ default: m.PersonalSettingsPage })),
);
const DownloadEntry = lazyWithRetry(() =>
  Promise.all([
    import('../features/settings/access-settings-page'),
    import('../features/releases/public-download-page'),
  ]).then(([{ usePublicEntry }, { PublicDownloadPage }]) => ({
    default: function DownloadEntryInner() {
      const entry = usePublicEntry();
      return <PublicDownloadPage adminPath={entry.data ?? '/admin'} />;
    },
  })),
);

function LegacyHardwareRedirect() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  if (tab === 'components') return <Navigate to="/assets/peripherals" replace />;
  if (tab === 'changes') return <Navigate to="/assets/changes" replace />;
  if (tab === 'manual') return <Navigate to="/assets/ledger?kind=standalone" replace />;
  if (tab === 'overview') return <Navigate to="/assets/overview" replace />;
  return <Navigate to="/assets/ledger" replace />;
}

function RouteFallback() {
  return (
    <div className="mx-auto w-full max-w-7xl p-4 sm:p-6">
      <PanelLoadingSkeleton variant="page" label="正在加载页面…" />
    </div>
  );
}

const query = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 20_000, retry: false, refetchIntervalInBackground: false },
  },
});

export function App() {
  const theme = useWorkspace((state) => state.theme);
  const accent = useWorkspace((state) => state.accent);
  const sidebarTone = useWorkspace((state) => state.sidebarTone);
  const sidebarWidth = useWorkspace((state) => state.sidebarWidth);
  const compactRows = useWorkspace((state) => state.compactRows);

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

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (accent === 'aurora') delete root.dataset.accent;
    else root.dataset.accent = accent;

    if (sidebarTone === 'auto') delete root.dataset.sidebarTone;
    else root.dataset.sidebarTone = sidebarTone;

    if (sidebarWidth === 'standard') delete root.dataset.sidebarWidth;
    else root.dataset.sidebarWidth = sidebarWidth;

    if (compactRows) root.dataset.density = 'compact';
    else delete root.dataset.density;
  }, [accent, sidebarTone, sidebarWidth, compactRows]);
  return (
    <QueryClientProvider client={query}>
      <BrandingDocument />
      <TooltipProvider>
        {window.location.pathname === "/" ? (
          <RouteErrorBoundary>
            <Suspense fallback={<RouteFallback />}>
              <DownloadEntry />
            </Suspense>
          </RouteErrorBoundary>
        ) : <SessionProvider>
          <HashRouter>
            <RouteErrorBoundary>
              <Suspense fallback={<RouteFallback />}>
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
                  <Route path="/devices/:id/:module" element={<DeviceDetails />} />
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
                <Route element={<RouteAccess route="deviceBatch" />}>
                  <Route path="/ops/batch" element={<BatchOperationsPage />} />
                </Route>
                <Route element={<RouteAccess route="deviceSchedule" />}>
                  <Route path="/ops/schedule" element={<ScheduledTasksPage />} />
                </Route>
                <Route element={<RouteAccess route="deviceWallpaper" />}>
                  <Route path="/ops/wallpaper" element={<WallpaperSettingsPage />} />
                </Route>
                <Route element={<RouteAccess route="deviceSoftware" />}>
                  <Route path="/ops/software" element={<SoftwareDeployPage />} />
                </Route>
                <Route element={<RouteAccess route="serverFiles" />}>
                  <Route path="/ops/server-files" element={<ServerFilesPage />} />
                </Route>
                <Route element={<RouteAccess route="deviceChat" />}>
                  <Route path="/ops/chat" element={<ChatWorkspacePage />} />
                </Route>
                <Route element={<RouteAccess route="opsAgent" />}>
                  <Route path="/ops/agent" element={<AgentWorkspacePage />} />
                </Route>
                <Route element={<RouteAccess route="deviceControlSettings" />}>
                  <Route path="/ops/control-settings" element={<DeviceControlSettingsPage />} />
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
                  <Route path="/ops/hardware" element={<LegacyHardwareRedirect />} />
                </Route>
                <Route element={<RouteAccess route="assetOverview" />}>
                  <Route path="/assets/overview" element={<AssetOverviewPage />} />
                </Route>
                <Route element={<RouteAccess route="assetLedger" />}>
                  <Route path="/assets/ledger" element={<AssetLedgerPage />} />
                </Route>
                <Route element={<RouteAccess route="assetPeripherals" />}>
                  <Route path="/assets/peripherals" element={<AssetPeripheralsPage />} />
                </Route>
                <Route element={<RouteAccess route="assetChanges" />}>
                  <Route path="/assets/changes" element={<AssetChangesPage />} />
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
                <Route element={<RouteAccess route="agentSettings" />}>
                  <Route path="/settings/agent" element={<AgentSettingsPage />} />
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
                <Route element={<RouteAccess route="monitorLogs" />}>
                  <Route path="/monitor/logs" element={<AuditLogsPage />} />
                </Route>
                <Route path="/account/settings" element={<PersonalSettingsPage />} />
                <Route path="/links/:id" element={<CustomLinkPage />} />
                <Route path="*" element={<AccessDenied />} />
              </Route>
              </Routes>
              </Suspense>
            </RouteErrorBoundary>
          </HashRouter>
        </SessionProvider>}
        <Toaster ariaLabel="操作通知" />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
