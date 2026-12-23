// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeDeviceStatusFrame, deviceStatusSocketURL, overlayDeviceStatuses, startDeviceStatusStream, visibleDeviceIDs,
} from '../src/features/devices/status-stream';
import { useDeviceStatus } from '../src/features/devices/use-device-status';
import { binaryDeviceStatusProtocol, decodeBinaryDeviceStatusFrame } from '../src/features/devices/status-binary';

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
  constructor(readonly url: string, readonly protocol?: string) { FakeSocket.opened.push(this); }
  frame(text: unknown) { this.onmessage?.({ data: text }); }
  simulateClose(code: number) { this.onclose?.({ code }); }
}

function start() {
  FakeSocket.opened = [];
  const changed = vi.fn();
  const close = startDeviceStatusStream({
    href: target, token: 'test-token', ids: [2, 1, 2, 0], preferBinary: false,
    update: changed, connect: (address) => new FakeSocket(address),
  });
  return { changed, close, socket: FakeSocket.opened[0] };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('device list live status', () => {
  it('uses same-origin WS/WSS and blocks embedded credentials or invalid URLs', () => {
    expect(deviceStatusSocketURL(target)).toBe('wss://qa.example.test/admin/opsDevice/status/ws');
    expect(deviceStatusSocketURL('https://qa.example.test:8443/other/path')).toBe('wss://qa.example.test:8443/admin/opsDevice/status/ws');
    expect(deviceStatusSocketURL('http://127.0.0.1:8000/admin')).toBe('ws://127.0.0.1:8000/admin/opsDevice/status/ws');
    expect(deviceStatusSocketURL('http://192.0.2.1/admin')).toBe('ws://192.0.2.1/admin/opsDevice/status/ws');
    for (const blocked of ['https://u:pw@qa.example.test', 'bad://qa', '%']) {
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


describe('binary device status v1', () => {
  const golden = '4144533100020000000000000001000000000000000000000000010000000103ffffffffffffffff';
  const empty = '414453310000';
  const buffers = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((pair) => parseInt(pair, 16))).buffer;
  const ids = new Set([1, 4294967297]);

  it('decodes the Go golden frame including high ID, missing, and negative timestamps', () => {
    const rows = decodeBinaryDeviceStatusFrame(buffers(golden), ids);
    expect(rows?.get(1)).toEqual({ id: 1, online: false, lastSeen: null });
    expect(rows?.get(4294967297)).toEqual({ id: 4294967297, online: true, lastSeen: '1969-12-31T23:59:59.999Z' });
    expect(decodeBinaryDeviceStatusFrame(buffers(empty), ids)?.size).toBe(0);
  });

  it('fails closed on version, range, flags, omission encoding, count, truncation and unauthorized IDs', () => {
    const reject = (offset: number, x: number) => {
      const bad = new Uint8Array(buffers(golden)); bad[offset] = x;
      expect(decodeBinaryDeviceStatusFrame(bad.buffer, ids)).toBeNull();
    };
    reject(3, 50); // Unsupported ADS version.
    reject(5, 1); // Count/length mismatch.
    reject(6, 32); // Unsafe integer ID.
    reject(14, 4); // Reserved flags.
    reject(22, 1); // Nonzero timestamp without presence flag.
    reject(32, 127); // Out-of-range timestamp.
    expect(decodeBinaryDeviceStatusFrame(buffers(golden).slice(0, -1), ids)).toBeNull();
    expect(decodeBinaryDeviceStatusFrame(buffers(golden), new Set([1]))).toBeNull();
    expect(decodeBinaryDeviceStatusFrame(golden, ids)).toBeNull();
  });

  it('does not downgrade after binary authentication, invalid frames, or policy rejection', () => {
    vi.useFakeTimers();
    FakeSocket.opened = [];
    const changed = vi.fn();
    const close = startDeviceStatusStream({ href: target, token: 'binary-token', ids: [...ids], workerFactory: false,
      connect: (url, protocol) => new FakeSocket(url, protocol), update: changed });
    const first = FakeSocket.opened[0];
    expect(first.protocol).toBe(binaryDeviceStatusProtocol);
    expect(new URL(first.url).search).toBe('');
    first.onopen?.();
    expect(JSON.parse(first.send.mock.lastCall![0]).token).toBe('binary-token');
    first.frame(buffers(golden));
    expect(changed.mock.lastCall?.[0].get(4294967297)?.online).toBe(true);
    first.frame(frame(update));
    expect(changed).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.opened).toHaveLength(1);
    close();
  });

  it('falls back once without credentials on an older server rejecting the upgrade', () => {
    vi.useFakeTimers();
    FakeSocket.opened = [];
    const changed = vi.fn();
    const close = startDeviceStatusStream({ href: target, token: 'legacy-token', ids: [2],
      connect: (url, protocol) => new FakeSocket(url, protocol), update: changed });
    const proposed = FakeSocket.opened[0];
    expect(proposed.protocol).toBe(binaryDeviceStatusProtocol);
    proposed.simulateClose(1006);
    expect(proposed.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    const legacy = FakeSocket.opened[1];
    expect(legacy.protocol).toBeUndefined();
    expect(legacy.url).toBe(proposed.url);
    legacy.onopen?.();
    legacy.frame(frame(update));
    expect(changed.mock.lastCall?.[0].get(2)).toEqual(update);
    legacy.simulateClose(1008);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.opened).toHaveLength(2);
    close();
  });
});
