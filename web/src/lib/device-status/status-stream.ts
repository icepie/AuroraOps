import { allowsCredentials } from '../../api/client';
import { binaryDeviceStatusProtocol, maxDeviceStatusRows } from './status-binary';
import { createBinaryStatusDecoder, type StatusWorkerFactory } from './status-decoder';

const maxIDs = maxDeviceStatusRows;
const maxFrameChars = 16 * 1024;
const retryDelays = [1000, 2000, 4000, 8000, 16000] as const;
const terminalCodes = new Set([1000, 1008, 4001, 4003, 4401, 4403]);

export type DeviceStatus = { id: number; online: boolean; lastSeen: string | null };
export type DeviceStatuses = ReadonlyMap<number, DeviceStatus>;
type Timer = ReturnType<typeof setTimeout>;
interface StreamSocket {
  readonly protocol?: string;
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
  connect?: (url: string, protocol?: string) => StreamSocket;
  preferBinary?: boolean;
  workerFactory?: StatusWorkerFactory | false;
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
    .slice(0, maxIDs)
    .sort((a, b) => a - b);
}

export function decodeDeviceStatusFrame(
  raw: unknown,
  subscribed: ReadonlySet<number>,
): DeviceStatuses | null {
  if (typeof raw !== 'string' || raw.length > maxFrameChars) return null;
  try {
    const frame = JSON.parse(raw);
    if (frame?.type !== 'snapshot' || !Array.isArray(frame.data) || frame.data.length > maxIDs) {
      return null;
    }
    const result = new Map<number, DeviceStatus>();
    for (const row of frame.data) {
      if (
        !row ||
        typeof row !== 'object' ||
        Object.keys(row).length !== 3 ||
        !Number.isSafeInteger(row.id) ||
        !subscribed.has(row.id) ||
        result.has(row.id) ||
        typeof row.online !== 'boolean' ||
        (row.lastSeen !== null &&
          (typeof row.lastSeen !== 'string' ||
            !/^\d{4}-\d{2}-\d{2}T/.test(row.lastSeen) ||
            !Number.isFinite(Date.parse(row.lastSeen))))
      ) {
        return null;
      }
      result.set(row.id, { id: row.id, online: row.online, lastSeen: row.lastSeen });
    }
    return result;
  } catch {
    return null;
  }
}

export function overlayDeviceStatuses<
  T extends { id: number; online: boolean; heartbeatAt: string | null },
>(rows: T[], live: DeviceStatuses | null): T[] {
  if (!live?.size) return rows;
  return rows.map((row) => {
    const update = live.get(row.id);
    // An omitted/out-of-scope device never inherits another device's status.
    // A snapshot only overlays explicitly included rows; REST remains baseline.
    if (!update || (update.online === row.online && update.lastSeen === row.heartbeatAt)) {
      return row;
    }
    return { ...row, online: update.online, heartbeatAt: update.lastSeen };
  });
}

function browserSocket(url: string, protocol?: string): StreamSocket {
  const socket = protocol ? new WebSocket(url, protocol) : new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  return {
    get protocol() {
      return socket.protocol;
    },
    get onopen() {
      return null;
    },
    set onopen(handler) {
      socket.onopen = handler;
    },
    get onmessage() {
      return null;
    },
    set onmessage(handler) {
      socket.onmessage = handler;
    },
    get onclose() {
      return null;
    },
    set onclose(handler) {
      socket.onclose = handler;
    },
    send: (message) => socket.send(message),
    close: (code) => socket.close(code),
  };
}

export function startDeviceStatusStream({
  href,
  token,
  ids,
  update,
  connect,
  preferBinary = true,
  workerFactory,
}: StreamOptions) {
  const address = deviceStatusSocketURL(href);
  const visible = visibleDeviceIDs(ids);
  const makeSocket = connect ?? (typeof WebSocket === 'undefined' ? undefined : browserSocket);
  if (!address || !token || !visible.length || !makeSocket) return () => {};
  const subscribed = new Set(visible);
  let current: StreamSocket | undefined;
  let decoder: ReturnType<typeof createBinaryStatusDecoder> | undefined;
  let alive = true;
  let watchdog: Timer | undefined;
  let retry: Timer | undefined;
  let attempts = 0;
  let offerBinary =
    preferBinary && typeof DataView === 'function' && typeof ArrayBuffer === 'function';

  function disconnect() {
    decoder?.stop();
    decoder = undefined;
    clearTimeout(watchdog);
    watchdog = undefined;
    const socket = current;
    current = undefined;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    try {
      socket.close(1000);
    } catch {
      /* Already closing. */
    }
  }

  function failed(code?: number) {
    disconnect();
    if (!alive) return;
    update(null);
    if ((code !== undefined && terminalCodes.has(code)) || attempts >= retryDelays.length) return;
    retry = setTimeout(() => {
      retry = undefined;
      open();
    }, retryDelays[attempts++]);
  }

  function reset(ms: number) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => failed(), ms);
  }

  function open() {
    if (!alive || !address || !makeSocket) return;
    let socket: StreamSocket;
    let validFrames = 0;
    let opened = false;
    let binary = false;
    const offered = offerBinary ? binaryDeviceStatusProtocol : undefined;
    function legacy() {
      if (!offered || opened || !alive || !offerBinary) return false;
      offerBinary = false;
      disconnect();
      // A server from before binary support may reject this upgrade without
      // any readable close code. This retry occurs before credentials were sent.
      retry = setTimeout(() => {
        retry = undefined;
        open();
      }, 0);
      return true;
    }
    try {
      socket = makeSocket(address, offered);
    } catch {
      if (!legacy()) failed();
      return;
    }
    current = socket;
    reset(10_000);
    const receive = (snapshot: DeviceStatuses | null) => {
      if (!alive || current !== socket) return;
      // Do not reinterpret a failed binary decoder or change transports after auth.
      if (snapshot === null) {
        if (binary) failed(1008);
        return;
      }
      if (++validFrames === 3) attempts = 0;
      update(snapshot);
      reset(8_000);
    };
    socket.onopen = () => {
      if (!alive || current !== socket) return;
      opened = true;
      if (socket.protocol && socket.protocol !== offered) {
        failed(1008);
        return;
      }
      binary = socket.protocol === binaryDeviceStatusProtocol;
      try {
        socket.send(JSON.stringify({ type: 'authenticate', token, ids: visible }));
      } catch {
        failed();
        return;
      }
      reset(10_000);
    };
    socket.onmessage = ({ data }) => {
      if (!alive || current !== socket) return;
      if (binary) {
        decoder ??= createBinaryStatusDecoder(subscribed, receive, workerFactory);
        decoder.submit(data);
      } else {
        receive(decodeDeviceStatusFrame(data, subscribed));
      }
    };
    socket.onclose = ({ code }) => {
      if (!alive || current !== socket) return;
      if (code === 1006 && legacy()) return;
      failed(code);
    };
  }

  open();
  return () => {
    alive = false;
    clearTimeout(retry);
    disconnect();
  };
}
