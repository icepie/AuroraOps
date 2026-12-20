import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountEditor, DeleteConfirmation, MenuAdminPage, UserAdminPage } from '../src/features/admin';
import { DeptAdminPage, HardwarePage, PostAdminPage } from '../src/features/admin/related';
import * as api from '../src/features/admin/data';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/api/operations', () => ({ signIn: vi.fn(), signOut: vi.fn() }));
vi.mock('../src/state/session', () => ({ useSession: () => ({
  session: { id: 9, token: 'fixture-token' }, invalidate: vi.fn(),
}) }));

afterEach(() => vi.unstubAllGlobals());

const leaf = (name: string, path: string) => ({ name, path, meta: { type: 2 } });
const root = (path: string, children: unknown[]) => ({ path, meta: { type: 1 }, children });
const menus = { list: [
  root('/org', [leaf('user', 'user'), leaf('org_dept', 'dept'), leaf('org_post', 'post')]),
  root('/ops', [leaf('opsHardware', 'hardware')]),
  root('/permission', [leaf('permission_role', 'role'), leaf('permission_menu', 'menu')]),
] };
const member = { id: 9, roleId: 2, deptId: 16, username: 'fixture', realName: '示例管理员', status: 1, avatar: '', sex: 3, email: '', mobile: '', remark: '' };
const role = { id: 2, key: 'fixture-super', name: '示例角色', status: 1, dataScope: 1, customDept: '', pid: 0, remark: '', sort: 10 };
const page = <T,>(list: T[]) => ({ list, totalCount: list.length, page: 1, pageSize: 20, pageCount: 1 });

function render(ui: React.ReactNode, access: ReturnType<typeof buildAccess>, seed?: (query: QueryClient) => void) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(query);
  return renderToStaticMarkup(<QueryClientProvider client={query}><MemoryRouter>
    <AccessProvider access={access}>{ui}</AccessProvider>
  </MemoryRouter></QueryClientProvider>);
}

function requestFixture() {
  vi.stubGlobal('window', { location: { href: 'https://fixture.test/#/org/user' } });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ code: 0, data: null }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

it('wires real user filters and mutation selectors; never forwards a blank filter', async () => {
  const fetch = requestFixture();
  await api.accounts({ token: 'fixture-token' }, 2, { username: '  col  ', roleId: 4, deptId: 7 });
  await api.accounts({ token: 'fixture-token' }, 1, { username: '', roleId: 0, deptId: 0 });
  await api.saveAccount('fixture-token', { ...member, id: 22, roleId: 4 }, '');
  await api.deleteAccount('fixture-token', 22);
  await api.deleteRole('fixture-token', 4);
  const [filtered, normal, save, delMember, delRole] = fetch.mock.calls;
  expect(String(filtered[0])).toBe('https://fixture.test/admin/member/list?page=2&pageSize=20&username=col&roleId=4&deptId=7');
  expect(String(normal[0])).toBe('https://fixture.test/admin/member/list?page=1&pageSize=20');
  expect(String(save[0])).toBe('https://fixture.test/admin/member/edit');
  expect(JSON.parse(String(save[1]?.body))).toMatchObject({ id: 22, roleId: 4, password: '' });
  expect(String(delMember[0])).toBe('https://fixture.test/admin/member/delete');
  expect(delMember[1]).toMatchObject({ method: 'POST', body: '{"id":22}' });
  expect(String(delRole[0])).toBe('https://fixture.test/admin/role/delete');
  expect(delRole[1]).toMatchObject({ method: 'POST', body: '{"id":4}' });
});

it('preserves imported full-row menu metadata when editing display settings', async () => {
  const fetch = requestFixture();
  const menu = { id: 15, title: '原菜单', name: 'user', path: 'user', type: 2, status: 1, sort: 10,
    remark: '', component: '/org/user/user', pid: 3, permissions: 'GET:/member/list', tree: 'tr_3 ', children: [] };
  await api.saveMenu('fixture-token', menu, { title: ' 用户管理 ', sort: 20, remark: '显示设置', status: 1 });
  expect(String(fetch.mock.calls[0][0])).toBe('https://fixture.test/admin/menu/edit');
  const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(payload).toMatchObject({ id: 15, title: '用户管理', sort: 20, component: '/org/user/user', permissions: 'GET:/member/list', pid: 3, tree: 'tr_3 ' });
  expect(payload).not.toHaveProperty('children');
  expect(menu.title).toBe('原菜单');
});

