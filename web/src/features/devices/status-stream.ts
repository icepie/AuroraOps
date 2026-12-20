import { allowsCredentials } from '../../api/client';

const maxIDs = 100;
const maxFrameChars = 16 * 1024;
const retryDelays = [1000, 2000, 4000, 8000, 16000] as const;
const terminalCodes = new Set([1000, 1008, 4001, 4003, 4401, 4403]);

export type DeviceStatus = { id: number; online: boolean; lastSeen: string | null };
export type DeviceStatuses = ReadonlyMap<number, DeviceStatus>;
type Timer = ReturnType<typeof setTimeout>;
interface StreamSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  send(message: string): void;
  close(code?: number): void;
}
interface StreamOptions {
  href: string;
  token: string;
  ids: readonly number[];
  update(snapshot: DeviceStatuses | null): void;
  connect?: (url: string) => StreamSocket;
}

export function deviceStatusSocketURL(href: string): string | null {
  try {
    const current = new URL(href);
    if (!allowsCredentials(current) || current.username || current.password) return null;
    const target = new URL('/admin/opsDevice/status/ws', current.origin);
    target.protocol = current.protocol === 'https:' ? 'wss:' : 'ws:';
    return target.href;
  } catch {
    return null;
  }
}

export function visibleDeviceIDs(ids: readonly number[]): number[] {
  return [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))]
    .slice(0, maxIDs).sort((a, b) => a - b);
}

export function decodeDeviceStatusFrame(raw: unknown, subscribed: ReadonlySet<number>): DeviceStatuses | null {
  if (typeof raw !== 'string' || raw.length > maxFrameChars) return null;
  try {
    const frame = JSON.parse(raw);
    if (frame?.type !== 'snapshot' || !Array.isArray(frame.data) || frame.data.length > maxIDs) return null;
    const result = new Map<number, DeviceStatus>();
    for (const row of frame.data) {
      if (!row || typeof row !== 'object' || Object.keys(row).length !== 3 ||
        !Number.isSafeInteger(row.id) || !subscribed.has(row.id) || result.has(row.id) ||
        typeof row.online !== 'boolean' || (row.lastSeen !== null &&
          (typeof row.lastSeen !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(row.lastSeen) || !Number.isFinite(Date.parse(row.lastSeen))))) {
        return null;
      }
      result.set(row.id, { id: row.id, online: row.online, lastSeen: row.lastSeen });
    }
    return result;
  } catch {
    return null;
  }
}

export function overlayDeviceStatuses<T extends { id: number; online: boolean; heartbeatAt: string | null }>(
  rows: T[],
  live: DeviceStatuses | null,
): T[] {
  if (!live?.size) return rows;
  return rows.map((row) => {
    const update = live.get(row.id);
    // An omitted/out-of-scope device never inherits another device's status.
    // A snapshot only overlays explicitly included rows; REST remains baseline.
    if (!update || update.online === row.online && update.lastSeen === row.heartbeatAt) return row;
    return { ...row, online: update.online, heartbeatAt: update.lastSeen };
  });
}

function browserSocket(url: string): StreamSocket {
  const socket = new WebSocket(url);
  return {
    get onopen() { return null; },
    set onopen(handler) { socket.onopen = handler; },
    get onmessage() { return null; },
    set onmessage(handler) { socket.onmessage = handler; },
    get onclose() { return null; },
    set onclose(handler) { socket.onclose = handler; },
    send: (message) => socket.send(message),
    close: (code) => socket.close(code),
  };
}

export function startDeviceStatusStream({ href, token, ids, update, connect }: StreamOptions) {
  const address = deviceStatusSocketURL(href);
  const visible = visibleDeviceIDs(ids);
  const makeSocket = connect ?? (typeof WebSocket === 'undefined' ? undefined : browserSocket);
  if (!address || !token || !visible.length || !makeSocket) return () => {};
  const subscribed = new Set(visible);
  let current: StreamSocket | undefined;
  let alive = true;
  let watchdog: Timer | undefined;
  let retry: Timer | undefined;
  let attempts = 0;

  function disconnect() {
    clearTimeout(watchdog);
    watchdog = undefined;
    const socket = current;
    current = undefined;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    try { socket.close(1000); } catch { /* Already closing. */ }
  }

  function failed(code?: number) {
    disconnect();
    if (!alive) return;
    update(null);
    if ((code !== undefined && terminalCodes.has(code)) || attempts >= retryDelays.length) return;
    retry = setTimeout(() => { retry = undefined; open(); }, retryDelays[attempts++]);
  }

  function reset(ms: number) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => failed(), ms);
  }

  function open() {
    if (!alive || !address || !makeSocket) return;
    let socket: StreamSocket;
    let validFrames = 0;
    try { socket = makeSocket(address); } catch { failed(); return; }
    current = socket;
    reset(10_000);
    socket.onopen = () => {
      if (!alive || current !== socket) return;
      try { socket.send(JSON.stringify({ type: 'authenticate', token, ids: visible })); }
      catch { failed(); return; }
      reset(10_000);
    };
    socket.onmessage = ({ data }) => {
      if (!alive || current !== socket) return;
      const snapshot = decodeDeviceStatusFrame(data, subscribed);
      if (snapshot === null) return;
      // Do not reset the retry budget after a single frame on a flapping socket.
      if (++validFrames === 3) attempts = 0;
      update(snapshot);
      reset(8_000);
    };
    socket.onclose = ({ code }) => { if (alive && current === socket) failed(code); };
  }

  open();
  return () => { alive = false; clearTimeout(retry); disconnect(); };
}
