import { createApiClient } from './client';

const request = () => createApiClient(window.location.href);

export interface HostGPUInfo {
  id?: string;
  name: string;
  memTotalMB?: number;
  cores?: number;
}

export interface HostProfile {
  collectedAt?: string;
  hostname?: string;
  clientFlavor?: string;
  os?: string;
  osName?: string;
  osId?: string;
  kernel?: string;
  arch?: string;
  hostModel?: string;
  cpuModel?: string;
  cpuCores?: number;
  cpuThreads?: number;
  cpuSockets?: number;
  memoryTotal?: number;
  swapTotal?: number;
  bootTime?: number;
  timezone?: string;
  localIps?: string[];
  gpus?: HostGPUInfo[];
}

export interface HostDiskMetric {
  mountpoint: string;
  device?: string;
  fsType?: string;
  total: number;
  used: number;
  pct: number;
  readBps?: number;
  writeBps?: number;
}

export interface HostNetMetric {
  name: string;
  addrs?: string[];
  rxBps?: number;
  txBps?: number;
  totalRx?: number;
  totalTx?: number;
}

export interface HostGPUMetric {
  id: string;
  name: string;
  usagePct: number;
  rendererPct?: number;
  tilerPct?: number;
  encPct?: number;
  decPct?: number;
  cores?: number;
  memUsedMB?: number;
  memTotalMB?: number;
  tempC?: number;
  powerW?: number;
}

export interface HostBattery {
  percent: number;
  state?: string;
  onAC?: boolean;
  charging?: boolean;
  full?: boolean;
  cycles?: number;
  healthPct?: number;
  powerW?: number;
  timeToEmptySec?: number;
}

export interface HostMetrics {
  ts: number;
  uptimeSec?: number;
  cpu: number;
  cpuBreakdown?: number[];
  cpuPerCore?: number[];
  loadAvg?: [number, number, number];
  hasLoadAvg?: boolean;
  memTotal: number;
  memUsed: number;
  memBuffCache?: number;
  memPct: number;
  swapTotal?: number;
  swapUsed?: number;
  diskTotal?: number;
  diskUsed?: number;
  diskPct?: number;
  diskReadBps?: number;
  diskWriteBps?: number;
  diskReadOps?: number;
  diskWriteOps?: number;
  disks?: HostDiskMetric[];
  netRxBps?: number;
  netTxBps?: number;
  netRxTotal?: number;
  netTxTotal?: number;
  netIfaces?: HostNetMetric[];
  temperatures?: Record<string, number>;
  batteryPct?: number;
  batteryState?: string;
  battery?: HostBattery;
  powerW?: number;
  gpus?: HostGPUMetric[];
  clientRss?: number;
}

export interface MetricsSummary {
  ts: number;
  uptimeSec?: number;
  cpu: number;
  memPct: number;
  diskPct: number;
  netRxBps?: number;
  netTxBps?: number;
  load1?: number;
  tempMax?: number;
  batteryPct?: number;
  batteryState?: string;
  gpuPct?: number;
  powerW?: number;
  osName?: string;
  osId?: string;
  arch?: string;
  clientFlavor?: string;
}

export interface HostProcess {
  pid: number;
  ppid?: number;
  name: string;
  appName?: string;
  exe?: string;
  state?: string;
  user?: string;
  cpuPct: number;
  gpuPct?: number;
  memBytes: number;
  memPct: number;
  diskReadBps?: number;
  diskWriteBps?: number;
  cpuTimeSec?: number;
  threads?: number;
  startTime?: number;
  nice?: number;
  command?: string;
  icon?: string;
  iconKey?: string;
  isHelper?: boolean;
  restricted?: boolean;
}

export interface HostProcessConnection {
  proto: string;
  localAddr: string;
  remoteAddr?: string;
  state?: string;
}

export interface HostProcessDetail {
  process: HostProcess;
  parent?: HostProcess;
  commandFull?: string;
  cwd?: string;
  memVms?: number;
  diskReadTotal?: number;
  diskWriteTotal?: number;
  openFds?: number;
  children?: HostProcess[];
  connections?: HostProcessConnection[];
  ports?: number[];
  awakeReasons?: string[];
}

export interface HostInspectResult {
  action: string;
  profile?: HostProfile;
  processes?: HostProcess[];
  processDetail?: HostProcessDetail;
  icons?: Record<string, string>;
  totalCount?: number;
  restricted?: number;
  error?: string;
}

export interface DeviceTelemetrySnapshot {
  deviceId: number;
  online: boolean;
  profile?: HostProfile;
  latest?: HostMetrics;
  history: HostMetrics[];
  liveHistory: HostMetrics[];
}