it('uses real department, post and hardware endpoints with existing pagination conventions', async () => {
  const fetch = requestFixture();
  await api.deptRecords({ token: 'fixture-token' });
  await api.postRecords({ token: 'fixture-token' }, 3);
  await api.hardwareRecords({ token: 'fixture-token' }, 2, ' Ryzen ');
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname + new URL(String(url)).search)).toEqual([
    '/admin/dept/list', '/admin/post/list?page=3&pageSize=20', '/admin/opsHardware/overview?page=2&pageSize=20&name=Ryzen',
  ]);
});

it('lists at most authorized adjacent routes and handles cyclic imported department metadata', () => {
  const access = buildAccess({ permissions: ['GET:/dept/list', 'POST:/post/list', 'GET:/opsHardware/overview'] }, menus);
  expect(access.navigation.map((route) => route.path)).toEqual(['/org/dept', '/ops/hardware']);
  const item = { code: '', type: '', leader: '', phone: '', email: '', level: 1, tree: '', sort: 10, status: 1 };
  const rows = api.departmentRows([
    { ...item, id: 1, pid: 0, name: '根' }, { ...item, id: 2, pid: 1, name: '子' },
    { ...item, id: 3, pid: 4, name: '环 A' }, { ...item, id: 4, pid: 3, name: '环 B' },
  ]);
  expect(rows.map(({ row, depth, orphan }) => [row.id, depth, orphan])).toEqual([
    [1, 0, false], [2, 1, false], [3, 0, true], [4, 1, true],
  ]);
});

it('SSR fixture exposes read-only users and does not show controls to a scoped non-super account', () => {
  const access = buildAccess({ permissions: ['/member/list', '/role/list', 'POST:/member/edit', 'POST:/member/delete'] }, menus);
  const html = render(<UserAdminPage />, access, (q) => {
    q.setQueryData(['admin-account-list', 9, 1, { username: '', roleId: 0, deptId: 0 }], page([member]));
    q.setQueryData(['admin-account-roles', 9], [role]);
  });
  expect(html).toContain('示例管理员');
  expect(html).toContain('示例角色');
  expect(html).toContain('下一页');
  expect(html).not.toContain('新建用户');
  expect(html).not.toContain('>删除<');
  expect(html).not.toContain('>编辑<');
});

it('SSR form fixture protects own role and status, and delete requires a distinct confirmed state', () => {
  const access = buildAccess({ isSuper: true, permissions: ['*'], roleId: 2 }, menus);
  const html = render(<AccountEditor value={member} token="fixture-token" self roles={[role]}
    cancel={() => {}} done={() => {}} />, access);
  expect(html).toMatch(/<label id="([^"]+)-label" for="\1"[^>]*>角色<\/label><button[^>]*role="combobox"[^>]*aria-required="true"[^>]*disabled=""[^>]*id="\1" aria-labelledby="\1-label"/);
  expect(html).toMatch(/<label id="([^"]+)-label" for="\1"[^>]*>状态<\/label><button[^>]*role="combobox"[^>]*disabled=""[^>]*id="\1" aria-labelledby="\1-label"/);
  expect(html).not.toMatch(/<select(?![^>]*aria-hidden="true")/);
  expect(html).toContain('新密码（留空则不改）');
  const action = vi.fn();
  const confirmation = render(<DeleteConfirmation kind="角色" label="示例角色" action={action} cancel={() => {}} done={() => {}} />, access);
  expect(confirmation).toContain('确认删除');
  expect(confirmation).toContain('服务端会拒绝删除');
  expect(action).not.toHaveBeenCalled();
  expect(api.adminCapabilities(access, 2).writeGrants).toBe(false);
  expect(api.adminCapabilities(access, 3).writeGrants).toBe(true);
});

it('does not expose scoped writes in menu or unrelated adjacent pages', () => {
  const access = buildAccess({ permissions: ['GET:/menu/list', 'POST:/menu/edit'] }, menus);
  const html = render(<><MenuAdminPage /><DeptAdminPage /><PostAdminPage /><HardwarePage /></>, access);
  expect(html.match(/没有访问权限/g)).toHaveLength(3);
  expect(html).not.toContain('新建根部门');
  expect(html).not.toContain('新建岗位');
  expect(api.adminCapabilities(access).editMenu).toBe(false);
});
