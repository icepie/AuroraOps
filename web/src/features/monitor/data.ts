import { ApiError, createApiClient } from '../../api/client';

export const onlinePath = '/monitor/online';
export const revokePath = '/monitor/online/revoke';
export const servicePath = '/monitor/service';
export const onlineKey = (accountId: number | undefined, page: number) => ['monitor-online', accountId, page];
export const serviceKey = (accountId: number | undefined) => ['monitor-service', accountId];

export type OnlineSession = {
  id: string;
  userId: number;
  username: string;
  realName: string;
  avatar?: string;
  startedAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
};

type OnlinePage = {
  list: OnlineSession[];
  page: number;
  pageSize: number;
  pageCount: number;
  totalCount: number;
};

export type ResourceSample = {
  sampleTime: string;
  cpuPercent: number | null;
  systemCpuPercent: number | null;
  memoryBytes: number | null;
  memoryUsedPercent: number | null;
  diskUsedBytes: number | null;
  receivedBytesPerSecond: number | null;
  sentBytesPerSecond: number | null;
  load1: number | null;
  loadRatio: number | null;
};

export type ServiceMetrics = {
  scope: 'process' | 'container';
  sampleTime: string;
  startTime: string | null;
  uptimeSeconds: number | null;
  goVersion: string | null;
  platform: string | null;
  goRoutines: number | null;
  logicalCPUs: number | null;
  memory: {
    processBytes: number | null;
    allocBytes: number | null;
    limitBytes: number | null;
    heapInuse: number | null;
    sysBytes: number | null;
    numGC: number | null;
  };
  cpu: {
    processSeconds: number | null;
    usagePercent: number | null;
  };
  disk: {
    usedBytes: number | null;
    totalBytes: number | null;
    freeBytes: number | null;
    usedPercent: number | null;
  };
  network: {
    receivedBytes: number | null;
    sentBytes: number | null;
  };
  host: {
    nodeName: string | null;
    os: string | null;
    arch: string | null;
    kernelVersion: string | null;
    cpuModel: string | null;
    cpuCores: number | null;
    processCount: number | null;
    load1: number | null;
    load5: number | null;
    load15: number | null;
    loadRatio: number | null;
  };
  system: {
    cpuPercent: number | null;
    memoryTotalBytes: number | null;
    memoryUsedBytes: number | null;
    memoryAvailableBytes: number | null;
    memoryUsedPercent: number | null;
    receiveRateBps: number | null;
    sendRateBps: number | null;
  };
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
function optionalTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

export function decodeOnline(value: unknown): OnlinePage {
  const result = asObject(value);
  if (!Array.isArray(result.list)) invalid();
  return {
    list: result.list.map((item) => {
      const row = asObject(item);
      if (typeof row.current !== 'boolean' || typeof row.id !== 'string' || !row.id) invalid();
      return {
        id: row.id,
        userId: count(row.userId, 1),
        username: text(row.username),
        realName: text(row.realName),
        startedAt: time(row.startedAt),
        lastSeenAt: time(row.lastSeenAt),
        expiresAt: time(row.expiresAt),
        current: row.current,
      };
    }),
    page: count(result.page, 1),
    pageSize: count(result.pageSize, 1),
    pageCount: count(result.pageCount),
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
      systemCpuPercent: metric(row.systemCpuPercent),
      memoryBytes: metric(row.memoryBytes),
      memoryUsedPercent: metric(row.memoryUsedPercent),
      diskUsedBytes: metric(row.diskUsedBytes),
      receivedBytesPerSecond: metric(row.receivedBytesPerSecond),
      sentBytesPerSecond: metric(row.sentBytesPerSecond),
      load1: metric(row.load1),
      loadRatio: metric(row.loadRatio),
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
  const host = optionalObject(result.host);
  const system = optionalObject(result.system);

  const diskUsed = metric(disk.usedBytes);
  const diskTotal = metric(disk.totalBytes);
  const diskFree =
    metric(disk.freeBytes) ??
    (diskTotal !== null && diskUsed !== null && diskTotal >= diskUsed ? diskTotal - diskUsed : null);
  const diskPercent =
    metric(disk.usedPercent) ??
    (diskTotal !== null && diskTotal > 0 && diskUsed !== null
      ? Math.min(100, Math.round((diskUsed * 10000) / diskTotal) / 100)
      : null);

  return {
    scope: result.scope,
    sampleTime: time(result.sampleTime),
    startTime: optionalTime(result.startTime),
    uptimeSeconds: metric(result.uptimeSeconds),
    goVersion: optionalText(result.goVersion),
    platform: optionalText(result.platform),
    goRoutines: metric(result.goRoutines),
    logicalCPUs: metric(result.logicalCPUs),
    memory: {
      processBytes: metric(memory.processBytes),
      allocBytes: metric(memory.allocBytes),
      limitBytes: metric(memory.limitBytes),
      heapInuse: metric(memory.heapInuse),
      sysBytes: metric(memory.sysBytes),
      numGC: metric(memory.numGC),
    },
    cpu: {
      processSeconds: metric(cpu.processSeconds),
      usagePercent: metric(cpu.usagePercent),
    },
    disk: {
      usedBytes: diskUsed,
      totalBytes: diskTotal,
      freeBytes: diskFree,
      usedPercent: diskPercent,
    },
    network: {
      receivedBytes: metric(network.receivedBytes),
      sentBytes: metric(network.sentBytes),
    },
    host: {
      nodeName: optionalText(host.nodeName),
      os: optionalText(host.os),
      arch: optionalText(host.arch),
      kernelVersion: optionalText(host.kernelVersion),
      cpuModel: optionalText(host.cpuModel),
      cpuCores: metric(host.cpuCores),
      processCount: metric(host.processCount),
      load1: metric(host.load1),
      load5: metric(host.load5),
      load15: metric(host.load15),
      loadRatio: metric(host.loadRatio),
    },
    system: {
      cpuPercent: metric(system.cpuPercent),
      memoryTotalBytes: metric(system.memoryTotalBytes),
      memoryUsedBytes: metric(system.memoryUsedBytes),
      memoryAvailableBytes: metric(system.memoryAvailableBytes),
      memoryUsedPercent: metric(system.memoryUsedPercent),
      receiveRateBps: metric(system.receiveRateBps),
      sendRateBps: metric(system.sendRateBps),
    },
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
const numberFormatter = (value: number) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value);
export const formatNumber = (value: number | null, suffix = '') =>
  value === null ? missingValue : numberFormatter(value) + suffix;

export function formatBytes(value: number | null) {
  if (value === null) return missingValue;
  if (value < 1024) return numberFormatter(value) + ' B';
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let amount = value / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return numberFormatter(amount) + ' ' + units[unit];
}

export function formatByteRate(value: number | null) {
  if (value === null) return missingValue;
  return `${formatBytes(value)}/s`;
}

export function formatUptime(value: number | null) {
  if (value === null) return missingValue;
  let remaining = Math.floor(value);
  const segments: string[] = [];
  for (const [width, suffix] of [
    [86400, '天'],
    [3600, '小时'],
    [60, '分'],
    [1, '秒'],
  ] as const) {
    const part = Math.floor(remaining / width);
    if (part || (width === 1 && !segments.length)) segments.push(part + ' ' + suffix);
    remaining %= width;
  }
  return segments.slice(0, 3).join(' ');
}
