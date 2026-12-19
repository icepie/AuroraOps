import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { getMember } from '../api/operations';
import { ApiError } from '../api/client';
import { BrandMark, Button, Icon } from '../components/ui';
import { useSession } from '../state/session';

export function WorkspaceShell() {
  const location = useLocation();
  const { session, logout, invalidate } = useSession();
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

  return (
    <div className="workspace">
      <a className="skip-link" href="#workspace-main" onClick={(event) => {
        event.preventDefault();
        document.getElementById('workspace-main')?.focus();
      }}>跳转到主要内容</a>
      <aside className="sidebar">
        <Link className="brand" to="/devices"><BrandMark /><span>AuroraOps</span></Link>
        <div className="workspace-label"><Icon name="layers" size={15} /><span>运维工作区</span></div>
        <div className="sidebar-rule" />
        <p className="side-heading">运维</p>
        <nav aria-label="主要导航">
          <NavLink className={({ isActive }) => `side-link${isActive ? ' is-active' : ''}`} to="/devices">
            <Icon name="device" /> 设备目录
          </NavLink>
        </nav>
        <div className="sidebar-foot"><Icon name="shield" size={14} /> 已认证工作区</div>
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <div className="breadcrumbs"><span>运维工作区</span><Icon name="next" size={13} /><span>设备目录</span></div>
          <div className="topbar-user">
            <span className="user-avatar" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase() || '?'}</span>
            <div className="user-name"><strong>{name}</strong><span>{user.data?.roleKey === 'super' ? '管理员' : '已登录'}</span></div>
            <Button kind="quiet" onClick={logout}><Icon name="logout" size={16} /> 退出</Button>
          </div>
        </header>
        <main className="workspace-main" id="workspace-main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
