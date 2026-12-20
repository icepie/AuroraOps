import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...(await load<typeof import('@radix-ui/react-dialog')>()),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@radix-ui/react-select', async (load) => ({
  ...(await load<typeof import('@radix-ui/react-select')>()),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 1, token: 'fixture-token' }, invalidate: vi.fn() }),
}));
vi.mock('../src/api/operations', () => ({ signIn: vi.fn(), signOut: vi.fn() }));

import { SingleSelect } from '../src/components/patterns';
import { SelectContent, SelectItem, SelectTrigger, SelectValue, Select } from '../src/components/bb/select';
import { AccountEditor, RoleEditor, UserAdminPage } from '../src/features/admin';
import { MenuAdminPage, MenuEditor } from '../src/features/admin/MenuAdminPage';
import { DeptEditor, PostEditor } from '../src/features/admin/related';
import type { Account, Department, DeptRecord, Menu, PostRecord, Role } from '../src/features/admin/data';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

const superAccess = buildAccess({ isSuper: true, permissions: ['*'], roleId: 1 }, { list: [] });

function renderAdmin(ui: React.ReactNode, seed?: (query: QueryClient) => void) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(query);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter>
        <AccessProvider access={superAccess}>{ui}</AccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function expectNoVisibleNativeSelect(html: string) {
  expect(html).not.toMatch(/<select(?![^>]*aria-hidden="true")/);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expectLabeledCombobox(
  html: string,
  label: string,
  opts?: {
    text?: string;
    disabled?: boolean;
    required?: boolean;
    placeholder?: boolean;
  },
) {
  const re = new RegExp(
    `<label id="([^"]+)-label" for="\\1"[^>]*>${escapeRegExp(label)}<\\/label>(<button[^>]*id="\\1"[^>]*>[\\s\\S]*?<\\/button>)`,
  );
  const match = html.match(re);
  expect(match, `expected labeled combobox for "${label}"`).not.toBeNull();
  const buttonHtml = match![2];
  expect(buttonHtml).toContain('role="combobox"');
  expect(buttonHtml).toContain(`aria-labelledby="${match![1]}-label"`);
  if (opts?.text) expect(buttonHtml).toContain(opts.text);
  if (opts?.disabled === true) {
    expect(buttonHtml).toContain('disabled=""');
    expect(buttonHtml).toContain('data-disabled=""');
  } else if (opts?.disabled === false) {
    expect(buttonHtml).not.toContain('disabled=""');
    expect(buttonHtml).not.toContain('data-disabled=""');
  }
  if (opts?.required) expect(buttonHtml).toContain('aria-required="true"');
  if (opts?.placeholder === true) expect(buttonHtml).toContain('data-placeholder=""');
  if (opts?.placeholder === false) expect(buttonHtml).not.toContain('data-placeholder=""');
}

describe('SingleSelect wrapper and BB Select theming/layering', () => {
  it('wires accessible labels, typed values, placeholders, disabled state, and compact inline layout', () => {
    const html = renderToStaticMarkup(
      <>
        <SingleSelect
          label="状态"
          value={1}
          options={[
            { value: 1, label: '启用' },
            { value: 2, label: '停用' },
          ]}
          onValueChange={() => {}}
        />
        <SingleSelect
          label="角色"
          value={undefined}
          placeholder="选择角色"
          required
          options={[{ value: 5, label: '运维员' }]}
          onValueChange={() => {}}
        />
        <SingleSelect
          label="只读项"
          value={2}
          disabled
          options={[{ value: 2, label: '停用' }]}
          onValueChange={() => {}}
        />
        <SingleSelect
          label="每页条数"
          layout="inline"
          size="compact"
          value={20}
          options={[
            { value: 10, label: '10' },
            { value: 20, label: '20' },
          ]}
          onValueChange={() => {}}
        />
      </>,
    );

    expectNoVisibleNativeSelect(html);
    expectLabeledCombobox(html, '状态', { text: '启用', disabled: false, placeholder: false });
    expectLabeledCombobox(html, '角色', { text: '选择角色', required: true, placeholder: true });
    expectLabeledCombobox(html, '只读项', { text: '停用', disabled: true, placeholder: false });
    expectLabeledCombobox(html, '每页条数', { text: '20', disabled: false });
    expect(html).toContain('ao-select-field');
    expect(html).toContain('ao-select-inline');
    expect(html).toContain('bg-card');
    expect(html).toContain('border-border');
    expect(html).toContain('max-md:pointer-coarse:h-10');
  });

  it('uses overlay z-index above AdminDialog and semantic popover tokens in SelectContent', () => {
    const openHtml = renderToStaticMarkup(
      <Select open value="1" onValueChange={() => {}}>
        <SelectTrigger aria-label="状态">
          <SelectValue>启用</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="1">启用</SelectItem>
          <SelectItem value="2">停用</SelectItem>
        </SelectContent>
      </Select>,
    );

    expect(openHtml).toContain('z-[70]');
    expect(openHtml).toContain('bg-popover');
    expect(openHtml).toContain('text-popover-foreground');
    expect(openHtml).toContain('border-border');
    expect(openHtml).toContain('max-w-[calc(100vw-1rem)]');
  });
});

describe('Admin pages & dialogs custom single-select controls', () => {
  const roles: Role[] = [
    { id: 1, key: 'super', name: '超级管理员', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 1, status: 1 },
    { id: 2, key: 'ops', name: '值班运维', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 2, status: 1 },
    { id: 3, key: 'legacy', name: '归档角色', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 3, status: 2 },
  ];
  const depts: Department[] = [
    { value: 10, label: '研发中心', children: [{ value: 11, label: '平台组' }] },
  ];

  it('replaces native Status select in New Position (PostEditor), DeptEditor, and RoleEditor', () => {
    const newPost: PostRecord = { id: 0, name: '', code: '', remark: '', sort: 10, status: 1 };
    const newDept: DeptRecord = {
      id: 0, pid: 0, name: '', code: '', type: '', leader: '', phone: '', email: '', level: 1, tree: '', sort: 10, status: 1,
    };
    const newRole: Role = { id: 0, name: '', key: '', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 10, status: 2 };

    const postHtml = renderAdmin(<PostEditor value={newPost} token="fixture" cancel={() => {}} done={() => {}} />);
    expectNoVisibleNativeSelect(postHtml);
    expect(postHtml).toContain('新建岗位');
    expectLabeledCombobox(postHtml, '状态', { text: '启用', disabled: false });

    const deptHtml = renderAdmin(<DeptEditor value={newDept} token="fixture" cancel={() => {}} done={() => {}} />);
    expectNoVisibleNativeSelect(deptHtml);
    expectLabeledCombobox(deptHtml, '状态', { text: '启用', disabled: false });

    const roleHtml = renderAdmin(<RoleEditor value={newRole} token="fixture" cancel={() => {}} done={() => {}} />);
    expectNoVisibleNativeSelect(roleHtml);
    expectLabeledCombobox(roleHtml, '状态', { text: '停用', disabled: false });
  });

  it('replaces user filters and page-size select in UserAdminPage', () => {
    const html = renderAdmin(<UserAdminPage />, (q) => {
      q.setQueryData(['admin-account-list', 1, 1, { username: '', roleId: 0, deptId: 0 }], {
        list: [],
        page: 1,
        pageSize: 20,
        pageCount: 1,
        totalCount: 0,
      });
      q.setQueryData(['admin-account-roles', 1], roles);
      q.setQueryData(['admin-account-departments', 1], { list: depts });
    });

    expectNoVisibleNativeSelect(html);
    expectLabeledCombobox(html, '账号状态', { text: '全部状态' });
    expectLabeledCombobox(html, '角色', { text: '全部角色' });
    expectLabeledCombobox(html, '部门', { text: '全部部门' });
    expectLabeledCombobox(html, '每页条数', { text: '20' });
  });

  it('preserves AccountEditor placeholder, fallback labels, and self-disabled guards', () => {
    const fresh: Account = {
      id: 0, username: '', realName: '', roleId: 0, deptId: 0, status: 1,
      avatar: '', sex: 3, email: '', mobile: '', remark: '',
    };
    const createHtml = renderAdmin(
      <AccountEditor value={fresh} token="fixture" self={false} roles={roles} departments={depts} cancel={() => {}} done={() => {}} />,
    );
    expectNoVisibleNativeSelect(createHtml);
    expectLabeledCombobox(createHtml, '角色', { text: '选择角色', required: true, disabled: false, placeholder: true });
    expectLabeledCombobox(createHtml, '部门', { text: '不指定', disabled: false, placeholder: false });
    expectLabeledCombobox(createHtml, '状态', { text: '启用', disabled: false });

    const existingWithFallback: Account = {
      ...fresh,
      id: 7,
      username: 'ops-user',
      roleId: 99,
      deptId: 88,
      status: 2,
    };
    const editHtml = renderAdmin(
      <AccountEditor
        value={existingWithFallback}
        token="fixture"
        self={false}
        roles={roles}
        departments={depts}
        cancel={() => {}}
        done={() => {}}
      />,
    );
    expectNoVisibleNativeSelect(editHtml);
    expectLabeledCombobox(editHtml, '角色', { text: '当前角色（#99）', required: true, disabled: false, placeholder: false });
    expectLabeledCombobox(editHtml, '部门', { text: '当前部门（#88）', disabled: false });
    expectLabeledCombobox(editHtml, '状态', { text: '停用', disabled: false });

    const selfHtml = renderAdmin(
      <AccountEditor
        value={{ ...fresh, id: 1, username: 'admin', roleId: 1, deptId: 10, status: 1 }}
        token="fixture"
        self={true}
        roles={roles}
        departments={depts}
        cancel={() => {}}
        done={() => {}}
      />,
    );
    expectNoVisibleNativeSelect(selfHtml);
    expectLabeledCombobox(selfHtml, '角色', { text: '超级管理员', required: true, disabled: true });
    expectLabeledCombobox(selfHtml, '部门', { text: '研发中心', disabled: false });
    expectLabeledCombobox(selfHtml, '状态', { text: '启用', disabled: true });
  });

  it('replaces menu type, status, and opening style selects while preserving read-only built-in menu behavior', () => {
    const externalMenu: Menu = {
      id: 40, title: '监控面板', name: 'grafana', path: 'grafana', type: 2, status: 1, sort: 10,
      remark: '', permissions: '', builtin: false, protected: false, pid: 1,
      frameSrc: 'https://metrics.example.test', isFrame: 1,
    };
    const externalHtml = renderAdmin(
      <MenuEditor target={{ value: externalMenu }} token="fixture" cancel={() => {}} done={() => {}} />,
    );
    expectNoVisibleNativeSelect(externalHtml);
    expectLabeledCombobox(externalHtml, '菜单类型', { text: '外部页面', disabled: true });
    expectLabeledCombobox(externalHtml, '状态', { text: '启用', disabled: false });
    expectLabeledCombobox(externalHtml, '打开方式', { text: '沙盒嵌入', disabled: false });

    const buttonOnlyHtml = renderAdmin(
      <MenuEditor target={{ value: null, pid: 12, parent: '用户管理', buttonOnly: true }} token="fixture" cancel={() => {}} done={() => {}} />,
    );
    expectNoVisibleNativeSelect(buttonOnlyHtml);
    expectLabeledCombobox(buttonOnlyHtml, '菜单类型', { text: '按钮权限', disabled: true });
    expectLabeledCombobox(buttonOnlyHtml, '状态', { text: '启用', disabled: false });

    const builtinProtected: Menu = {
      id: 2, title: '菜单管理', name: 'permission_menu', path: 'menu', type: 2, status: 1, sort: 1,
      remark: '', permissions: 'GET:/menu/list', builtin: true, protected: true, pid: 1,
    };
    const protectedEditorHtml = renderAdmin(
      <MenuEditor target={{ value: builtinProtected }} token="fixture" cancel={() => {}} done={() => {}} />,
    );
    expectNoVisibleNativeSelect(protectedEditorHtml);
    expectLabeledCombobox(protectedEditorHtml, '菜单类型', { text: '内部页面', disabled: true });
    expectLabeledCombobox(protectedEditorHtml, '状态', { text: '启用', disabled: true });
    expect(protectedEditorHtml).toContain('此入口是内置管理入口，不能隐藏或停用。');

    const pageHtml = renderAdmin(<MenuAdminPage />, (q) => {
      q.setQueryData(['admin-menu-list', 1], { list: [builtinProtected, externalMenu] });
    });
    expect(pageHtml).toContain('内置');
    // Built-in menu must not expose Edit or Delete buttons, whereas custom externalMenu exposes both.
    expect(pageHtml.match(/>编辑<\/button>/g)).toHaveLength(1);
    expect(pageHtml.match(/>删除<\/button>/g)).toHaveLength(1);
  });
});
