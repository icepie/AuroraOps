import { ApiError, createApiClient } from '../../api/client';

export const onlinePath = '/monitor/online';
export const revokePath = '/monitor/online/revoke';
export const servicePath = '/monitor/service';
export const onlineKey = (accountId: number | undefined, page: number) => ['monitor-online', accountId, page];
export const serviceKey = (accountId: number | undefined) => ['monitor-service', accountId];

export type OnlineSession = {
  id: string; userId: number; username: string; realName: string;
  startedAt: string; lastSeenAt: string; expiresAt: string; current: boolean;
};
type OnlinePage = { list: OnlineSession[]; page: number; pageSize: number; pageCount: number; totalCount: number };
export type ResourceSample = {
  sampleTime: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  diskUsedBytes: number | null;
  receivedBytesPerSecond: number | null;
  sentBytesPerSecond: number | null;
};
export type ServiceMetrics = {
  scope: 'process' | 'container'; sampleTime: string; uptimeSeconds: number | null;
  goVersion: string | null; platform: string | null; goRoutines: number | null; logicalCPUs: number | null;
  memory: { processBytes: number | null; allocBytes: number | null; limitBytes: number | null };
  cpu: { processSeconds: number | null; usagePercent: number | null };
  disk: { usedBytes: number | null; totalBytes: number | null };
  network: { receivedBytes: number | null; sentBytes: number | null };
  history: ResourceSample[];
};
type Options = { token: string; signal?: AbortSignal };

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function optionalObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? asObject(value) : {};
}
function invalid(): never {
  throw new ApiError(0, '监控服务返回了无法识别的数据。');
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid();
}
function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}
function metric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
function count(value: unknown, min = 0): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min ? value : invalid();
}
function time(value: unknown): string {
  const raw = text(value);
  return raw && Number.isFinite(Date.parse(raw)) ? raw : invalid();
}
export function decodeOnline(value: unknown): OnlinePage {
  const result = asObject(value);
  if (!Array.isArray(result.list)) invalid();
  return {
    list: result.list.map((item) => {
      const row = asObject(item);
      if (typeof row.current !== 'boolean' || typeof row.id !== 'string' || !row.id) invalid();
      return { id: row.id, userId: count(row.userId, 1), username: text(row.username), realName: text(row.realName),
        startedAt: time(row.startedAt), lastSeenAt: time(row.lastSeenAt), expiresAt: time(row.expiresAt), current: row.current };
    }),
    page: count(result.page, 1), pageSize: count(result.pageSize, 1), pageCount: count(result.pageCount),
    totalCount: count(result.totalCount),
  };
}
export function decodeHistory(value: unknown): ResourceSample[] {
  if (!Array.isArray(value)) return [];
  const samples = new Map<number, ResourceSample>();
  for (const item of value.slice(-241)) {
    const row = optionalObject(item);
    if (typeof row.sampleTime !== 'string') continue;
    const at = Date.parse(row.sampleTime);
    if (!Number.isFinite(at)) continue;
    samples.set(at, {
      sampleTime: row.sampleTime,
      cpuPercent: metric(row.cpuPercent),
      memoryBytes: metric(row.memoryBytes),
      diskUsedBytes: metric(row.diskUsedBytes),
      receivedBytesPerSecond: metric(row.receivedBytesPerSecond),
      sentBytesPerSecond: metric(row.sentBytesPerSecond),
    });
  }
  return [...samples.entries()].sort(([a], [b]) => a - b).map((entry) => entry[1]);
}

export function decodeService(value: unknown): ServiceMetrics {
  const result = asObject(value);
  if (result.scope !== 'process' && result.scope !== 'container') invalid();
  const memory = result.memory == null ? {} : asObject(result.memory);
  const cpu = result.cpu == null ? {} : asObject(result.cpu);
  const disk = optionalObject(result.disk);
  const network = optionalObject(result.network);
  return {
    scope: result.scope, sampleTime: time(result.sampleTime), uptimeSeconds: metric(result.uptimeSeconds),
    goVersion: optionalText(result.goVersion), platform: optionalText(result.platform),
    goRoutines: metric(result.goRoutines), logicalCPUs: metric(result.logicalCPUs),
    memory: { processBytes: metric(memory.processBytes), allocBytes: metric(memory.allocBytes), limitBytes: metric(memory.limitBytes) },
    cpu: { processSeconds: metric(cpu.processSeconds), usagePercent: metric(cpu.usagePercent) },
    disk: { usedBytes: metric(disk.usedBytes), totalBytes: metric(disk.totalBytes) },
    network: { receivedBytes: metric(network.receivedBytes), sentBytes: metric(network.sentBytes) },
    history: decodeHistory(result.history),
  };
}

export async function readOnline(o: Options, page: number, pageSize = 20) {
  const request = createApiClient(window.location.href);
  return decodeOnline(await request<unknown>(onlinePath, { ...o, query: { page, pageSize } }));
}
export async function readService(o: Options) {
  const request = createApiClient(window.location.href);
  return decodeService(await request<unknown>(servicePath, o));
}
export function revokeSession(token: string, id: string) {
  return createApiClient(window.location.href)<unknown>(revokePath, { method: 'POST', token, body: { id } });
}

export const missingValue = '不可用';
const number = (value: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value);
export const formatNumber = (value: number | null, suffix = '') => value === null ? missingValue : number(value) + suffix;
export function formatBytes(value: number | null) {
  if (value === null) return missingValue;
  if (value < 1024) return number(value) + ' B';
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let amount = value / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
  return number(amount) + ' ' + units[unit];
}
export function formatUptime(value: number | null) {
  if (value === null) return missingValue;
  let remaining = Math.floor(value);
  const segments: string[] = [];
  for (const [width, suffix] of [[86400, '天'], [3600, '小时'], [60, '分'], [1, '秒']] as const) {
    const part = Math.floor(remaining / width);
    if (part || width === 1 && !segments.length) segments.push(part + ' ' + suffix);
    remaining %= width;
  }
  return segments.slice(0, 3).join(' ');
}
