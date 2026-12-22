import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@radix-ui/react-select', async (load) => ({
  ...await load<typeof import('@radix-ui/react-select')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 1, token: 'fixture-token' }, invalidate: vi.fn() }),
}));
vi.mock('../src/api/operations', () => ({ signIn: vi.fn(), signOut: vi.fn() }));

import { expect, it, vi } from 'vitest';
import { SingleSelect } from '../src/components/patterns';
import { DeleteConfirmation, RoleEditor } from '../src/features/admin';
import { AdminDialog, areDraftsDifferent, FormActions } from '../src/features/admin/AdminDialog';
import { MenuEditor } from '../src/features/admin/MenuAdminPage';
import { PostEditor } from '../src/features/admin/related';
import type { Menu } from '../src/features/admin/data';
import { grantDiff, sameGrantSet } from '../src/features/admin/data';
import { menuDraft, menuPayload, validHttpsLink, validMenuIconFile, visibleMenus } from '../src/features/admin/menu-model';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

const item = (id: number, title: string, children?: Menu[]): Menu => ({
  id, title, name: 'item' + id, path: 'item' + id, sort: 1, type: children ? 1 : 2, remark: '', permissions: '', status: 1, children,
});

it('renders community BB dialog semantics for role/user/menu forms, with reachable close action', () => {
  const close = vi.fn();
  const html = renderToStaticMarkup(<AdminDialog title="编辑菜单" caption="只修改显示项" onClose={close} dirty wide>
    <form><label>菜单名称<input defaultValue="测试" /></label><FormActions saving={false} cancel={close} text="保存菜单" /></form>
  </AdminDialog>);
  expect(html).toContain('role="dialog"');
  expect(html).toContain('ao-bb-dialog-content');
  // Radix links its title and description IDs via a mount effect; SSR verifies the registered markup.
  expect(html).toMatch(/<h2 id="radix-[^"]+"[^>]*>编辑菜单/);
  expect(html).toMatch(/<p id="radix-[^"]+"[^>]*>只修改显示项/);
  expect(html).toContain('aria-label="关闭窗口"');
  expect(html).toMatch(/type="submit"[^>]*>保存菜单/);
  expect(close).not.toHaveBeenCalled();
  expect(areDraftsDifferent({ title: 'A' }, { title: 'B' })).toBe(true);
});

it('search returns matching menu and ancestors, but collapse still controls unfiltered lists', () => {
  const model = [item(1, '运维管理', [item(2, '硬件'), item(3, '终端')]), item(9, '组织')];
  expect(visibleMenus(model, '', new Set([1])).map(({ item: row }) => row.id)).toEqual([1, 9]);
  expect(visibleMenus(model, '终端', new Set([1])).map(({ item: row }) => row.id)).toEqual([1, 3]);
});

it('protects built-in paths, policy, status and visibility regardless of draft values', () => {
  const row = { ...item(2, '菜单管理'), builtin: true, protected: true, pid: 9, permissions: '/menu/list' };
  const draft = { ...menuDraft(row), title: ' 新名称 ', name: 'modified', path: 'different', permissions: '/other', status: 2,
    hidden: 1, frameSrc: 'https://example.com' };
  const { value } = menuPayload(row, draft);
  expect(value).toMatchObject({ id: 2, status: 1, hidden: 0, title: '新名称' });
  for (const key of ['name', 'pid', 'path', 'permissions', 'frameSrc', 'type']) expect(value).not.toHaveProperty(key);
});

it('accepts HTTPS link modes and rejects dangerous or invalid data before sending', () => {
  const base = { ...menuDraft(null, 10), title: '官网', name: 'company', path: 'company', type: 2, frameSrc: 'https://example.com/company', isFrame: 1 };
  expect(menuPayload(null, base).value).toMatchObject({ pid: 10, type: 2, frameSrc: 'https://example.com/company', isFrame: 1 });
  expect(menuPayload(null, { ...base, isFrame: 0 }).value).toMatchObject({ isFrame: 0 });
  for (const bad of ['javascript:alert(1)', '//example.com', 'http://example.com', 'https://user:pass@example.com']) {
    expect(validHttpsLink(bad)).toBe(false);
    expect(menuPayload(null, { ...base, frameSrc: bad }).value).toBeNull();
  }
  expect(menuPayload(null, { ...base, pid: 0, type: 3 }).value).toBeNull();
});

