import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStatusDialog, UserAdminPage } from '../src/features/admin';
import { accounts, mayToggleAccountStatus, setAccountStatus, type Account } from '../src/features/admin/data';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({ useSession: () => ({ session: { id: 1, token: 'fixture' }, invalidate: vi.fn() }) }));
vi.mock('../src/api/operations', () => ({}));
afterEach(() => vi.unstubAllGlobals());

const self: Account = {
  id: 1, username: 'admin-fixture', realName: '管理员', roleId: 1, deptId: 0, status: 1,
  avatar: '', sex: 3, email: 'admin@example.test', mobile: '5550001', remark: '',
};
const other: Account = { ...self, id: 2, username: 'operator-fixture', realName: '值班员', status: 2, email: 'operator@example.test' };
const makeAccess = (isSuper: boolean, permissions: string[]) => buildAccess({ isSuper, permissions }, { list: [] });

function markup(children: React.ReactNode, superUser: boolean) {
  const query = new QueryClient();
  query.setQueryData(['admin-account-list', 1, 1, { username: '', roleId: 0, deptId: 0 }], {
    list: [self, other], page: 1, pageSize: 20, pageCount: 1, totalCount: 2,
  });
  return renderToStaticMarkup(<QueryClientProvider client={query}><MemoryRouter>
    <AccessProvider access={makeAccess(superUser, superUser ? ['*'] : ['GET:/member/list', 'POST:/member/status'])}>{children}</AccessProvider>
  </MemoryRouter></QueryClientProvider>);
}

it('uses server filters and page size, and only updates the account status fields', async () => {
  vi.stubGlobal('window', { location: { href: 'https://fixture.test/admin/#/org/user' } });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ code: 0, data: null }));
  vi.stubGlobal('fetch', fetch);
  await accounts({ token: 'fixture' }, 3, { username: ' ', roleId: 2, deptId: 3, status: 2, email: ' example.test ', mobile: ' 555 ' }, 50);
  await setAccountStatus('fixture', 12, 1);
  expect(String(fetch.mock.calls[0][0])).toBe('https://fixture.test/admin/member/list?page=3&pageSize=50&roleId=2&deptId=3&status=2&email=example.test&mobile=555');
  expect(String(fetch.mock.calls[1][0])).toBe('https://fixture.test/admin/member/status');
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'POST', body: '{"id":12,"status":1}' });
});

it('does not enable non-super, self, or malformed status actions', () => {
  const admin = makeAccess(true, ['*']);
  expect(mayToggleAccountStatus(admin, 1, other)).toBe(true);
  expect(mayToggleAccountStatus(admin, 1, self)).toBe(false);
  expect(mayToggleAccountStatus(admin, 1, { id: 3, status: 7 })).toBe(false);
  expect(mayToggleAccountStatus(makeAccess(false, ['GET:/member/list', 'POST:/member/status']), 1, other)).toBe(false);
});

it('renders contacts, filters and pageable data; scoped readers do not render status controls', () => {
  const readonly = markup(<UserAdminPage />, false);
  expect(readonly).toContain('operator@example.test');
  expect(readonly).toContain('手机号');
  expect(readonly).toContain('账号状态');
  expect(readonly).toContain('每页条数');
  expect(readonly).not.toMatch(/button[^>]+>启用<\/button>/);
  const admin = markup(<UserAdminPage />, true);
  expect(admin).toMatch(/button[^>]+>启用<\/button>/);
  expect(admin).not.toMatch(/button[^>]+>停用<\/button>/);
  expect(admin).toContain('当前账号');
});

it('status confirmation names the target and does not send changes on render', () => {
  const done = vi.fn();
  const html = markup(<AccountStatusDialog member={other} token="fixture" cancel={() => {}} done={done} />, true);
  expect(html).toContain('启用用户：operator-fixture');
  expect(html).toContain('确认启用');
  expect(html).toContain('data-dialog-focus');
  expect(done).not.toHaveBeenCalled();
});
