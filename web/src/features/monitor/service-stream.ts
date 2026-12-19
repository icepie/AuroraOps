import { allowsCredentials } from '../../api/client';
import { decodeService, type ServiceMetrics } from './data';

const path = '/admin/monitor/service/ws';
const staleMs = 16_000;
const connectMs = 10_000;
const maxRetries = 8;
const maxFrameChars = 256 * 1024;
const loopback = ['localhost', '127.0.0.1', '[::1]'];

export type ServiceStreamPhase = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'forbidden' | 'insecure' | 'unsupported';
export type ServiceStreamState = { phase: ServiceStreamPhase; snapshot: ServiceMetrics | null };
interface StreamSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(message: string): void;
  close(code?: number): void;
}
interface StreamOptions {
  href: string;
  token: string;
  update(state: ServiceStreamState): void;
  connect?: (address: string) => StreamSocket;
  delay?: (action: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
  random?: () => number;
}

export function serviceSocketURL(href: string): string | null {
  const current = new URL(href);
  if (!allowsCredentials(current) || current.protocol !== 'https:' && !loopback.includes(current.hostname)) return null;
  const target = new URL(path, current.origin);
  target.protocol = current.protocol === 'https:' ? 'wss:' : 'ws:';
  return target.href;
}

export function decodeServiceFrame(raw: unknown): ServiceMetrics | null {
  if (typeof raw !== 'string' || raw.length > maxFrameChars) return null;
  try {
    const payload = JSON.parse(raw);
    if (!payload || payload.type !== 'snapshot' || !Array.isArray(payload.data?.history)) return null;
    return decodeService(payload.data);
  } catch {
    return null;
  }
}

export function startServiceStream(options: StreamOptions) {
  const { href, token, update, delay = setTimeout, cancel = clearTimeout, random = Math.random } = options;
  const address = serviceSocketURL(href);
  if (!address) {
    update({ phase: 'insecure', snapshot: null });
    return () => {};
  }
  const makeSocket = options.connect ?? (typeof WebSocket === 'undefined' ? undefined :
    (url: string): StreamSocket => {
      const socket = new WebSocket(url);
      return {
        get onopen() { return null; },
        set onopen(handler) { socket.onopen = handler; },
        get onmessage() { return null; },
        set onmessage(handler) { socket.onmessage = handler; },
        get onclose() { return null; },
        set onclose(handler) { socket.onclose = handler; },
        get onerror() { return null; },
        set onerror(handler) { socket.onerror = handler; },
        send: (message) => socket.send(message),
        close: (code) => socket.close(code),
      };
    });
  if (!makeSocket) {
    update({ phase: 'unsupported', snapshot: null });
    return () => {};
  }

  let activeSocket: StreamSocket | undefined;
  let active = true;
  let attempts = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let snapshot: ServiceMetrics | null = null;
  const announce = (phase: ServiceStreamPhase) => { if (active) update({ phase, snapshot }); };

  function closeSocket() {
    if (watchdog !== undefined) cancel(watchdog);
    watchdog = undefined;
    const socket = activeSocket;
    activeSocket = undefined;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try { socket.close(1000); } catch { /* Socket already closed. */ }
    }
  }

  function reconnect(code = 1006) {
    closeSocket();
    if (!active) return;
    if (code === 1008 || code === 4401 || code === 4403 || code === 4001 || code === 4003) {
      snapshot = null;
      announce('forbidden');
      return;
    }
    if (attempts >= maxRetries) {
      announce('offline');
      return;
    }
    const interval = Math.min(30_000, Math.round(1_000 * 2 ** attempts * (.85 + random() * .3)));
    attempts++;
    announce('reconnecting');
    retry = delay(() => { retry = undefined; open(); }, interval);
  }

  function resetWatchdog(ms: number) {
    if (watchdog !== undefined) cancel(watchdog);
    watchdog = delay(() => { watchdog = undefined; reconnect(); }, ms);
  }

  function open() {
    if (!active || !address || !makeSocket) return;
    let socket: StreamSocket;
    try { socket = makeSocket(address); } catch { reconnect(); return; }
    activeSocket = socket;
    resetWatchdog(connectMs);
    socket.onopen = () => {
      if (activeSocket !== socket || !active) return;
      try {
        socket.send(JSON.stringify({ type: 'authenticate', token }));
      } catch {
        reconnect();
        return;
      }
      resetWatchdog(connectMs);
    };
    socket.onmessage = ({ data }) => {
      if (activeSocket !== socket || !active) return;
      const next = decodeServiceFrame(data);
      if (!next || snapshot && Date.parse(next.sampleTime) < Date.parse(snapshot.sampleTime)) return;
      snapshot = next;
      attempts = 0;
      announce('live');
      resetWatchdog(staleMs);
    };
    socket.onclose = ({ code }) => {
      if (activeSocket === socket && active) reconnect(code);
    };
    // A browser reports error before close. Wait for the close code so a policy
    // rejection is not mistaken for transient network failure. Watchdog bounds it.
    socket.onerror = () => {};
  }

  announce('connecting');
  open();
  return () => {
    active = false;
    if (retry !== undefined) cancel(retry);
    retry = undefined;
    closeSocket();
    snapshot = null;
  };
}
