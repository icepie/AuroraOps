import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { OnlineUsersPage, ServiceMonitorPage, SessionRevokeConfirmation } from '../src/features/monitor';
import * as api from '../src/features/monitor/data';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({ useSession: () => ({
  session: { id: 7, token: 'fixture-token' }, invalidate: vi.fn(),
}) }));
afterEach(() => vi.unstubAllGlobals());

const instant = '2026-12-20T08:02:00Z';
const service = {
  scope: 'process', sampleTime: instant, uptimeSeconds: 0, logicalCPUs: 2, goRoutines: 0,
  goVersion: 'go1.26', platform: 'linux/arm64',
  memory: { processBytes: 1048576, allocBytes: 0, limitBytes: null },
  cpu: { processSeconds: 0, usagePercent: null },
};
const session = { id: 'opaque-fixture-1', userId: 7, username: 'example', realName: '示例用户',
  current: false, startedAt: instant, lastSeenAt: instant, expiresAt: instant };
const online = {
  list: [session, { ...session, id: 'opaque-fixture-2', current: true, username: 'me', realName: '' }],
  page: 1, pageSize: 20, pageCount: 1, totalCount: 2,
};

function access(permissions: string[], isSuper = false) {
  return buildAccess({ permissions, isSuper }, { list: [] });
}

function render(ui: React.ReactNode, grants: ReturnType<typeof access>) {
  const q = new QueryClient();
  q.setQueryData(api.serviceKey(7), service);
  q.setQueryData(api.onlineKey(7, 1), online);
  return renderToStaticMarkup(<QueryClientProvider client={q}>
    <AccessProvider access={grants}>{ui}</AccessProvider>
  </QueryClientProvider>);
}

it('distinguishes zero, missing metrics and scope, without showing unsupported metrics as zero', () => {
  expect(api.formatBytes(api.decodeService(service).memory.limitBytes)).toBe('不可用');
  expect(api.formatBytes(api.decodeService(service).memory.allocBytes)).toBe('0 B');
  expect(api.formatNumber(api.decodeService(service).cpu.usagePercent, '%')).toBe('不可用');
  expect(api.formatUptime(0)).toBe('0 秒');
  expect(api.decodeService({ ...service, memory: undefined }).memory.processBytes).toBeNull();
  expect(() => api.decodeService({ ...service, scope: 'host' })).toThrow();
  const markup = render(<ServiceMonitorPage />, access(['GET:/monitor/service']));
  expect(markup).toContain('本服务进程');
  expect(markup).toContain('不可用');
  expect(markup).toContain('1 MiB');
  expect(render(<ServiceMonitorPage />, access(['POST:/monitor/service']))).not.toContain('1 MiB');
});

it('renders real online data without showing revoke to ordinary grants or for current session', () => {
  const readOnly = render(<OnlineUsersPage />, access(['GET:/monitor/online', 'POST:/monitor/online/revoke']));
  expect(readOnly).toContain('示例用户');
  expect(readOnly).toContain('当前会话');
  expect(readOnly).not.toContain('下线会话：');
  const admin = render(<OnlineUsersPage />, access(['*'], true));
  expect(admin).toContain('下线会话：example');
  expect(admin).not.toContain('下线会话：me');
  expect(render(<OnlineUsersPage />, access(['POST:/monitor/online']))).not.toContain('示例用户');
  const confirm = render(<SessionRevokeConfirmation value={session} token="test" cancel={() => {}} done={() => {}} />, access(['*'], true));
  expect(confirm).toContain('确认下线');
  expect(confirm).toContain('取消');
});

it('calls the read endpoints and sends only session id to separately authorized revoke endpoint', async () => {
  vi.stubGlobal('window', { location: { href: 'https://fixture.test/#/monitor/online' } });
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 0, data: online }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: service }))
    .mockResolvedValueOnce(Response.json({ code: 0 }));
  vi.stubGlobal('fetch', request);
  expect((await api.readOnline({ token: 't' }, 3)).list[0].username).toBe('example');
  expect((await api.readService({ token: 't' })).platform).toBe('linux/arm64');
  await api.revokeSession('t', 'opaque-session-id');
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname + new URL(String(url)).search)).toEqual([
    '/admin/monitor/online?page=3&pageSize=20', '/admin/monitor/service', '/admin/monitor/online/revoke',
  ]);
  expect(request.mock.calls[2][1]).toMatchObject({ headers: { Authorization: 'Bearer t' }, method: 'POST', body: '{"id":"opaque-session-id"}' });
  expect(() => api.decodeOnline({ ...online, list: [{ ...session, current: 'false' }] })).toThrow();
});
