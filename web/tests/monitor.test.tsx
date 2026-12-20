import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { OnlineUsersPage, ServiceMetricsView, ServiceMonitorPage, SessionRevokeConfirmation } from '../src/features/monitor';
import * as api from '../src/features/monitor/data';
import { ResourceTrends, formatResourceAxisBytes, sampleSegments } from '../src/features/monitor/ResourceTrends';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

// Render the Radix content into SSR markup; only replace the browser portal boundary.
vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));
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
  const markup = renderToStaticMarkup(<ServiceMetricsView value={api.decodeService(service)} />);
  expect(markup).toContain('本服务进程');
  expect(markup).toContain('不可用');
  expect(markup).toContain('1 MiB');
  expect(render(<ServiceMonitorPage />, access(['GET:/monitor/service']))).toContain('正在连接实时监控');
  expect(render(<ServiceMonitorPage />, access(['POST:/monitor/service']))).not.toContain('正在连接实时监控');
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


it('shows scoped disk, network, host and system counters, distinguishing absence from genuine zero', () => {
  const raw = {
    ...service,
    disk: { usedBytes: 0, totalBytes: 1073741824 },
    network: { receivedBytes: 262144, sentBytes: null },
    host: { nodeName: 'ops-node-1', os: 'linux', arch: 'arm64', cpuModel: 'Kunpeng-920', cpuCores: 8, processCount: 142, load1: 0.4, load5: 0.5, load15: 0.6, loadRatio: 5 },
    system: { cpuPercent: 12.5, memoryTotalBytes: 8589934592, memoryUsedBytes: 2147483648, memoryAvailableBytes: 6442450944, memoryUsedPercent: 25 },
  };
  const metrics = api.decodeService(raw);
  expect(metrics.disk).toEqual({ usedBytes: 0, totalBytes: 1073741824, freeBytes: 1073741824, usedPercent: 0 });
  expect(metrics.network).toEqual({ receivedBytes: 262144, sentBytes: null });
  expect(metrics.host.cpuCores).toBe(8);
  expect(metrics.system.memoryUsedPercent).toBe(25);
  expect(api.decodeService(service).disk).toEqual({ usedBytes: null, totalBytes: null, freeBytes: null, usedPercent: null });
  expect(api.decodeService({ ...service, network: { receivedBytes: -1, sentBytes: Infinity } }).network)
    .toEqual({ receivedBytes: null, sentBytes: null });
  const markup = renderToStaticMarkup(<ServiceMetricsView value={metrics} />);
  expect(markup).toContain('当前网络命名空间');
  expect(markup).toContain('实时网络流量');
  expect(markup).toContain('服务器信息');
  expect(markup).toContain('运行信息');
  expect(markup).toContain('Kunpeng-920');
  expect(markup).toContain('1 GiB');
  expect(markup).toContain('256 KiB');
  expect(markup).toContain('aria-label="不可用">—');
});

it('plots bounded real samples with Recharts containers, separates gaps and resets, and renders network card', () => {
  const at = (seconds: number) => new Date(Date.parse(instant) + seconds * 1000).toISOString();
  const history = api.decodeHistory([
    { sampleTime: at(50), cpuPercent: 8, systemCpuPercent: 15, memoryBytes: 321, memoryUsedPercent: 42, diskUsedBytes: 50, receivedBytesPerSecond: 1200, sentBytesPerSecond: 0, load1: 0.5, loadRatio: 12.5 },
    { sampleTime: at(45), cpuPercent: 2, systemCpuPercent: 10, memoryBytes: 103, memoryUsedPercent: 41, diskUsedBytes: 50, receivedBytesPerSecond: 638, sentBytesPerSecond: 100, load1: 0.4, loadRatio: 10 },
    { sampleTime: at(25), cpuPercent: 2, memoryBytes: 103, diskUsedBytes: 50, receivedBytesPerSecond: 0, sentBytesPerSecond: 30 },
    { sampleTime: at(20), cpuPercent: null, memoryBytes: 2, diskUsedBytes: 50, receivedBytesPerSecond: null, sentBytesPerSecond: null },
    { sampleTime: at(10), cpuPercent: 99, memoryBytes: 100, diskUsedBytes: 40, receivedBytesPerSecond: 25, sentBytesPerSecond: 21 },
    { sampleTime: at(5), cpuPercent: 0, memoryBytes: 88, diskUsedBytes: 20, receivedBytesPerSecond: null, sentBytesPerSecond: null },
    { sampleTime: 'not an actual timestamp', cpuPercent: 500 },
  ]);
  expect(history.map((sample) => sample.sampleTime)).toEqual([5, 10, 20, 25, 45, 50].map(at));
  expect(sampleSegments(history, 'cpuPercent').map((group) => group.map((point) => point.value))).toEqual([[0, 99], [2], [2, 8]]);
  expect(sampleSegments(history, 'receivedBytesPerSecond').map((group) => group.length)).toEqual([1, 1, 2]);
  const markup = renderToStaticMarkup(<ResourceTrends samples={history} />);
  expect(markup).toContain('CPU 与内存趋势');
  expect(markup).toContain('进程内存与磁盘占用');
  expect(markup).toContain('data-chart=');
  expect(markup).toContain('15%');
  expect(markup).toContain('42%');
  expect(api.decodeHistory(Array.from({ length: 260 }, (_, i) => ({ sampleTime: at(i * 5) })))).toHaveLength(241);
  const single = renderToStaticMarkup(<ResourceTrends samples={history.slice(0, 1)} />);
  expect(single).toContain('需要至少两次真实采样');
  expect(single).not.toContain('data-chart=');
});

it('keeps byte values and suffixes together in SVG tick labels without changing ordinary tooltips', () => {
  expect(formatResourceAxisBytes(0, 'rate')).toBe('0\u202fB/s');
  expect(formatResourceAxisBytes(8000, 'rate')).toBe('7.81\u202fKiB/s');
  expect(formatResourceAxisBytes(200 * 1024 ** 2, 'bytes')).toBe('200\u202fMiB');
  expect(api.formatByteRate(8000)).toBe('7.81 KiB/s');
});
