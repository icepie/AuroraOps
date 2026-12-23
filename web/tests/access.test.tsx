import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { AccessDenied, RouteAccess, WorkspaceIndex } from '../src/app/WorkspaceShell';
import { AccessProvider } from '../src/state/access';
import { buildAccess, safeReturnTo } from '../src/state/access-model';

vi.mock('../src/api/operations', () => ({ getDynamicRoutes: vi.fn(), getMember: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));

const leaf = (name: string, path: string, options = {}) => ({ name, path, meta: { type: 2, ...options } });
const branch = (path: string, children: unknown[]) => ({ path, meta: { type: 1 }, children });
const catalog = { list: [
  branch('/dashboard', [leaf('dashboard_console', 'console')]),
  branch('/ops', [leaf('opsDevice', 'device')]),
  branch('/permission', [leaf('permission_role', 'role'), leaf('permission_menu', 'menu')]),
  branch('/org', [leaf('user', 'user')]),
] };

function renderRoute(path: string, permissions: string[], tree: unknown = catalog) {
  const access = buildAccess({ permissions }, tree);
  return renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>
    <AccessProvider access={access}><Routes>
      <Route index element={<WorkspaceIndex />} />
      <Route element={<RouteAccess route="devices" />}>
        <Route path="/devices" element={<div>DEVICE LIST CONTENT</div>} />
      </Route>
      <Route element={<RouteAccess route="devices" detail />}>
        <Route path="/devices/:id" element={<div>DEVICE DETAIL CONTENT</div>} />
      </Route>
      <Route element={<RouteAccess route="roles" />}>
        <Route path="/permission/role" element={<div>ROLE CONTENT</div>} />
      </Route>
      <Route path="*" element={<AccessDenied />} />
    </Routes></AccessProvider>
  </MemoryRouter>);
}

