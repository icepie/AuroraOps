import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeBinaryDeviceStatusFrame, binaryDeviceStatusProtocol } from '../src/features/devices/status-binary';
import { createBinaryStatusDecoder, type StatusDecodeRequest } from '../src/features/devices/status-decoder';
import { startDeviceStatusStream } from '../src/features/devices/status-stream';

const golden = '4144533100020000000000000001000000000000000000000000010000000103ffffffffffffffff';
const bytes = () => Uint8Array.from(golden.match(/../g)!.map((pair) => parseInt(pair, 16))).buffer;
const ids = new Set([1, 4294967297]);
const expected = () => decodeBinaryDeviceStatusFrame(bytes(), ids);

class FakeWorker {
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn<(request: StatusDecodeRequest) => void>();
  terminate = vi.fn();

  reply(request: StatusDecodeRequest) {
    this.onmessage?.({ data: {
      seq: request.seq,
      snapshot: decodeBinaryDeviceStatusFrame(request.raw, new Set(request.ids)),
    } });
  }
}

afterEach(() => vi.useRealTimers());

describe('device status Worker', () => {
  it('only posts bounded bytes and ids; serializes queued work without applying stale replies', () => {
    const worker = new FakeWorker();
    const update = vi.fn();
    const decoder = createBinaryStatusDecoder(ids, update, () => worker);
    const late = worker.onmessage!;
    decoder.submit(bytes());
    decoder.submit(bytes());
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    const first = worker.postMessage.mock.calls[0][0];
    expect(Object.keys(first).sort()).toEqual(['ids', 'raw', 'seq']);
    expect(first.raw.byteLength).toBe(40);
    expect(first.ids).toEqual([...ids]);
    late({ data: { seq: 42, snapshot: expected() } });
    expect(update).not.toHaveBeenCalled();
    worker.reply(first);
    expect(update).toHaveBeenCalledWith(expected());
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    const second = worker.postMessage.mock.calls[1][0];
    late({ data: { seq: first.seq, snapshot: null } });
    expect(update).toHaveBeenCalledTimes(1);
    decoder.stop();
    late({ data: { seq: second.seq, snapshot: expected() } });
    expect(update).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('uses the same synchronous validation when Worker unavailable or disabled', () => {
    for (const factory of [false as const, () => { throw new Error('module workers blocked'); }]) {
      const update = vi.fn();
      const decoder = createBinaryStatusDecoder(ids, update, factory);
      decoder.submit(bytes());
      expect(update).toHaveBeenLastCalledWith(expected());
      const corrupt = new Uint8Array(bytes());
      corrupt[3] = 50;
      decoder.submit(corrupt.buffer);
      expect(update).toHaveBeenLastCalledWith(null);
      decoder.stop();
    }
  });

  it('resolves a stalled work queue synchronously and never applies replies after switching', () => {
    vi.useFakeTimers();
    const worker = new FakeWorker();
    const update = vi.fn();
    const decoder = createBinaryStatusDecoder(ids, update, () => worker);
    const late = worker.onmessage!;
    decoder.submit(bytes());
    decoder.submit(bytes());
    expect(update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(499);
    expect(update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(update.mock.calls).toEqual([[expected()], [expected()]]);
    late({ data: { seq: 1, snapshot: null } });
    expect(update).toHaveBeenCalledTimes(2);
    decoder.stop();
  });

  it('fails closed on malformed payload without passing it to a worker', () => {
    const worker = new FakeWorker();
    const update = vi.fn();
    const decoder = createBinaryStatusDecoder(ids, update, () => worker);
    decoder.submit(new ArrayBuffer(1707));
    decoder.submit('unexpected');
    expect(update.mock.calls).toEqual([[null], [null]]);
    expect(worker.postMessage).not.toHaveBeenCalled();
    decoder.stop();
  });

  it('tears down pending decode on WSS policy close, ignoring queued stale replies', () => {
    const worker = new FakeWorker();
    const update = vi.fn();
    const socket = {
      protocol: binaryDeviceStatusProtocol,
      onopen: null as (() => void) | null,
      onmessage: null as ((event: {data: unknown}) => void) | null,
      onclose: null as ((event: {code: number}) => void) | null,
      send: vi.fn(),
      close: vi.fn(),
    };
    const stop = startDeviceStatusStream({ href: 'https://secure.example.test/admin', token: 'test-auth-token',
      ids: [...ids], workerFactory: () => worker, connect: () => socket, update });
    socket.onopen?.();
    expect(JSON.parse(socket.send.mock.calls[0][0]).token).toBe('test-auth-token');
    socket.onmessage?.({ data: bytes() });
    const request = worker.postMessage.mock.calls[0][0];
    const late = worker.onmessage!;
    socket.onclose?.({ code: 1008 });
    expect(update).toHaveBeenLastCalledWith(null);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    late({ data: { seq: request.seq, snapshot: expected() } });
    expect(update).toHaveBeenCalledTimes(1);
    stop();
  });
});
