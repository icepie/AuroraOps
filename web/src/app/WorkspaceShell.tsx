import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { getMember } from '../api/operations';
import { ApiError } from '../api/client';
import { BrandMark, Button, cn, Icon, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuRadioItem, MenuRoot, MenuSeparator, MenuTrigger, Tooltip } from '../components/ui';
import { useSession } from '../state/session';
import { useWorkspace } from '../state/workspace';

export function WorkspaceShell() {
  const location = useLocation();
  const { session, logout, invalidate } = useSession();
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  const user = useQuery({
    queryKey: ['member', session?.id],
    queryFn: ({ signal }) => getMember(session!.token, signal),
    enabled: Boolean(session),
    retry: false,
  });
  useEffect(() => {
    if (user.error instanceof ApiError && user.error.code === 401) invalidate();
  }, [invalidate, user.error]);

  if (!session) return <Navigate to="/login" state={{ returnTo: location.pathname + location.search }} replace />;
  const name = user.data?.realName || user.data?.username || session.username;
  const onDetail = location.pathname.startsWith('/devices/');

  return (
    <div className="workspace">
      <a className="skip-link" href="#workspace-main" onClick={(event) => {
        event.preventDefault();
        document.getElementById('workspace-main')?.focus();
      }}>跳转到主要内容</a>
      <aside className="rail">
        <div className="rail-top">
          <Tooltip label="AuroraOps" side="right"><Link aria-label="AuroraOps 首页" className="rail-brand" to="/devices"><BrandMark /></Link></Tooltip>
          <nav aria-label="主要导航">
            <Tooltip label="设备目录" side="right">
              <NavLink className={({ isActive }) => cn('rail-action', isActive && 'rail-active')} to="/devices" aria-label="设备目录"><Icon name="device" size={19} /></NavLink>
            </Tooltip>
          </nav>
        </div>
        <div className="rail-bottom">
          <MenuRoot>
            <MenuTrigger asChild><Button aria-label="外观" title="外观" kind="quiet" size="icon" className="rail-action"><Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'} size={18} /></Button></MenuTrigger>
            <MenuContent side="right" align="end">
              <MenuLabel className="menu-label">外观</MenuLabel>
              <MenuGroup value={theme} onValueChange={(value) => {
                if (value === 'system' || value === 'light' || value === 'dark') setTheme(value);
              }}>
                <MenuRadioItem value="system">跟随系统</MenuRadioItem>
                <MenuRadioItem value="light">浅色</MenuRadioItem>
                <MenuRadioItem value="dark">深色</MenuRadioItem>
              </MenuGroup>
            </MenuContent>
          </MenuRoot>
        </div>
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <div className="breadcrumbs">
            <Link className="crumb-brand" to="/devices">AuroraOps</Link>
            <Icon name="next" size={12} />
            {onDetail ? <><Link to="/devices">设备目录</Link><Icon name="next" size={12} /><span>详情</span></> : <span>设备目录</span>}
          </div>
          <MenuRoot>
            <MenuTrigger asChild>
              <Button kind="quiet" className="account-button" aria-label={`账户菜单：${name}`}>
                <span className="user-avatar" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase() || '?'}</span>
                <span className="user-name">{name}</span><Icon name="down" size={13} />
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuLabel className="menu-label account-label"><strong>{name}</strong>{user.data?.roleKey === 'super' && <span>管理员</span>}</MenuLabel>
              <MenuSeparator className="menu-seam" />
              <MenuItem onSelect={logout}>退出登录</MenuItem>
            </MenuContent>
          </MenuRoot>
        </header>
        <main className="workspace-main" id="workspace-main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
