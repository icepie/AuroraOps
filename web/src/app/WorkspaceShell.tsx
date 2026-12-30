import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getDynamicRoutes, getMember } from '../api/operations';
import { ApiError } from '../api/client';
import { AccountAvatar } from '../components/AccountAvatar';
import { AppTabs } from '../components/AppTabs';
import { CommandPalette, type CommandRouteItem } from '../components/CommandPalette';
import { LockScreen, useIdleLockScreen } from '../components/LockScreen';
import { ThemeSettingsDrawer } from '../components/ThemeSettingsDrawer';
import { buildTabKey, useWorkspaceTabs } from '../state/tabs';
import {
  BrandMark,
  Button,
  cn,
  Feedback,
  Icon,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  PendingRows,
  Tooltip,
  type IconName,
} from '../components/ui';
import { PageContent, PageHeader, PageShell } from '../components/patterns';
import { CatalogIcon, resolveCatalogIcon } from '../components/icon-library';
import { useBranding } from '../features/settings/branding';
import { ChatNotificationBell } from '../features/chat/ChatNotificationBell';
import { AccessProvider, useAccess } from '../state/access';
import { buildAccess, type AccessRouteId, type CustomNavigation } from '../state/access-model';
import { DeviceRealtimeProvider } from '../state/device-realtime';
import { useSession } from '../state/session';
import { useWorkspace } from '../state/workspace';
import { LocaleSwitch } from '../i18n/LocaleSwitch';
import { SidebarRailFlyout } from './SidebarRailFlyout';
import './sidebar-collapse.css';

const desktopSidebar = '(min-width: 851px)';
function subscribeDesktop(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(desktopSidebar);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
function isDesktop() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(desktopSidebar).matches;
}
function isServerDesktop() {
  return false;
}

const sections = [
  { id: 'overview', title: '工作台', icon: 'overview' },
  { id: 'devices', title: '设备管理', icon: 'device' },
  { id: 'control', title: '远程运维', icon: 'terminal' },
  { id: 'delivery', title: '分发与策略', icon: 'download' },
  { id: 'assets', title: '资产管理', icon: 'server' },
  { id: 'organization', title: '组织与权限', icon: 'users' },
  { id: 'monitor', title: '系统监控', icon: 'activity' },
  { id: 'settings', title: '系统设置', icon: 'settings' },
] as const;

const menuIconNames = [
  'out', 'folder', 'file', 'bell', 'globe', 'overview', 'menu', 'users', 'device', 'rows', 'shield', 'settings', 'signal',
  'activity', 'cpu', 'download', 'server', 'pin', 'terminal', 'clock', 'monitor',
] as const;
type MenuIconName = (typeof menuIconNames)[number];

const namedMenuIcons: Record<string, MenuIconName> = {
  DashboardOutlined: 'overview',
  AppstoreOutlined: 'rows',
  ClusterOutlined: 'device',
  SafetyCertificateOutlined: 'shield',
  LinkOutlined: 'out',
  FolderOutlined: 'folder',
  SettingOutlined: 'settings',
  UserOutlined: 'users',
  DesktopOutlined: 'device',
  FileOutlined: 'file',
  BellOutlined: 'bell',
  GlobeOutlined: 'globe',
};

const pageIcons: Record<string, MenuIconName> = {
  '/dashboard': 'overview',
  '/devices': 'device',
  '/ops/scan': 'signal',
  '/ops/desktop': 'device',
  '/ops/terminal': 'terminal',
  '/ops/files': 'folder',
  '/ops/schedule': 'clock',
  '/ops/wallpaper': 'monitor',
  '/ops/software': 'download',
  '/ops/server-files': 'folder',
  '/ops/chat': 'bell',
  '/ops/agent': 'cpu',
  '/ops/control-settings': 'settings',
  '/ops/telemetry': 'activity',
  '/ops/hardware': 'cpu',
  '/assets/overview': 'overview',
  '/assets/ledger': 'server',
  '/assets/peripherals': 'cpu',
  '/assets/changes': 'activity',
  '/ops/location': 'pin',
  '/org/user': 'users',
  '/org/dept': 'folder',
  '/org/post': 'file',
  '/permission/role': 'shield',
  '/permission/menu': 'menu',
  '/monitor/online': 'users',
  '/monitor/service': 'activity',
  '/monitor/logs': 'file',
  '/settings/enrollment': 'shield',
  '/settings/agent': 'cpu',
  '/settings/branding': 'globe',
  '/settings/access': 'settings',
  '/settings/releases': 'download',
  '/settings/login-appearance': 'device',
};

