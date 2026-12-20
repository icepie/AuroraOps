import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getDynamicRoutes, getMember } from '../api/operations';
import { ApiError } from '../api/client';
import { AccountAvatar } from '../components/AccountAvatar';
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
import { useBranding } from '../features/settings/branding';
import { AccessProvider, useAccess } from '../state/access';
import { buildAccess, type AccessRouteId, type CustomNavigation } from '../state/access-model';
import { useSession } from '../state/session';
import { useWorkspace } from '../state/workspace';
import './sidebar-collapse.css';

const desktopSidebar = '(min-width: 851px)';
function subscribeDesktop(onChange: () => void) {
  const media = window.matchMedia(desktopSidebar);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
function isDesktop() {
  return window.matchMedia(desktopSidebar).matches;
}
function isServerDesktop() {
  return false;
}

const sections = [
  { id: 'overview', title: '工作台', icon: 'overview' },
  { id: 'operations', title: '运维管理', icon: 'device' },
  { id: 'organization', title: '组织管理', icon: 'users' },
  { id: 'permission', title: '权限管理', icon: 'shield' },
  { id: 'monitor', title: '系统监控', icon: 'activity' },
  { id: 'settings', title: '系统设置', icon: 'settings' },
] as const;

const menuIconNames = [
  'out', 'folder', 'file', 'bell', 'globe', 'overview', 'menu', 'users', 'device', 'rows', 'shield', 'settings', 'signal',
  'activity', 'cpu', 'download', 'server',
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
  '/ops/hardware': 'cpu',
  '/org/user': 'users',
  '/org/dept': 'folder',
  '/org/post': 'file',
  '/permission/role': 'shield',
  '/permission/menu': 'menu',
  '/monitor/online': 'users',
  '/monitor/service': 'activity',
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
  return fallback ? <Icon name={fallback} size={15} /> : null;
}

export function WorkspaceShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const brand = useBranding();
  const { session, logout, invalidate } = useSession();
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  const [open, setOpen] = useState(false);
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktop, isServerDesktop);
  const compactSidebar = useWorkspace((state) => state.compactSidebar);
  const toggleSidebar = useWorkspace((state) => state.toggleSidebar);
  const compact = desktop && compactSidebar;
  const [folded, setFolded] = useState<Set<string>>(() => new Set());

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

  useEffect(() => setOpen(false), [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const media = window.matchMedia('(max-width: 850px)');
    const drawer = document.getElementById('admin-sidebar');
    const close = (returnFocus: boolean) => {
      setOpen(false);
      if (returnFocus) window.requestAnimationFrame(() => document.getElementById('navigation-toggle')?.focus());
    };
    document.getElementById('navigation-close')?.focus();
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(true);
      if (event.key !== 'Tab' || !drawer) return;
      const items = Array.from(drawer.querySelectorAll<HTMLElement>('a[href],button:not([disabled])')).filter(
        (item) => item.offsetParent !== null,
      );
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    const resize = () => {
      if (!media.matches) close(false);
    };
    window.addEventListener('keydown', handleKey);
    media.addEventListener('change', resize);
    return () => {
      window.removeEventListener('keydown', handleKey);
      media.removeEventListener('change', resize);
      document.body.style.overflow = priorOverflow;
    };
  }, [open]);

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

  return (
    <div className={cn('workspace', compact && 'workspace--compact-nav')}>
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
      <aside
        className={cn('admin-sidebar', open && 'admin-sidebar--open')}
        id="admin-sidebar"
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        aria-label={open ? '管理系统导航' : undefined}
      >
        <div className="admin-brand">
          {home ? (
            <Link to={home} aria-label={`${brand.name} 首页`}>
              <BrandMark size={24} src={brand.logoUrl} />
              <span>{brand.name}</span>
            </Link>
          ) : (
            <div>
              <BrandMark size={24} src={brand.logoUrl} />
              <span>{brand.name}</span>
            </div>
          )}
          <Button
            id="navigation-close"
            className="admin-drawer-close"
            size="icon"
            kind="quiet"
            aria-label="关闭导航"
            onClick={() => {
              setOpen(false);
              window.requestAnimationFrame(() => document.getElementById('navigation-toggle')?.focus());
            }}
          >
            <Icon name="close" size={16} />
          </Button>
        </div>

        <nav aria-label="管理系统导航" className="admin-navigation">
          {sections.map((section) => {
            const items = access?.navigation.filter((item) => item.section === section.id) ?? [];
            if (items.length === 0) return null;
            const expanded = compact || !folded.has(section.id);
            return (
              <div className="admin-nav-section" key={section.id}>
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
                  <Icon name={expanded ? 'down' : 'next'} size={12} />
                </button>
                <ul className="admin-nav-items" id={`admin-section-${section.id}`} hidden={!expanded}>
                  {items.map((route) => (
                    <li key={route.path}>
                      <NavLink
                        to={route.path}
                        title={compact ? route.title : undefined}
                        aria-label={compact ? route.title : undefined}
                        onClick={() => {
                          if (open) {
                            setOpen(false);
                            window.requestAnimationFrame(() => document.getElementById('workspace-main')?.focus());
                          }
                        }}
                        className={({ isActive }) => cn('admin-nav-link', isActive && 'admin-nav-active')}
                      >
                        <NavigationIcon icon={route.icon} iconData={route.iconData} fallback={pageIcons[route.path]} />
                        <span className="admin-nav-label">{route.title}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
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
                        title={compact ? item.title : undefined}
                        aria-label={compact ? item.title : undefined}
                        className={({ isActive }) => cn('admin-nav-link', isActive && 'admin-nav-active')}
                      >
                        <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />
                        <span className="admin-nav-label">{item.title}</span>
                      </NavLink>
                    ) : (
                      <a
                        className="admin-nav-link"
                        href={item.url}
                        title={compact ? item.title : undefined}
                        aria-label={compact ? item.title : undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <NavigationIcon icon={item.icon} iconData={item.iconData} fallback="out" />
                        <span className="admin-nav-label">{item.title}</span>
                        <Icon name="out" size={12} className="admin-nav-external" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </nav>

        <div className="admin-sidebar-foot">
          <span>运维管理平台</span>
          <Tooltip label={compact ? '展开侧栏' : '折叠侧栏'}>
            <Button
              className="admin-collapse-toggle"
              kind="quiet"
              size="icon"
              aria-label={compact ? '展开侧栏' : '折叠侧栏'}
              aria-expanded={!compact}
              aria-controls="admin-sidebar"
              onClick={toggleSidebar}
            >
              <Icon name={compact ? 'right' : 'left'} size={15} />
            </Button>
          </Tooltip>
        </div>
      </aside>

      {open && (
        <button
          type="button"
          tabIndex={-1}
          className="admin-nav-scrim"
          aria-label="关闭导航"
          onClick={() => {
            setOpen(false);
            window.requestAnimationFrame(() => document.getElementById('navigation-toggle')?.focus());
          }}
        />
      )}

      <div className="workspace-body" inert={open || undefined}>
        <header className="topbar">
          <div className="admin-top-left">
            <Button
              id="navigation-toggle"
              className="admin-nav-toggle"
              size="icon"
              kind="quiet"
              aria-label={open ? '关闭导航' : '打开导航'}
              aria-controls="admin-sidebar"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <Icon name="menu" size={18} />
            </Button>
            <nav className="breadcrumbs" aria-label="面包屑">
              {home ? (
                <Link className="crumb-brand" to={home}>
                  首页
                </Link>
              ) : (
                <span className="crumb-brand">{brand.name}</span>
              )}
              {activeSection && (
                <>
                  <Icon name="next" size={11} />
                  <span className="breadcrumb-section">{activeSection.title}</span>
                </>
              )}
              {location.pathname === '/account/settings' && (
                <>
                  <Icon name="next" size={11} />
                  <span aria-current="page">个人设置</span>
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
                      <Link to={activeRoute.path}>{activeRoute.title}</Link>
                      <Icon name="next" size={11} />
                      <span aria-current="page">设备详情</span>
                    </>
                  ) : (
                    <span aria-current="page">{activeRoute.title}</span>
                  )}
                </>
              )}
            </nav>
          </div>
          <div className="admin-top-actions">
            <MenuRoot>
              <Tooltip label="外观">
                <MenuTrigger asChild>
                  <Button aria-label="外观" kind="quiet" size="icon">
                    <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'} size={16} />
                  </Button>
                </MenuTrigger>
              </Tooltip>
              <MenuContent align="end">
                <MenuLabel className="menu-label">外观主题</MenuLabel>
                <MenuGroup
                  value={theme}
                  onValueChange={(value) => {
                    if (value === 'system' || value === 'light' || value === 'dark') setTheme(value);
                  }}
                >
                  <MenuRadioItem value="system">跟随系统</MenuRadioItem>
                  <MenuRadioItem value="light">浅色</MenuRadioItem>
                  <MenuRadioItem value="dark">深色</MenuRadioItem>
                </MenuGroup>
              </MenuContent>
            </MenuRoot>
            <MenuRoot>
              <MenuTrigger asChild>
                <Button kind="quiet" className="account-button" aria-label={`账户菜单：${name}`}>
                  <AccountAvatar memberID={auth.data?.member.id ?? session.id} avatar={auth.data?.member.avatar} />
                  <span className="user-name">{name}</span>
                  <Icon name="down" size={12} />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuLabel className="menu-label account-label">
                  <strong>{name}</strong>
                  {access?.isSuper && <span>超级管理员</span>}
                </MenuLabel>
                <MenuSeparator className="menu-seam" />
                <MenuItem onSelect={() => navigate('/account/settings')}>
                  <Icon name="settings" size={14} />
                  个人设置
                </MenuItem>
                <MenuItem variant="destructive" onSelect={logout}>
                  <Icon name="logout" size={14} />
                  退出登录
                </MenuItem>
              </MenuContent>
            </MenuRoot>
          </div>
        </header>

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
            <AccessProvider access={access}>
              <div className="admin-page-transition" key={location.pathname}>
                <Outlet />
              </div>
            </AccessProvider>
          )}
        </main>
      </div>
    </div>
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
