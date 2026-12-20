// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeDeviceStatusFrame, deviceStatusSocketURL, overlayDeviceStatuses, startDeviceStatusStream, visibleDeviceIDs,
} from '../src/features/devices/status-stream';
import { useDeviceStatus } from '../src/features/devices/use-device-status';

const timestamp = '2026-01-01T10:00:00Z';
const frame = (...rows: { id: number; online: boolean; lastSeen: string | null }[]) =>
  JSON.stringify({ type: 'snapshot', data: rows });
const update = { id: 2, online: true, lastSeen: timestamp };
const target = 'https://qa.example.test/console?private=ignored';

class FakeSocket {
  static opened: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor(readonly url: string) { FakeSocket.opened.push(this); }
  frame(text: string) { this.onmessage?.({ data: text }); }
  simulateClose(code: number) { this.onclose?.({ code }); }
}

function start() {
  FakeSocket.opened = [];
  const changed = vi.fn();
  const close = startDeviceStatusStream({
    href: target, token: 'test-token', ids: [2, 1, 2, 0],
    update: changed, connect: (address) => new FakeSocket(address),
  });
  return { changed, close, socket: FakeSocket.opened[0] };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('device list live status', () => {
  it('uses only same-origin WSS or exact loopback development addresses', () => {
    expect(deviceStatusSocketURL(target)).toBe('wss://qa.example.test/admin/opsDevice/status/ws');
    expect(deviceStatusSocketURL('https://qa.example.test:8443/other/path')).toBe('wss://qa.example.test:8443/admin/opsDevice/status/ws');
    expect(deviceStatusSocketURL('http://127.0.0.1:8000/admin')).toBe('ws://127.0.0.1:8000/admin/opsDevice/status/ws');
    for (const blocked of ['http://192.0.2.1', 'http://localhost.example.test', 'https://u:pw@qa.example.test', 'bad://qa', '%']) {
      expect(deviceStatusSocketURL(blocked)).toBeNull();
    }
  });

  it('limits visible ids and rejects unexpected identifiers, fields, duplicates and types', () => {
    expect(visibleDeviceIDs([0, 3.2, 1, 3, 1, NaN, Number.MAX_SAFE_INTEGER + 1])).toEqual([1, 3]);
    expect(visibleDeviceIDs(Array.from({ length: 150 }, (_, i) => i + 1))).toHaveLength(100);
    const allowed = new Set([1, 2]);
    for (const invalid of [
      frame({ ...update, id: 3 }), frame(update, update), frame({ ...update, lastSeen: 'yesterday' }),
      JSON.stringify({ type: 'snapshot', data: [{ ...update, token: 'not-status' }] }),
      JSON.stringify({ type: 'snapshot', data: [{ ...update, online: 'true' }] }),
      '{}', new Uint8Array([0]), ' '.repeat(16 * 1024 + 1),
    ]) expect(decodeDeviceStatusFrame(invalid, allowed)).toBeNull();
    expect(decodeDeviceStatusFrame(frame(update), allowed)?.get(2)).toEqual(update);
  });

  it('overlays only included rows and never mutates REST data or guesses omitted statuses', () => {
    const baseline = [{ id: 1, online: false, heartbeatAt: null }, { id: 2, online: false, heartbeatAt: null }];
    const live = decodeDeviceStatusFrame(frame(update), new Set([1, 2]));
    const merged = overlayDeviceStatuses(baseline, live);
    expect(merged[0]).toBe(baseline[0]);
    expect(merged[1]).toEqual({ id: 2, online: true, heartbeatAt: timestamp });
    expect(baseline[1]).toEqual({ id: 2, online: false, heartbeatAt: null });
    expect(overlayDeviceStatuses(baseline, decodeDeviceStatusFrame(frame(), new Set([1, 2])))).toBe(baseline);
  });

  it('keeps bearer and subscription out of the URL and falls back on lost authorization', () => {
    vi.useFakeTimers();
    const { socket, changed, close } = start();
    expect(socket.url).toBe('wss://qa.example.test/admin/opsDevice/status/ws');
    socket.onopen?.();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: 'authenticate', token: 'test-token', ids: [1, 2] });
    socket.frame(frame(update));
    expect(changed.mock.lastCall?.[0].get(2)).toEqual(update);
    socket.simulateClose(1008);
    expect(changed).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.opened).toHaveLength(1);
    close();
  });

  it('bounds timeouts and transient reconnects, and rejects late frames', () => {
    vi.useFakeTimers();
    const { socket, changed, close } = start();
    const late = socket.onmessage!;
    socket.onopen?.();
    socket.frame(frame(update));
    vi.advanceTimersByTime(8_000);
    expect(changed).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.opened).toHaveLength(2);
    late({ data: frame(update) });
    expect(changed).toHaveBeenLastCalledWith(null);
    for (const delay of [2000, 4000, 8000, 16000]) {
      FakeSocket.opened.at(-1)!.simulateClose(1006);
      vi.advanceTimersByTime(delay);
    }
    expect(FakeSocket.opened).toHaveLength(6);
    FakeSocket.opened.at(-1)!.simulateClose(1006);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.opened).toHaveLength(6);
    close();
  });

  it('changes socket on a new filter scope or token, immediately hiding prior state', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.opened = [];
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    function Probe({ scope, token }: { scope: string; token?: string }) {
      const current = useDeviceStatus(token, scope, [2]);
      return <output>{current?.get(2)?.online ? 'live' : 'baseline'}</output>;
    }
    try {
      await act(async () => root.render(<Probe scope="name=a" token="qa-token-a" />));
      const prior = FakeSocket.opened.at(-1)!;
      const arriveLate = prior.onmessage!;
      await act(async () => prior.frame(frame(update)));
      expect(el.textContent).toBe('live');
      await act(async () => root.render(<Probe scope="name=b" token="qa-token-a" />));
      expect(el.textContent).toBe('baseline');
      expect(prior.close).toHaveBeenCalledWith(1000);
      await act(async () => arriveLate({ data: frame(update) }));
      expect(el.textContent).toBe('baseline');
      const filtered = FakeSocket.opened.at(-1)!;
      await act(async () => filtered.frame(frame(update)));
      expect(el.textContent).toBe('live');
      await act(async () => root.render(<Probe scope="name=b" token="qa-token-b" />));
      expect(el.textContent).toBe('baseline');
      expect(filtered.close).toHaveBeenCalled();
      await act(async () => root.render(<Probe scope="name=b" />));
      expect(el.textContent).toBe('baseline');
      expect(FakeSocket.opened).toHaveLength(3);
    } finally {
      await act(async () => root.unmount());
      el.remove();
    }
  });
});