export function getDeviceTelemetry(token: string, deviceId: number | string, signal?: AbortSignal) {
  return request()<DeviceTelemetrySnapshot>('/opsDevice/telemetry', {
    token,
    signal,
    query: { id: String(deviceId) },
  });
}

export function getDeviceTelemetrySummaries(
  token: string,
  deviceIds: number[],
  signal?: AbortSignal,
) {
  return request()<{ metrics: Record<string, MetricsSummary> }>('/opsDevice/telemetry/summary', {
    token,
    signal,
    query: deviceIds.length > 0 ? { ids: deviceIds.join(',') } : undefined,
  });
}

export function getDeviceProcesses(token: string, deviceId: number | string, signal?: AbortSignal) {
  return request()<HostInspectResult>('/opsDevice/telemetry/processes', {
    token,
    signal,
    query: { id: String(deviceId) },
  });
}

export function getDeviceProcessDetail(
  token: string,
  deviceId: number | string,
  pid: number,
  signal?: AbortSignal,
) {
  return request()<HostInspectResult>('/opsDevice/telemetry/processDetail', {
    token,
    signal,
    query: { id: String(deviceId), pid: String(pid) },
  });
}

export function refreshDeviceProfile(token: string, deviceId: number | string) {
  return request()<HostInspectResult>('/opsDevice/telemetry/refresh', {
    token,
    method: 'POST',
    query: { id: String(deviceId) },
  });
}

export function buildAdminWSUrl(path: `/${string}`, query?: Record<string, string>): string {
  const url = new URL('/admin' + path, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v) url.searchParams.set(k, v);
    }
  }
  return url.toString();
}

export interface TelemetryWSHandlers {
  onSnapshot?: (snap: DeviceTelemetrySnapshot) => void;
  onProfile?: (prof: HostProfile) => void;
  onMetrics?: (met: HostMetrics) => void;
  onOffline?: () => void;
  onStateChange?: (state: 'connecting' | 'open' | 'closed') => void;
}

const TERMINAL_WS_CLOSE_CODES = new Set([1008, 4001, 4003, 4401, 4403]);
const MAX_TELEMETRY_WS_RETRIES = 8;

export function openTelemetryWS(
  token: string,
  deviceId: number | string,
  handlers: TelemetryWSHandlers,
): () => void {
  if (typeof WebSocket === 'undefined') return () => {};
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | undefined;
  let backoffMs = 1500;
  let retryCount = 0;

  const connect = () => {
    if (closed) return;
    handlers.onStateChange?.('connecting');
    const socket = new WebSocket(buildAdminWSUrl('/opsDevice/telemetry/ws', { id: String(deviceId) }));
    ws = socket;

    socket.addEventListener('open', () => {
      if (closed) {
        socket.close();
        return;
      }
      backoffMs = 1500;
      retryCount = 0;
      socket.send(JSON.stringify({ token }));
      handlers.onStateChange?.('open');
    });

    socket.addEventListener('message', (event) => {
      if (closed || typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          snapshot?: DeviceTelemetrySnapshot;
          profile?: HostProfile;
          metrics?: HostMetrics;
        };
        if (msg.type === 'snapshot' && msg.snapshot) handlers.onSnapshot?.(msg.snapshot);
        else if (msg.type === 'profile' && msg.profile) handlers.onProfile?.(msg.profile);
        else if (msg.type === 'metrics' && msg.metrics) handlers.onMetrics?.(msg.metrics);
        else if (msg.type === 'offline') handlers.onOffline?.();
      } catch {
        /* ignore malformed frame */
      }
    });

    const scheduleReconnect = (code?: number) => {
      if (closed || ws !== socket) return;
      ws = null;
      handlers.onStateChange?.('closed');
      if (code !== undefined && TERMINAL_WS_CLOSE_CODES.has(code)) {
        closed = true;
        return;
      }
      if (retryCount >= MAX_TELEMETRY_WS_RETRIES) {
        closed = true;
        return;
      }
      retryCount += 1;
      window.clearTimeout(retryTimer);
      const jitter = Math.round(backoffMs * (0.85 + Math.random() * 0.3));
      retryTimer = window.setTimeout(() => {
        backoffMs = Math.min(20_000, Math.round(backoffMs * 1.8));
        connect();
      }, jitter);
    };

    socket.addEventListener('close', (ev) => scheduleReconnect(ev.code));
    socket.addEventListener('error', () => scheduleReconnect());
  };

  connect();

  return () => {
    closed = true;
    window.clearTimeout(retryTimer);
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
  };
}