function NavigationIcon({
  icon,
  iconData,
  fallback,
}: Pick<CustomNavigation, 'icon' | 'iconData'> & { fallback?: MenuIconName }) {
  if (iconData) {
    return <img src={iconData} alt="" width="15" height="15" className="admin-navigation-icon" />;
  }
  const mapped: IconName | undefined =
    icon && Object.prototype.hasOwnProperty.call(namedMenuIcons, icon)
      ? namedMenuIcons[icon]
      : menuIconNames.includes(icon as MenuIconName)
        ? (icon as MenuIconName)
        : undefined;
  if (mapped) return <Icon name={mapped} size={15} />;
  if (resolveCatalogIcon(icon)) return <CatalogIcon name={icon} size={15} />;
  return fallback ? <Icon name={fallback} size={15} /> : null;
}

export function WorkspaceShell() {
  const { t, i18n } = useTranslation(['nav', 'common']);
  const location = useLocation();
  const navigate = useNavigate();

  const localizeSection = useCallback(
    (id: string, fallback: string) => t(`nav:sections.${id}`, { defaultValue: fallback }),
    [t],
  );
  const localizeRoute = useCallback(
    (path: string, fallback: string) =>
      i18n.language === 'en-US' ? t(`nav:routes.${path}`, { defaultValue: fallback }) : fallback,
    [i18n.language, t],
  );
  const isAgentWorkspace = location.pathname === '/ops/agent';
  const brand = useBranding();
  const { session, logout, invalidate } = useSession();
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  const layout = useWorkspace((state) => state.layout);
  const showTabs = useWorkspace((state) => state.showTabs);
  const showAppTabs = showTabs && !isAgentWorkspace;
  const showBreadcrumbs = useWorkspace((state) => state.showBreadcrumbs);
  const locked = useWorkspace((state) => state.locked);
  const lockScreen = useWorkspace((state) => state.lockScreen);
  const unlockScreen = useWorkspace((state) => state.unlockScreen);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [drawerAnimated, setDrawerAnimated] = useState(false);
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktop, isServerDesktop);
  const compactSidebar = useWorkspace((state) => state.compactSidebar);
  const toggleSidebar = useWorkspace((state) => state.toggleSidebar);
  const effectiveLayout = desktop ? layout : 'side';
  const compact = desktop && effectiveLayout !== 'top' && compactSidebar;
  const drawerOpen = !desktop && open;
  const [folded, setFolded] = useState<Set<string>>(() => new Set());

  useIdleLockScreen(Boolean(session));

  const handleLogout = useCallback(() => {
    unlockScreen();
    logout();
  }, [logout, unlockScreen]);

  const openDrawer = useCallback(() => {
    if (desktop) return;
    setDrawerAnimated(true);
    setOpen(true);
  }, [desktop]);

  const closeDrawer = useCallback((returnFocus: 'toggle' | 'main' | 'none') => {
    setOpen(false);
    if (returnFocus === 'none') return;
    const targetId = returnFocus === 'toggle' ? 'navigation-toggle' : 'workspace-main';
    window.requestAnimationFrame(() => document.getElementById(targetId)?.focus({ preventScroll: true }));
  }, []);

  const auth = useQuery({
    queryKey: ['workspace-access', session?.id],
    queryFn: async ({ signal }) => {
      const token = session!.token;
      const [member, tree] = await Promise.all([getMember(token, signal), getDynamicRoutes(token, signal)]);
      return { member, access: buildAccess(member, tree) };
    },
    enabled: Boolean(session),
    refetchInterval: 30_000,
    retry: false,
  });

  useEffect(() => {
    if (auth.error instanceof ApiError && auth.error.code === 401) invalidate();
  }, [invalidate, auth.error]);

  const openTab = useWorkspaceTabs((state) => state.openTab);
  const setHomeTab = useWorkspaceTabs((state) => state.setHomeTab);

  useEffect(() => {
    const access = auth.data?.access;
    if (!access) return;
    if (access.home && access.home !== '/dashboard') {
      const homeRoute = access.navigation.find((r) => r.path === access.home);
      if (homeRoute) {
        setHomeTab({
          key: homeRoute.path,
          path: homeRoute.path,
          title: homeRoute.title,
          pinned: true,
        });
      }
    }
  }, [auth.data?.access, setHomeTab]);

  useEffect(() => {
    const key = buildTabKey(location.pathname, location.search);
    if (location.pathname === '/account/settings') {
      openTab({ key, path: `${location.pathname}${location.search}`, title: '个人设置', pinned: false });
      return;
    }
    const linkMatch = auth.data?.access.customNavigation.find(
      (l) => l.embed && location.pathname === `/links/${l.id}`,
    );
    if (linkMatch) {
      openTab({ key, path: `${location.pathname}${location.search}`, title: linkMatch.title, pinned: false });
      return;
    }
    if (location.pathname.startsWith('/devices/') && location.pathname.length > '/devices/'.length) {
      const idPart = location.pathname.slice('/devices/'.length);
      openTab({ key, path: `${location.pathname}${location.search}`, title: `设备详情 #${idPart}`, pinned: false });
      return;
    }
    const active = auth.data?.access.navigation.find(
      (route) => location.pathname === route.path || location.pathname.startsWith(route.path + '/'),
    );
    if (!active) return;
    const params = new URLSearchParams(location.search);
    const devId = params.get('deviceId');
    const title = devId && /^[1-9][0-9]*$/.test(devId) ? `${active.title} #${devId}` : active.title;
    openTab({
      key,
      path: `${location.pathname}${location.search}`,
      title,
      pinned: active.path === (auth.data?.access.home || '/dashboard'),
    });
  }, [auth.data?.access.customNavigation, auth.data?.access.home, auth.data?.access.navigation, location.pathname, location.search, openTab]);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (locked) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setCmdOpen((prev) => !prev);
        return;
      }
      if (key === 'b') {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        if (desktop) {
          toggleSidebar();
        } else if (open) {
          closeDrawer('toggle');
        } else {
          openDrawer();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeDrawer, desktop, locked, open, openDrawer, toggleSidebar]);

  useEffect(() => {
    if (!desktop) return;
    setOpen(false);
    setDrawerAnimated(false);
  }, [desktop]);

  useEffect(() => {
    if (!drawerOpen) return;
    const drawer = document.getElementById('admin-sidebar');
    const focusClose = () => document.getElementById('navigation-close')?.focus({ preventScroll: true });
    focusClose();
    const frame = window.requestAnimationFrame(() => {
      if (drawer && !drawer.contains(document.activeElement)) focusClose();
    });
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const getFocusable = () =>
      drawer
        ? Array.from(
            drawer.querySelectorAll<HTMLElement>(
              'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
            ),
          ).filter(
            (item) =>
              !item.closest('[hidden],[inert],[aria-hidden="true"]') &&
              item.offsetParent !== null &&
              window.getComputedStyle(item).visibility !== 'hidden',
          )
        : [];
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer('toggle');
        return;
      }
      if (event.key !== 'Tab' || !drawer) return;
      const items = getFocusable();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!drawer.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKey);
      document.body.style.overflow = priorOverflow;
    };
  }, [closeDrawer, drawerOpen]);

  if (!session) return <Navigate to="/login" state={{ returnTo: location.pathname + location.search }} replace />;

  const access = auth.isSuccess ? auth.data.access : null;
  const home = access?.home;
  const name = auth.data?.member.realName || auth.data?.member.username || session.username;
  const activeRoute = access?.navigation.find(
    (route) =>
      location.pathname === route.path ||
      location.pathname === route.serverPath ||
      (route.path === '/devices' && location.pathname.startsWith('/devices/') && access.canDeviceDetail()),
  );
  const activeSection = sections.find((section) => section.id === activeRoute?.section);
  const currentLink = access?.customNavigation.find((route) => route.embed && location.pathname === '/links/' + route.id);
  const onDetail = activeRoute?.path === '/devices' && location.pathname.startsWith('/devices/');

  const availableSections = sections
    .map((section) => ({
      ...section,
      title: localizeSection(section.id, section.title),
      items: (access?.navigation.filter((item) => item.section === section.id) ?? []).map((item) => ({
        ...item,
        title: localizeRoute(item.path, item.title),
      })),
    }))
    .filter((section) => section.items.length > 0);

  const activeSectionTitle = activeSection ? localizeSection(activeSection.id, activeSection.title) : '';
  const activeRouteTitle = activeRoute ? localizeRoute(activeRoute.path, activeRoute.title) : '';

  const mixActiveSectionId =
    activeSection?.id ?? availableSections[0]?.id ?? 'overview';

  const breadcrumbsNode = (
    <nav className="breadcrumbs" aria-label={t('nav:breadcrumbs')}>
      {home ? (
        <Link className="crumb-brand" to={home}>
          {t('nav:home')}
        </Link>
      ) : (
        <span className="crumb-brand">{brand.name}</span>
      )}
      {activeSection && (
        <>
          <Icon name="next" size={11} />
          <span className="breadcrumb-section">{activeSectionTitle}</span>
        </>
      )}
      {location.pathname === '/account/settings' && (
        <>
          <Icon name="next" size={11} />
          <span aria-current="page">{t('nav:personalSettings')}</span>
        </>
      )}
      {currentLink && (
        <>
          <Icon name="next" size={11} />
          <span aria-current="page">{currentLink.title}</span>
        </>
      )}
      {activeRoute && (
        <>
          <Icon name="next" size={11} />
          {onDetail ? (
            <>
              <Link to={activeRoute.path}>{activeRouteTitle}</Link>
              <Icon name="next" size={11} />
              <span aria-current="page">{t('nav:deviceDetail')}</span>
            </>
          ) : (
            <span aria-current="page">{activeRouteTitle}</span>
          )}
        </>
      )}
    </nav>
  );

  const topActionsNode = (
    <div className="admin-top-actions">
      <button
        type="button"
        onClick={() => setCmdOpen(true)}
        aria-label={t('nav:searchAria')}
        className="hidden h-8 cursor-pointer items-center gap-2 rounded-lg border border-border-seam/80 bg-surface-recessed/50 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-state-hover hover:text-foreground sm:inline-flex"
      >
        <Icon name="search" size={13} />
        <span>{t('nav:searchButton')}</span>
        <kbd className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-subtle-foreground">
          ⌘K
        </kbd>
      </button>
      {access?.canRoute('deviceChat') && <ChatNotificationBell />}
      <LocaleSwitch />
      <Tooltip label={t('nav:lockScreenShortcut')}>
        <Button
          aria-label={t('nav:lockScreen')}
          kind="quiet"
          size="icon"
          onClick={lockScreen}
        >
          <Icon name="shield" size={15} />
        </Button>
      </Tooltip>
      {/* Non-modal: the settings item opens a modal drawer. */}
      <MenuRoot modal={false}>
        <Tooltip label={t('nav:appearance')}>
          <MenuTrigger asChild>
            <Button aria-label={t('nav:appearance')} kind="quiet" size="icon">
              <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'} size={16} />
            </Button>
          </MenuTrigger>
        </Tooltip>
        <MenuContent align="end">
          <MenuLabel className="menu-label">{t('nav:appearanceTheme')}</MenuLabel>
          <MenuGroup
            value={theme}
            onValueChange={(value) => {
              if (value === 'system' || value === 'light' || value === 'dark') setTheme(value);
            }}
          >
            <MenuRadioItem value="system">{t('nav:themeSystem')}</MenuRadioItem>
            <MenuRadioItem value="light">{t('nav:themeLight')}</MenuRadioItem>
            <MenuRadioItem value="dark">{t('nav:themeDark')}</MenuRadioItem>
          </MenuGroup>
          <MenuSeparator className="menu-seam" />
          <MenuItem onSelect={() => setSettingsOpen(true)}>
            <Icon name="columns" size={14} />
            {t('nav:layoutAndThemeEllipsis')}
          </MenuItem>
        </MenuContent>
      </MenuRoot>
      <MenuRoot modal={false}>
        <MenuTrigger asChild>
          <Button kind="quiet" className="account-button" aria-label={t('nav:accountMenu', { name })}>
            <AccountAvatar memberID={auth.data?.member.id ?? session.id} avatar={auth.data?.member.avatar} />
            <span className="user-name">{name}</span>
            <Icon name="down" size={12} />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuLabel className="menu-label account-label">
            <strong>{name}</strong>
            {access?.isSuper && <span>{t('nav:superAdmin')}</span>}
          </MenuLabel>
          <MenuSeparator className="menu-seam" />
          <MenuItem onSelect={() => navigate('/account/settings')}>
            <Icon name="settings" size={14} />
            {t('nav:personalSettings')}
          </MenuItem>
          <MenuItem onSelect={() => setSettingsOpen(true)}>
            <Icon name="columns" size={14} />
            {t('nav:appearanceAndLayout')}
          </MenuItem>
          <MenuItem onSelect={lockScreen}>
            <Icon name="shield" size={14} />
            {t('nav:lockScreen')}
          </MenuItem>
          <MenuSeparator className="menu-seam" />
          <MenuItem variant="destructive" onSelect={handleLogout}>
            <Icon name="logout" size={14} />
            {t('nav:logout')}
          </MenuItem>
        </MenuContent>
      </MenuRoot>
    </div>
  );

  const sidebarSections =
    effectiveLayout === 'mix'
      ? availableSections.filter((s) => s.id === mixActiveSectionId)
      : availableSections;

  const isRailMode = desktop && compact;

  const railSubTabsNode = activeSection ? (
    <div className="flex min-w-0 items-center gap-3 overflow-hidden">
      <span className="shrink-0 text-xs font-medium text-muted-foreground">{activeSection.title}</span>
      <span className="h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
      <nav aria-label="当前分组子导航" className="ao-rail-subtabs no-scrollbar">
        {activeSection &&
          (availableSections.find((s) => s.id === activeSection.id)?.items ?? []).map((route) => {
            const isItemActive =
              location.pathname === route.path ||
              location.pathname === route.serverPath ||
              (route.path === '/devices' && location.pathname.startsWith('/devices/'));
            return (
              <NavLink
                key={route.path}
                to={route.path}
                aria-current={isItemActive ? 'page' : undefined}
                className="ao-rail-subtab"
              >
                {route.title}
              </NavLink>
            );
          })}
      </nav>
    </div>
  ) : null;

  const sidebarNode = (
    <aside
      className={cn('admin-sidebar', drawerOpen && 'admin-sidebar--open')}
      id="admin-sidebar"
      data-state={desktop ? undefined : drawerOpen ? 'open' : 'closed'}
      data-animated={!desktop && drawerAnimated ? 'true' : undefined}
      role={drawerOpen ? 'dialog' : undefined}
      aria-modal={drawerOpen || undefined}
      aria-label={drawerOpen ? '管理系统导航' : undefined}
      aria-hidden={!desktop && !drawerOpen ? true : undefined}
      inert={!desktop && !drawerOpen ? true : undefined}
    >
      {effectiveLayout !== 'mix' && (
        <div className="admin-brand">
          {home ? (
            <Link
              to={home}
              aria-label={`${brand.name} 首页`}
              onClick={() => {
                if (drawerOpen) closeDrawer('main');
              }}
            >
              <span data-sticker="">
                <BrandMark size={isRailMode ? 28 : 24} src={brand.logoUrl} />
              </span>
              <span>{brand.name}</span>
            </Link>
          ) : (
            <div>
              <span data-sticker="">
                <BrandMark size={isRailMode ? 28 : 24} src={brand.logoUrl} />
              </span>
              <span>{brand.name}</span>
            </div>
          )}
          <Button
            id="navigation-close"
            className="admin-drawer-close"
            size="icon"
            kind="quiet"
            aria-label="关闭导航"
            onClick={() => closeDrawer('toggle')}
          >
            <Icon name="close" size={16} />
          </Button>
        </div>
      )}

      {isRailMode ? (
        <nav aria-label="管理系统导航" className="admin-navigation a-scrollbar-subtle items-center gap-1.5 px-1.5">
          {sidebarSections.map((section) => (
            <SidebarRailFlyout
              key={section.id}
              title={section.title}
              icon={section.icon}
              active={activeSection?.id === section.id}
              items={section.items.map((route) => ({
                key: route.path,
                path: route.path,
                title: route.title,
                active:
                  location.pathname === route.path ||
                  location.pathname === route.serverPath ||
                  (route.path === '/devices' && location.pathname.startsWith('/devices/')),
                iconNode: (
                  <NavigationIcon
                    icon={route.icon}
                    iconData={route.iconData}
                    fallback={pageIcons[route.path]}
                  />
                ),
              }))}
              onNavigate={(path) => navigate(path)}
            />
          ))}
          {access?.customNavigation.length ? (
            <SidebarRailFlyout
              title="自定义菜单"
              icon="out"
              active={Boolean(currentLink)}
              items={access.customNavigation.map((item) => ({
                key: String(item.id),
                path: '/links/' + item.id,
                title: item.title,
                active: currentLink?.id === item.id,
                externalUrl: item.embed ? undefined : item.url,
                iconNode: <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />,
              }))}
              onNavigate={(path) => navigate(path)}
            />
          ) : null}
        </nav>
      ) : (
      <nav aria-label="管理系统导航" className="admin-navigation a-scrollbar-subtle a-sidebar-nav-fade">
        {sidebarSections.map((section) => {
          const expanded = compact || effectiveLayout === 'mix' || !folded.has(section.id);
          return (
            <div className="admin-nav-section" key={section.id}>
              {effectiveLayout === 'mix' ? (
                <div className="admin-nav-heading" hidden={compact}>
                  <span className="admin-nav-heading-label">
                    <span>{section.title}</span>
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  className="admin-nav-heading"
                  hidden={compact}
                  aria-expanded={expanded}
                  aria-controls={`admin-section-${section.id}`}
                  onClick={() =>
                    setFolded((current) => {
                      const next = new Set(current);
                      if (next.has(section.id)) next.delete(section.id);
                      else next.add(section.id);
                      return next;
                    })
                  }
                >
                  <span className="admin-nav-heading-label">
                    <span>{section.title}</span>
                  </span>
                  <Icon name="down" size={12} className="admin-nav-chevron" />
                </button>
              )}
              <div
                className="admin-nav-collapse"
                id={`admin-section-${section.id}`}
                data-state={expanded ? 'open' : 'closed'}
                aria-hidden={!expanded || undefined}
                inert={!expanded || undefined}
              >
                <ul className="admin-nav-items">
                  {section.items.map((route) => (
                    <li key={route.path}>
                      <NavLink
                        to={route.path}
                        data-slot="sidebar-menu-button"
                        title={compact ? route.title : undefined}
                        aria-label={compact ? route.title : undefined}
                        onClick={() => {
                          if (drawerOpen) closeDrawer('main');
                        }}
                        className={({ isActive }) => cn('admin-nav-link', isActive && 'admin-nav-active')}
                      >
                        <NavigationIcon icon={route.icon} iconData={route.iconData} fallback={pageIcons[route.path]} />
                        <span className="admin-nav-label" aria-hidden={compact || undefined}>
                          {route.title}
                        </span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}

        {access?.customNavigation.length ? (
          <div className="admin-nav-section">
            <div className="admin-nav-heading" hidden={compact}>
              <span className="admin-nav-heading-label">
                <span>自定义菜单</span>
              </span>
            </div>
            <ul className="admin-nav-items">
              {access.customNavigation.map((item) => (
                <li key={item.id} title={item.directory || undefined}>
                  {item.embed ? (
                    <NavLink
                      to={'/links/' + item.id}
                      data-slot="sidebar-menu-button"
                      title={compact ? item.title : undefined}
                      aria-label={compact ? item.title : undefined}
                      onClick={() => {
                        if (drawerOpen) closeDrawer('main');
                      }}
                      className={({ isActive }) => cn('admin-nav-link', isActive && 'admin-nav-active')}
                    >
                      <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />
                      <span className="admin-nav-label" aria-hidden={compact || undefined}>
                        {item.title}
                      </span>
                    </NavLink>
                  ) : (
                    <a
                      className="admin-nav-link"
                      data-slot="sidebar-menu-button"
                      href={item.url}
                      title={compact ? item.title : undefined}
                      aria-label={compact ? item.title : undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        if (drawerOpen) closeDrawer('main');
                      }}
                    >
                      <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />
                      <span className="admin-nav-label" aria-hidden={compact || undefined}>
                        {item.title}
                      </span>
                      <Icon name="out" size={12} className="admin-nav-external" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </nav>
      )}

      <div className="admin-sidebar-foot">
        <span
          className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground"
          aria-hidden={compact || undefined}
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
          <span>{t('common:status.healthy')}</span>
        </span>
        <Tooltip label={compact ? t('nav:expandSidebar') : t('nav:collapseSidebar')}>
          <Button
            className="admin-collapse-toggle"
            kind="quiet"
            size="icon"
            aria-label={compact ? t('nav:expandSidebar') : t('nav:collapseSidebar')}
            aria-expanded={!compact}
            aria-controls="admin-sidebar"
            onClick={toggleSidebar}
          >
            <Icon name="left" size={15} className="admin-collapse-chevron" />
          </Button>
        </Tooltip>
      </div>
    </aside>
  );

  const mainContentNode = (
    <main className="workspace-main" id="workspace-main" tabIndex={-1}>
      {auth.isPending ? (
        <div className="admin-access-state" role="status" aria-label="正在读取访问权限">
          <PendingRows label="正在读取访问权限" />
        </div>
      ) : !access ? (
        <div className="admin-access-state">
          <Feedback title="无法加载访问权限" retry={() => void auth.refetch()}>
            出于安全考虑，暂时不会显示管理页面。
          </Feedback>
        </div>
      ) : (
        <DeviceRealtimeProvider token={session.token}>
          <AccessProvider access={access}>
            <div className="admin-page-transition" key={location.pathname}>
              <Outlet />
            </div>
          </AccessProvider>
        </DeviceRealtimeProvider>
      )}
    </main>
  );

  const topBrandNode = home ? (
    <Link to={home} className="admin-top-brand" aria-label={`${brand.name} 首页`}>
      <BrandMark size={22} src={brand.logoUrl} />
      <span>{brand.name}</span>
    </Link>
  ) : (
    <div className="admin-top-brand">
      <BrandMark size={22} src={brand.logoUrl} />
      <span>{brand.name}</span>
    </div>
  );

  const horizontalNavNode = (
    <nav className="admin-top-nav no-scrollbar" aria-label="顶部导航">
      {effectiveLayout === 'top'
        ? availableSections.map((section) => {
            const isSectionActive = activeSection?.id === section.id;
            if (section.items.length === 1) {
              const only = section.items[0];
              return (
                <NavLink
                  key={section.id}
                  to={only.path}
                  data-active={isSectionActive ? 'true' : undefined}
                  className="admin-top-nav-item"
                >
                  <Icon name={section.icon} size={14} />
                  <span>{section.title}</span>
                </NavLink>
              );
            }
            return (
              <MenuRoot key={section.id}>
                <MenuTrigger asChild>
                  <button
                    type="button"
                    data-active={isSectionActive ? 'true' : undefined}
                    className="admin-top-nav-item"
                  >
                    <Icon name={section.icon} size={14} />
                    <span>{section.title}</span>
                    <Icon name="down" size={11} />
                  </button>
                </MenuTrigger>
                <MenuContent align="start">
                  {section.items.map((route) => (
                    <MenuItem key={route.path} onSelect={() => navigate(route.path)}>
                      <NavigationIcon icon={route.icon} iconData={route.iconData} fallback={pageIcons[route.path]} />
                      <span>{route.title}</span>
                    </MenuItem>
                  ))}
                </MenuContent>
              </MenuRoot>
            );
          })
        : availableSections.map((section) => {
            const isSectionActive = mixActiveSectionId === section.id;
            return (
              <button
                key={section.id}
                type="button"
                data-active={isSectionActive ? 'true' : undefined}
                onClick={() => {
                  const first = section.items[0];
                  if (first && activeSection?.id !== section.id) {
                    navigate(first.path);
                  }
                }}
                className="admin-top-nav-item"
              >
                <Icon name={section.icon} size={14} />
                <span>{section.title}</span>
              </button>
            );
          })}
      {effectiveLayout === 'top' && access?.customNavigation.length ? (
        <MenuRoot>
          <MenuTrigger asChild>
            <button type="button" className="admin-top-nav-item">
              <Icon name="out" size={14} />
              <span>自定义菜单</span>
              <Icon name="down" size={11} />
            </button>
          </MenuTrigger>
          <MenuContent align="start">
            {access.customNavigation.map((item) => (
              <MenuItem
                key={item.id}
                onSelect={() => {
                  if (item.embed) navigate('/links/' + item.id);
                  else window.open(item.url, '_blank', 'noopener,noreferrer');
                }}
              >
                <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />
                <span>{item.title}</span>
              </MenuItem>
            ))}
          </MenuContent>
        </MenuRoot>
      ) : null}
    </nav>
  );

  const isDeviceWorkspace =
    location.pathname === '/ops/desktop' ||
    location.pathname === '/ops/terminal' ||
    location.pathname === '/ops/files' ||
    location.pathname === '/ops/telemetry' ||
    location.pathname === '/ops/chat';
  const isViewportLocked = isAgentWorkspace || location.pathname === '/ops/chat';

  return (
    <>
      <div
        className={cn(
          'workspace a-paper-shell',
          compact && 'workspace--compact-nav',
          effectiveLayout === 'top' && 'workspace--top-nav',
          effectiveLayout === 'mix' && 'workspace--mix-nav',
          isViewportLocked && 'workspace--viewport-lock',
        )}
        inert={locked || undefined}
      >
        <a
          className="skip-link"
          href="#workspace-main"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById('workspace-main')?.focus();
          }}
        >
          跳转到主要内容
        </a>

        {effectiveLayout === 'mix' ? (
          <>
            <header className="topbar">
              <div className="admin-top-left">
                <Tooltip label={compact ? '展开菜单 (⌘B)' : '隐藏菜单 (⌘B)'}>
                  <Button
                    className="admin-desktop-sidebar-toggle"
                    size="icon"
                    kind="quiet"
                    aria-label={compact ? '展开侧栏' : '隐藏侧栏'}
                    aria-controls="admin-sidebar"
                    aria-expanded={!compact}
                    onClick={toggleSidebar}
                  >
                    <Icon name="menu" size={16} />
                  </Button>
                </Tooltip>
                {topBrandNode}
                {horizontalNavNode}
              </div>
              {topActionsNode}
            </header>
            <div className="workspace-mix-body">
              {sidebarNode}
              <div className="workspace-body">
                {showBreadcrumbs && <div className="admin-sub-bar">{breadcrumbsNode}</div>}
                {access && showAppTabs && !isDeviceWorkspace && <AppTabs />}
                {mainContentNode}
              </div>
            </div>
          </>
        ) : (
          <>
            {sidebarNode}
            {!desktop && (
              <button
                type="button"
                tabIndex={-1}
                className="admin-nav-scrim"
                data-state={drawerOpen ? 'open' : 'closed'}
                data-animated={drawerAnimated ? 'true' : undefined}
                aria-label="关闭导航"
                aria-hidden={!drawerOpen || undefined}
                disabled={!drawerOpen}
                inert={!drawerOpen || undefined}
                onClick={() => closeDrawer('toggle')}
              />
            )}
            <div className="workspace-body" inert={drawerOpen || undefined}>
              <header className="topbar">
                <div className="admin-top-left">
                  <Button
                    id="navigation-toggle"
                    className="admin-nav-toggle"
                    size="icon"
                    kind="quiet"
                    aria-label={drawerOpen ? '关闭导航' : '打开导航'}
                    aria-controls="admin-sidebar"
                    aria-expanded={drawerOpen}
                    onClick={() => (drawerOpen ? closeDrawer('toggle') : openDrawer())}
                  >
                    <Icon name="menu" size={18} />
                  </Button>
                  {effectiveLayout !== 'top' && (
                    <Tooltip label={compact ? '展开菜单 (⌘B)' : '隐藏菜单 (⌘B)'}>
                      <Button
                        className="admin-desktop-sidebar-toggle"
                        size="icon"
                        kind="quiet"
                        aria-label={compact ? '展开侧栏' : '隐藏侧栏'}
                        aria-controls="admin-sidebar"
                        aria-expanded={!compact}
                        onClick={toggleSidebar}
                      >
                        <Icon name="menu" size={16} />
                      </Button>
                    </Tooltip>
                  )}
                  {effectiveLayout === 'top' ? (
                    <>
                      {topBrandNode}
                      {horizontalNavNode}
                    </>
                  ) : isRailMode && railSubTabsNode ? (
                    railSubTabsNode
                  ) : (
                    showBreadcrumbs && breadcrumbsNode
                  )}
                </div>
                {topActionsNode}
              </header>

              {effectiveLayout === 'top' && showBreadcrumbs && (
                <div className="admin-sub-bar">{breadcrumbsNode}</div>
              )}
              {access && showAppTabs && !isDeviceWorkspace && <AppTabs />}
              {mainContentNode}
            </div>
          </>
        )}
      </div>

      <ThemeSettingsDrawer open={settingsOpen} onOpenChange={setSettingsOpen} />
      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        token={session.token}
        sessionId={session.id}
        canSeeDevices={Boolean(access?.canRoute('devices'))}
        canDeviceDetail={Boolean(access?.canDeviceDetail())}
        routes={availableSections.flatMap<CommandRouteItem>((sec) =>
          sec.items.map((r) => ({
            path: r.path,
            title: r.title,
            sectionTitle: sec.title,
            icon: pageIcons[r.path] ?? sec.icon,
          })),
        )}
        onOpenSettings={() => setSettingsOpen(true)}
        onLockScreen={lockScreen}
      />
      <LockScreen
        memberId={auth.data?.member.id ?? session.id}
        username={auth.data?.member.username ?? session.username}
        realName={auth.data?.member.realName ?? ''}
        avatar={auth.data?.member.avatar}
        token={session.token}
        onLogout={handleLogout}
        onSessionExpired={invalidate}
      />
    </>
  );
}

export function WorkspaceIndex() {
  const { home, customNavigation } = useAccess();
  if (home) return <Navigate to={home} replace />;
  if (customNavigation.length) {
    return (
      <div className="admin-access-state">
        <Feedback tone="info" title="请选择导航中的链接">
          链接将在新窗口打开。
        </Feedback>
      </div>
    );
  }
  return (
    <div className="admin-access-state">
      <Feedback tone="warning" title="没有可访问的管理页面">
        请联系管理员为当前角色分配菜单和访问权限。
      </Feedback>
    </div>
  );
}

export function RouteAccess({ route, detail = false }: { route: AccessRouteId; detail?: boolean }) {
  const access = useAccess();
  return access.canRoute(route) && (!detail || access.canDeviceDetail()) ? <Outlet /> : <AccessDenied />;
}

export function AccessDenied() {
  return (
    <div className="admin-access-state">
      <Feedback title="页面不可访问">该页面不存在，或当前账号没有访问权限。请从侧栏选择可用页面。</Feedback>
    </div>
  );
}

export function CustomLinkPage() {
  const { id } = useParams();
  const { customNavigation } = useAccess();
  const item = customNavigation.find((candidate) => String(candidate.id) === id && candidate.embed);
  if (!item) return <AccessDenied />;
  const sameOrigin = new URL(item.url).origin === window.location.origin;
  return (
    <PageShell>
      <PageHeader
        title={item.title}
        subtitle={
          sameOrigin
            ? '应用自身的页面不能内嵌，请使用新窗口。'
            : '若目标站点拒绝内嵌，请点击右侧按钮在新窗口打开。'
        }
        actions={
          <a
            className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="out" size={14} />
            在新窗口打开
          </a>
        }
      />
      {!sameOrigin && (
        <PageContent>
          <iframe
            src={item.url}
            title={item.title}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-forms"
            className="admin-custom-frame"
          />
        </PageContent>
      )}
    </PageShell>
  );
}
