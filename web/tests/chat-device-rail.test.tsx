// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { getLocationOptions } from '../src/api/operations';
import { listConversations } from '../src/features/chat/api';
import { departments } from '../src/features/admin/data';
import { TooltipProvider } from '../src/components/ui';
import { ChatWorkspacePage } from '../src/features/chat/ChatWorkspacePage';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let canGroupByDepartment = false;

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 1, token: 'fixture-token' } }),
}));
vi.mock('../src/state/access', () => ({
  useAccess: () => ({
    can: (path: string) => path === '/opsLocation/option' || (canGroupByDepartment && path === '/dept/option'),
    canRoute: () => false,
  }),
}));
vi.mock('../src/api/operations', () => ({
  getLocationOptions: async () => ({
    list: [{ value: 4, name: '主机房', path: '主机房', label: '主机房' }],
  }),
}));
vi.mock('../src/features/admin/data', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/features/admin/data')>(),
  departments: async () => ({ list: [{ value: 2, label: '运维部' }] }),
}));
vi.mock('../src/features/chat/api', () => ({
  openChatWS: () => () => {},
  listMessages: async () => ({ list: [] }),
  markChatRead: async () => {},
  listConversations: async () => ({
    list: [
      {
        deviceId: 7, deviceName: '麒麟终端', hostname: 'kylin-host', ip: '10.0.0.7',
        osName: 'Kylin', online: true, locationId: 4, departmentId: 2,
        unreadCount: 3, pendingSupportCount: 1,
        lastMessage: { content: '需要协助', msgType: 'support_request', createdAt: '2026-12-24T12:00:00Z' },
      },
      {
        deviceId: 8, deviceName: 'Windows 终端', hostname: 'windows-host', ip: '10.0.0.8',
        osName: 'Windows', online: false, departmentId: 2, unreadCount: 0, pendingSupportCount: 0,
      },
    ],
  }),
}));

function LocationSearch() {
  return <output>{useLocation().search}</output>;
}

it.each([true, false])('preserves chat device selection with department permission %s', async (allowed) => {
  canGroupByDepartment = allowed;
  const beforeMode = localStorage.getItem('auroraops.device-rail.group.v1');
  localStorage.setItem('auroraops.device-rail.group.v1', 'flat');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  try {
    await Promise.all([
      client.prefetchQuery({ queryKey: ['ops-chat-conversations'], queryFn: () => listConversations('fixture-token') }),
      client.prefetchQuery({ queryKey: ['ops-location-options', 1], queryFn: () => getLocationOptions('fixture-token') }),
      ...(allowed ? [client.prefetchQuery({
        queryKey: ['device-department-options', 1],
        queryFn: () => departments({ token: 'fixture-token' }),
      })] : []),
    ]);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/ops/chat?source=notice']}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <ChatWorkspacePage />
              <LocationSearch />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    const rail = host.querySelector<HTMLElement>('[data-device-rail]')!;
    expect(rail.getAttribute('aria-label')).toBe('设备选择器');
    expect(rail.textContent).toContain('主机房');
    expect(rail.textContent).toContain('未归类位置');
    expect(rail.querySelector('[aria-label="批量通知"]')).not.toBeNull();
    expect(rail.querySelector('[aria-label="未读 3"]')).not.toBeNull();
    expect(rail.textContent).toContain('[远程协助] 需要协助');
    expect(rail.textContent).toContain('协助 1');

    const groups = rail.querySelector('[aria-label="设备树分组方式"]');
    if (allowed) {
      const tabs = Array.from(groups!.querySelectorAll('button'));
      expect(tabs.map((tab) => tab.textContent)).toEqual(['位置', '部门']);
      expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
      await act(async () => tabs[1].click());
      expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
      expect(rail.textContent).toContain('运维部');
      expect(localStorage.getItem('auroraops.device-rail.group.v1')).toBe('department');
    } else {
      expect(groups).toBeNull();
    }

    const device = rail.querySelector<HTMLButtonElement>('button[title^="#7 "]')!;
    await act(async () => device.click());
    expect(device.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('output')?.textContent).toBe('?source=notice&deviceId=7');

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="返回会话列表"]')!.click());
    expect(device.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('output')?.textContent).toBe('?source=notice');
    expect(rail.classList.contains('hidden')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    if (beforeMode === null) localStorage.removeItem('auroraops.device-rail.group.v1');
    else localStorage.setItem('auroraops.device-rail.group.v1', beforeMode);
  }
});
