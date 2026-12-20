import fs from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceShell } from '../src/app/WorkspaceShell';
import { buildAccess } from '../src/state/access-model';
import { useWorkspace } from '../src/state/workspace';

vi.mock('../src/api/operations', () => ({
  getDynamicRoutes: vi.fn(),
  getMember: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: { id: 9, username: 'demo-operator', token: 'fixture-token', expires: Math.floor(Date.now() / 1000) + 3600 },
    logout: vi.fn(),
    invalidate: vi.fn(),
  }),
}));

const readWebFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const leaf = (name: string, p: string, title: string) => ({ name, path: p, meta: { type: 2, title } });
const branch = (p: string, children: unknown[]) => ({ path: p, meta: { type: 1 }, children });
const menus = {
  list: [
    branch('/dashboard', [leaf('dashboard_console', 'console', '运维总览')]),
    branch('/ops', [leaf('opsDevice', 'device', '设备目录'), leaf('opsHardware', 'hardware', '硬件清册')]),
    branch('/org', [leaf('user', 'user', '用户管理')]),
  ],
};
const member = {
  id: 9,
  roleId: 1,
  deptId: 1,
  username: 'demo-operator',
  realName: '示例管理员',
  isSuper: true,
  permissions: ['*'],
  avatar: '',
};

afterEach(() => {
  useWorkspace.setState({ compactSidebar: false, theme: 'system' });
});

describe('WorkspaceShell responsive drawer, motion, and accessibility contracts', () => {
  it('renders closed mobile drawer as non-modal, inert, un-animated, and ignores compactSidebar on narrow screens', () => {
    useWorkspace.setState({ compactSidebar: true });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    query.setQueryData(['workspace-access', 9], {
      member,
      access: buildAccess(member, menus),
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={query}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route element={<WorkspaceShell />}>
              <Route path="/dashboard" element={<div>DASHBOARD BODY</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(html).toContain('DASHBOARD BODY');
    expect(html).not.toContain('workspace--compact-nav');
    expect(html).toMatch(/<aside[^>]*id="admin-sidebar"[^>]*data-state="closed"/);
    expect(html).toMatch(/<aside[^>]*id="admin-sidebar"[^>]*aria-hidden="true"/);
    expect(html).toMatch(/<aside[^>]*id="admin-sidebar"[^>]*inert=""/);
    expect(html).not.toMatch(/<aside[^>]*id="admin-sidebar"[^>]*role="dialog"/);
    expect(html).not.toMatch(/<aside[^>]*id="admin-sidebar"[^>]*data-animated="true"/);
    expect(html).toMatch(/<button[^>]*class="admin-nav-scrim"[^>]*data-state="closed"[^>]*disabled=""[^>]*inert=""/);
    expect(html).toMatch(/<div class="workspace-body">/);
    expect(html).toMatch(/id="navigation-toggle"[^>]*aria-controls="admin-sidebar"[^>]*aria-expanded="false"/);
    expect(html).toContain('class="admin-nav-collapse"');
    expect(html).toContain('admin-nav-chevron');
    expect(html).toContain('admin-collapse-chevron');
  });

  it('defines shared GetBB motion and scrim tokens in theme.css', () => {
    const theme = readWebFile('src/styles/theme.css');
    for (const token of [
      '--bb-scrim:',
      '--bb-ease-out:',
      '--bb-ease-in:',
      '--bb-motion-fast:',
      '--bb-motion-normal:',
      '--bb-motion-drawer-enter:',
      '--bb-motion-drawer-exit:',
    ]) {
      expect(theme).toContain(token);
    }
  });

  it('keeps mobile drawer full-viewport height with independent nav scroll and zero reduced-motion delay', () => {
    const styles = readWebFile('src/styles.css');
    const collapse = readWebFile('src/app/sidebar-collapse.css');

    // Full-viewport fixed drawer geometry (fixes align-self: start shrink-wrap bug)
    const mobileBlock = styles.slice(styles.indexOf('@media (max-width: 850px)'));
    expect(mobileBlock).toContain('align-self: stretch;');
    expect(mobileBlock).toContain('inset-block: 0;');
    expect(mobileBlock).toContain('inset-inline-start: 0;');
    expect(mobileBlock).toContain('height: 100dvh;');
    expect(mobileBlock).toContain('transform: translateX(-100%);');
    expect(mobileBlock).toContain('transform: translateX(0);');
    expect(mobileBlock).toContain('inset: 0;');

    // Independent navigation scroll & non-shrinking chrome
    expect(styles).toMatch(/\.admin-brand\s*\{[^}]*flex-shrink:\s*0;/s);
    expect(styles).toMatch(/\.admin-sidebar-foot\s*\{[^}]*flex-shrink:\s*0;/s);
    expect(styles).toMatch(/\.admin-navigation\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);

    // Content width and horizontal overflow guards
    expect(styles).toMatch(/\.breadcrumbs\s*\{[^}]*min-width:\s*0;\s*overflow:\s*hidden;/s);
    expect(styles).toMatch(/\.admin-page-transition\s*\{[^}]*min-width:\s*0;\s*width:\s*100%;/s);

    // Drawer enter/exit, collapsed section, and desktop compact transitions use GetBB motion tokens
    expect(styles).toContain("data-state='open'][data-animated='true']");
    expect(styles).toContain("data-state='closed'][data-animated='true']");
    expect(styles).toContain('.admin-nav-collapse[data-state=\'closed\']');
    expect(collapse).toContain('var(--bb-motion-normal) var(--bb-ease-out)');
    expect(collapse).toContain('.admin-collapse-chevron');

    // prefers-reduced-motion covers .workspace and clears transition-delay
    expect(styles).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.workspace,\s*\.workspace \*[^}]*transition-duration:\s*0ms !important;[^}]*transition-delay:\s*0ms !important;/s);
  });
});
