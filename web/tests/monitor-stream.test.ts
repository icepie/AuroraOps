import { afterEach, expect, it, vi } from 'vitest';
import { decodeServiceFrame, serviceSocketURL, startServiceStream, type ServiceStreamState } from '../src/features/monitor/service-stream';

const initialTime = '2026-12-20T08:02:00.000Z';
const frame = (sampleTime = initialTime) => JSON.stringify({
  type: 'snapshot',
  data: { scope: 'process', sampleTime, history: [{ sampleTime, cpuPercent: 12 }] },
});

class FixtureSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn();
}

function streamFixture(href = 'https://fixture.test/admin/#/monitor/service') {
  const states: ServiceStreamState[] = [];
  const sockets: FixtureSocket[] = [];
  const connect = vi.fn(() => {
    const socket = new FixtureSocket();
    sockets.push(socket);
    return socket;
  });
  const stop = startServiceStream({ href, token: 'test-only-credential', update: (value) => states.push(value), connect, random: () => .5 });
  return { states, sockets, connect, stop, current: () => states[states.length - 1] };
}

afterEach(() => vi.useRealTimers());

it('constructs same-origin WS/WSS URLs without credentials, query or hashes', () => {
  expect(serviceSocketURL('https://fixture.test/admin/?key=never-forward#/monitor/service')).toBe('wss://fixture.test/admin/monitor/service/ws');
  expect(serviceSocketURL('http://127.0.0.1:5190/admin')).toBe('ws://127.0.0.1:5190/admin/monitor/service/ws');
  expect(serviceSocketURL('http://[::1]:5190/admin')).toBe('ws://[::1]:5190/admin/monitor/service/ws');
  expect(serviceSocketURL('http://fixture.test/admin')).toBe('ws://fixture.test/admin/monitor/service/ws');
  expect(serviceSocketURL('ftp://fixture.test/admin')).toBeNull();
  const demo = streamFixture('ftp://fixture.test/admin');
  expect(demo.current().phase).toBe('insecure');
  expect(demo.connect).not.toHaveBeenCalled();
});

it('sends only one explicit authentication frame and accepts real bounded snapshots without fetch', () => {
  vi.useFakeTimers();
  const { sockets, connect, current, stop } = streamFixture();
  expect(connect).toHaveBeenCalledWith('wss://fixture.test/admin/monitor/service/ws');
  expect(current().phase).toBe('connecting');
  sockets[0].onopen?.();
  expect(sockets[0].send).toHaveBeenCalledExactlyOnceWith('{"type":"authenticate","token":"test-only-credential"}');
  sockets[0].onmessage?.({ data: frame() });
  expect(current()).toMatchObject({ phase: 'live', snapshot: { sampleTime: initialTime } });
  vi.advanceTimersByTime(5_000);
  sockets[0].onmessage?.({ data: frame('2026-12-20T08:02:05Z') });
  expect(current()).toMatchObject({ phase: 'live', snapshot: { sampleTime: '2026-12-20T08:02:05Z' } });
  stop();
  expect(sockets[0].close).toHaveBeenCalledWith(1000);
  expect(sockets[0].onmessage).toBeNull();
  vi.advanceTimersByTime(600_000);
  expect(connect).toHaveBeenCalledTimes(1);
});

it('ignores malformed or older snapshots and keeps the last sample when silence marks it stale', () => {
  vi.useFakeTimers();
  const { sockets, current, stop } = streamFixture();
  sockets[0].onopen?.();
  sockets[0].onmessage?.({ data: frame() });
  vi.advanceTimersByTime(15_500);
  sockets[0].onmessage?.({ data: '{"type":"snapshot","data":{"history":{}}}' });
  sockets[0].onmessage?.({ data: frame('2026-12-20T08:01:59Z') });
  vi.advanceTimersByTime(500);
  expect(current()).toMatchObject({ phase: 'reconnecting', snapshot: { sampleTime: initialTime } });
  expect(sockets[0].close).toHaveBeenCalledWith(1000);
  vi.advanceTimersByTime(1_000);
  sockets[1].onopen?.();
  sockets[1].onmessage?.({ data: frame('2026-12-20T08:02:05Z') });
  expect(current().phase).toBe('live');
  stop();
});

it('does not retry unauthorized or revoked streams, and drops their previous snapshots', () => {
  vi.useFakeTimers();
  const { sockets, current, connect, stop } = streamFixture();
  sockets[0].onopen?.();
  sockets[0].onmessage?.({ data: frame() });
  sockets[0].onerror?.();
  sockets[0].onclose?.({ code: 1008 });
  expect(current()).toEqual({ phase: 'forbidden', snapshot: null });
  vi.advanceTimersByTime(120_000);
  expect(connect).toHaveBeenCalledTimes(1);
  stop();
});

it('bounds repeated connection failures and cancels retry while leaving the page', () => {
  vi.useFakeTimers();
  const { sockets, connect, stop, current } = streamFixture();
  sockets[0].onclose?.({ code: 1006 });
  for (let i = 1; i <= 8; i++) {
    vi.advanceTimersToNextTimer();
    expect(sockets).toHaveLength(i + 1);
    sockets[i].onclose?.({ code: 1006 });
  }
  expect(current()).toEqual({ phase: 'offline', snapshot: null });
  vi.runAllTimers();
  expect(connect).toHaveBeenCalledTimes(9);
  stop();
  const removed = streamFixture();
  removed.sockets[0].onclose?.({ code: 1006 });
  removed.stop();
  vi.runAllTimers();
  expect(removed.connect).toHaveBeenCalledTimes(1);
});

it('rejects wrong frame types, binary, malformed and oversized frames', () => {
  for (const input of [null, 0, new Uint8Array(5), '{', '{"type":"hello","data":{}}', 'a'.repeat(262_145)]) {
    expect(decodeServiceFrame(input)).toBeNull();
  }
  expect(decodeServiceFrame(frame())?.history).toHaveLength(1);
});