it('restricts uploaded icon file types and handles reorder-independent grant changes', () => {
  expect(validMenuIconFile({ size: 65000, type: 'image/png' })).toBe(true);
  expect(validMenuIconFile({ size: 70000, type: 'image/png' })).toBe(false);
  expect(validMenuIconFile({ size: 140, type: 'image/svg+xml' })).toBe(false);
  expect(sameGrantSet(new Set([1, 2]), new Set([2, 1]))).toBe(true);
  expect(sameGrantSet(new Set([1, 2]), new Set([2, 3]))).toBe(false);
  expect(grantDiff(new Set([1, 2, 8]), new Set([2, 3, 8, 4]))).toEqual({ added: [3, 4], removed: [1] });
});

it('renders commercial role, menu, and position dialogs with BB controls, destructive delete order, and SingleSelect hints', () => {
  const superAccess = buildAccess({ isSuper: true, permissions: ['*'], roleId: 1 }, { list: [] });
  const renderWithProviders = (ui: React.ReactNode) => {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return renderToStaticMarkup(
      <QueryClientProvider client={query}>
        <MemoryRouter>
          <AccessProvider access={superAccess}>{ui}</AccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  const roleHtml = renderWithProviders(
    <RoleEditor
      value={{ id: 0, name: '', key: '', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 10, status: 1 }}
      token="fixture"
      cancel={() => {}}
      done={() => {}}
    />,
  );
  expect(roleHtml).toContain('创建业务角色后，可在角色列表中为其分配菜单与操作权限。');
  expect(roleHtml).toContain('ao-form-grid');
  expect(roleHtml).toContain('ao-form-full-row');
  expect(roleHtml).toContain('ao-dialog-footer');

  const postHtml = renderWithProviders(
    <PostEditor
      value={{ id: 0, name: '', code: '', remark: '', sort: 10, status: 1 }}
      token="fixture"
      cancel={() => {}}
      done={() => {}}
    />,
  );
  expect(postHtml).toContain('创建组织岗位，用于标识人员职级或业务分工。');
  expect(postHtml).toContain('保存岗位');
  expect(postHtml).toContain('ao-form-full-row');

  const menuHtml = renderWithProviders(
    <MenuEditor
      target={{ value: { ...item(21, '巡检看板'), frameSrc: 'https://board.example.test/ops', isFrame: 1, builtin: false, protected: false } }}
      token="fixture"
      cancel={() => {}}
      done={() => {}}
    />,
  );
  expect(menuHtml).toContain('role="switch"');
  expect(menuHtml).toContain('部分站点禁止嵌入，遇到拦截时改用新窗口。');
  expect(menuHtml).toContain('data-icon-picker=');
  expect(menuHtml).toContain('aria-label="选择内置菜单图标"');

  const deleteHtml = renderWithProviders(
    <DeleteConfirmation kind="角色" label="值班运维" action={async () => null} cancel={() => {}} done={() => {}} />,
  );
  expect(deleteHtml).toContain('button--destructive');
  expect(deleteHtml.indexOf('>取消<')).toBeLessThan(deleteHtml.indexOf('>确认删除<'));

  const hintedSelectHtml = renderToStaticMarkup(
    <SingleSelect
      label="打开方式"
      value={1}
      options={[{ value: 0, label: '新窗口' }, { value: 1, label: '沙盒嵌入' }]}
      hint="遇到拦截时改用新窗口。"
      onValueChange={() => {}}
    />,
  );
  expect(hintedSelectHtml).toContain('aria-describedby=');
  expect(hintedSelectHtml).toContain('遇到拦截时改用新窗口。');
});
