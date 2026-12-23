// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_SETTINGS_STORAGE_KEY,
  loadDesktopSettings,
} from '../src/features/devices/desktop-settings';
import { DesktopWorkspace } from '../src/features/devices/DesktopWorkspace';
import { SessionProvider } from '../src/state/session';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockWebSocket {
  static OPEN = 1;
  static instances: MockWebSocket[] = [];
  readyState = 1;
  binaryType = 'arraybuffer';
  sent: string[] = [];
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.emit('open', {});
      this.emit('message', {
        data: JSON.stringify({
          CapturableList: ['DISPLAY1 (DXGI)', 'DISPLAY1 (GDI)'],
        }),
      });
      this.emit('message', {
        data: JSON.stringify({
          EncoderCapabilities: {
            options: [
              { value: 'mediafoundation', label: 'MediaFoundation (HW)' },
              { value: 'cpu', label: 'CPU (libx264)' },
            ],
          },
        }),
      });
      this.emit('message', {
        data: JSON.stringify({
          ClipboardCapabilities: {
            supported: true,
            read: true,
            write: true,
            formats: ['text/plain'],
          },
        }),
      });
    });
  }

  addEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emit(type: string, ev: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.readyState = 3;
  }
}

describe('DesktopWorkspace RDev remote control options', () => {
  const originalFetch = globalThis.fetch;
  const originalWS = globalThis.WebSocket;
  let container: HTMLDivElement;

  beforeEach(() => {
    MockWebSocket.instances = [];
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);

    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          code: 0,
          message: 'ok',
          data: {
            sessionId: 'sess-weylus-1',
            desktopProtocol: 'weylus',
            gpuWsPath: '/admin/opsDevice/desktop/gpu-ws',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    container.remove();
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWS;
    window.localStorage.clear();
  });

  it('renders RDev primary + GPU advanced control options and enforces pointerLock/globalMouse exclusivity', async () => {
    window.localStorage.setItem(
      'auroraops.session.v1',
      JSON.stringify({
        id: 1,
        username: 'admin',
        token: 'tok-test',
        expires: Math.floor(Date.now() / 1000) + 3600,
      }),
    );

    const queryClient = new QueryClient();
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <DesktopWorkspace
              device={{
                id: 2,
                name: 'Windows11-Test',
                ip: '192.168.1.20',
                os: 'windows',
                status: 1,
              }}
              online={true}
            />
          </SessionProvider>
        </QueryClientProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Open Display & Control options panel
    const toggleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('显示与控制'),
    );
    expect(toggleBtn).toBeTruthy();

    await act(async () => {
      toggleBtn!.click();
    });

    const panel = container.querySelector('[data-desktop-options-panel]');
    expect(panel).toBeTruthy();
    expect(panel!.textContent).toContain('刷新来源');
    expect(panel!.textContent).toContain('高级');
    expect(panel!.textContent).toContain('锁定指针');
    expect(panel!.textContent).toContain('整页鼠标');
    expect(panel!.textContent).toContain('剪贴板同步');

    // Mutual exclusion: enabling 锁定指针 then 整页鼠标 clears 锁定指针
    const pointerLockSwitch = panel!.querySelector('button[aria-label="锁定指针"]') as HTMLButtonElement;
    const globalMouseSwitch = panel!.querySelector('button[aria-label="整页鼠标"]') as HTMLButtonElement;
    expect(pointerLockSwitch.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      pointerLockSwitch.click();
    });
    expect(pointerLockSwitch.getAttribute('aria-checked')).toBe('true');
    expect(globalMouseSwitch.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      globalMouseSwitch.click();
    });
    expect(pointerLockSwitch.getAttribute('aria-checked')).toBe('false');
    expect(globalMouseSwitch.getAttribute('aria-checked')).toBe('true');

    // Expand GPU Advanced options
    const advBtn = Array.from(panel!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '高级',
    );
    expect(advBtn).toBeTruthy();
    await act(async () => {
      advBtn!.click();
    });

    const advRow = container.querySelector('[data-desktop-gpu-advanced]');
    expect(advRow).toBeTruthy();
    expect(advRow!.textContent).toContain('视频');
    expect(advRow!.textContent).toContain('低延迟');
    expect(advRow!.textContent).toContain('拉伸');
    expect(advRow!.textContent).toContain('鼠标');
    expect(advRow!.textContent).toContain('手写笔');
    expect(advRow!.textContent).toContain('触控');
    expect(advRow!.textContent).toContain('分辨率');
    expect(advRow!.textContent).toContain('帧率');
    expect(advRow!.textContent).toContain('最小压感');

    // Toggling 视频 off sends PauseVideo & frame_rate: 0
    const videoSwitch = advRow!.querySelector('button[aria-label="视频"]') as HTMLButtonElement;
    expect(videoSwitch.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      videoSwitch.click();
    });

    const ws = MockWebSocket.instances[0];
    expect(ws).toBeTruthy();
    expect(ws.sent.some((m) => m === '"PauseVideo"')).toBe(true);
    expect(ws.sent.some((m) => m.includes('"frame_rate":0'))).toBe(true);

    // Persisted settings load cleanly
    const persisted = loadDesktopSettings();
    expect(persisted.globalMouse).toBe(true);
    expect(persisted.pointerLock).toBe(false);
    expect(persisted.gpuEnableVideo).toBe(false);
    expect(persisted.gpuAdvancedOpen).toBe(true);
    expect(window.localStorage.getItem(DESKTOP_SETTINGS_STORAGE_KEY)).toBeTruthy();

    await act(async () => {
      root.unmount();
    });
  });
});
