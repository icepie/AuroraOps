// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AirhandCanvas } from '../src/features/devices/airhand/AirhandCanvas';

class Socket extends EventTarget {
  static OPEN = 1;
  static current: Socket;
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
  constructor() {
    super();
    Socket.current = this;
  }
}

const connected = vi.fn();
const fallback = vi.fn();
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('VideoDecoder', class {});
  vi.stubGlobal('EncodedVideoChunk', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  root = createRoot(document.createElement('div'));
  act(() => root.render(
    <AirhandCanvas wsUrl="ws://localhost/test" token="test" controlEnabled={false}
      fit="fit" quality={{fps: 30, bitrateKbps: 4000, adaptive: true}}
      onConnected={connected} onFallbackRequired={fallback} />
  ));
  Socket.current.dispatchEvent(new Event('open'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('waits for a painted frame and falls back once when the media channel stalls', () => {
  expect(connected).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4000);
  expect(Socket.current.send).toHaveBeenCalledWith(JSON.stringify({ type: 'keyframe' }));
  vi.advanceTimersByTime(8000);
  Socket.current.dispatchEvent(new Event('error'));
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(Socket.current.close).toHaveBeenCalled();
});

it('cancels pending retries on disconnect', () => {
  act(() => root.render(null));
  expect(Socket.current.close).toHaveBeenCalled();
  vi.advanceTimersByTime(15000);
  expect(fallback).not.toHaveBeenCalled();
  expect(Socket.current.send).not.toHaveBeenCalledWith(JSON.stringify({ type: 'keyframe' }));
});