describe('backend-driven admin route access', () => {
  test('intersects known server menu routes and granted API operations', () => {
    const access = buildAccess({ permissions: ['GET:/opsDevice/list', 'POST:/role/edit', 'GET:/member/list'] }, catalog);
    expect(access.navigation.map((route) => route.path)).toEqual(['/dashboard', '/devices', '/org/user']);
    expect(access.can('/role/edit')).toBe(false);
    expect(access.can('/role/edit', 'POST')).toBe(true);
    expect(access.canRoute('roles')).toBe(false);
    expect(access.canDeviceDetail()).toBe(false);
    expect(access.home).toBe('/dashboard');
  });

  test('only a server-confirmed super capability activates the global wildcard', () => {
    expect(buildAccess({ permissions: ['*', '/*', 'GET:/*'] }, catalog).canRoute('roles')).toBe(false);
    expect(buildAccess({ isSuper: true, permissions: [] }, catalog).canRoute('roles')).toBe(false);
    const access = buildAccess({ isSuper: true, permissions: ['*'] }, catalog);
    expect(access.isSuper).toBe(true);
    expect(access.canRoute('branding')).toBe(true);
    expect(buildAccess({ permissions: ['POST:/site/branding'] }, catalog).canRoute('branding')).toBe(false);
    expect(access.canRoute('roles')).toBe(true);
    expect(buildAccess({ isSuper: true, permissions: ['*'] }, { list: [] }).canRoute('roles')).toBe(false);
  });

  test('preserves legacy user navigation without granting new permissions', () => {
    const legacy = { list: [branch('/org', [leaf('org_user', 'user')])] };
    expect(buildAccess({ permissions: ['GET:/member/list'] }, legacy).canRoute('users')).toBe(true);
    expect(buildAccess({ permissions: ['POST:/member/list'] }, legacy).canRoute('users')).toBe(false);
    expect(buildAccess({ permissions: ['GET:/member/list'] }, {
      list: [branch('/wrong', [leaf('org_user', 'user')])],
    }).canRoute('users')).toBe(false);
  });

  test('supports scoped policies without promoting methods or prefixes', () => {
    const access = buildAccess({ permissions: ['GET:/opsDevice/*'] }, catalog);
    expect(access.canDeviceDetail()).toBe(true);
    expect(access.can('/opsDevice/edit', 'POST')).toBe(false);
    expect(access.can('/opsDeviceGroup/option')).toBe(false);
  });

  test('ignores unregistered pages, links, redirects, bogus metadata and hidden navigation', () => {
    const tree = { list: [
      branch('/ops', [leaf('opsDevice', 'device', { isFrame: true })]),
      branch('/permission', [leaf('permission_menu', 'https://invalid.test'),
        { ...leaf('permission_role', 'role', { hidden: true }), redirect: 'https://invalid.test' }]),
      leaf('user', '/bogus/user'),
    ] };
    const access = buildAccess({ isSuper: true, permissions: ['*'] }, tree);
    expect(access.canRoute('roles')).toBe(true);
    expect(access.navigation.map((route) => route.path)).toEqual(['/ops/agent', '/ops/schedule', '/ops/wallpaper', '/ops/software', '/ops/server-files', '/settings/agent', '/settings/branding', '/settings/access', '/settings/releases', '/settings/login-appearance']);
    expect(access.canRoute('devices')).toBe(false);
    expect(access.canRoute('users')).toBe(false);
  });

  test('parses only visible HTTPS custom links from the role tree', () => {
    const link = (id: number, url: string, hidden = false) => ({
      ...leaf('custom_' + id, 'item-' + id, { title: '外部站点', frameSrc: url, isFrame: true, hidden }), id,
    });
    const access = buildAccess({ permissions: [] }, { list: [branch('/extra', [
      link(1, 'https://docs.example.test/'), link(2, 'javascript:alert(0)'),
      link(3, 'https://other.example.test/', true),
    ])] });
    expect(access.customNavigation.map(({ id }) => id)).toEqual([1]);
    expect(access.home).toBe('/links/1');
    expect(access.can('/member/list')).toBe(false);
  });

  test('denies unauthorized or unknown direct URLs before mounting protected content', () => {
    expect(renderRoute('/devices', [])).not.toContain('DEVICE LIST CONTENT');
    expect(renderRoute('/devices', [])).toContain('页面不可访问');
    expect(renderRoute('/devices', ['GET:/opsDevice/list'])).toContain('DEVICE LIST CONTENT');
    expect(renderRoute('/devices/1', ['GET:/opsDevice/list'])).not.toContain('DEVICE DETAIL CONTENT');
    expect(renderRoute('/devices/1', ['GET:/opsDevice/list', 'GET:/opsDevice/view'])).toContain('DEVICE DETAIL CONTENT');
    expect(renderRoute('/permission/role', ['GET:/role/list'], { list: [] })).not.toContain('ROLE CONTENT');
    expect(renderRoute('/external', ['GET:/role/list'])).toContain('页面不可访问');
  });

  test('empty tree has no landing or allowed pages; malformed payload fails closed', () => {
    expect(renderRoute('/', [], { list: [] })).toContain('没有可访问的管理页面');
    expect(() => buildAccess({ permissions: ['*'] }, null)).toThrow();
    expect(() => buildAccess({ permissions: ['*'] }, { list: 'bad' })).toThrow();
    expect(() => buildAccess({ permissions: ['*', null] }, catalog)).toThrow();
  });

  test('login-return accepts only explicitly registered internal destinations', () => {
    expect(safeReturnTo('/devices/42?name=alpha')).toBe('/devices/42?name=alpha');
    expect(safeReturnTo('/permission/role')).toBe('/permission/role');
    expect(safeReturnTo('//evil.invalid')).toBe('/');
    expect(safeReturnTo('/devices\\next')).toBe('/');
    expect(safeReturnTo('/devices#outside')).toBe('/');
    expect(safeReturnTo('/unknown')).toBe('/');
  });
});
