// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Device, DeviceRow } from '../src/api/contracts';
import { TooltipProvider } from '../src/components/ui';
import { DeviceDetails } from '../src/features/devices/DeviceDetails';
import { DevicesPage } from '../src/features/devices/DevicesPage';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../src/state/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/state/session')>();
  return {
    ...actual,
    useSession: () => ({
      session: { id: 1, username: 'admin', token: 'fixture-token', expires: Math.floor(Date.now() / 1000) + 3600 },
      login: vi.fn(),
      logout: vi.fn(),
      invalidate: vi.fn(),
    }),
  };
});

vi.mock('../src/features/devices/use-device-status', () => ({
  useDeviceStatus: () => ({}),
}));

vi.mock('../src/features/inventory/ObservedInventoryPanel', () => ({
  DeviceObservedInventorySection: () => null,
}));

const superAccess = buildAccess(
  { isSuper: true, permissions: ['*'] },
  {
    list: [
      { id: 1, name: 'opsDevice', path: '/ops/device', meta: { type: 2, title: '设备管理' } },
    ],
  },
);

const readOnlyAccess = buildAccess(
  { isSuper: false, permissions: ['/opsDevice/list', '/opsDevice/view'] },
  {
    list: [
      { id: 1, name: 'opsDevice', path: '/ops/device', meta: { type: 2, title: '设备管理' } },
    ],
  },
);

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if ('url' in input && typeof input.url === 'string') return input.url;
  return String(input);
}

function jsonResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 0, message: 'OK', data, timestamp: Date.now() }),
  } as Response;
}

async function flush(ms = 25) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('Admin console device rename flow', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(
      'https://fixture.test/admin',
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('renames a device from DevicesPage table view using nameOnly payload', async () => {
    let currentName = '银河麒麟-md-pc';
    const editCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = resolveUrl(input);
      if (url.includes('/opsDevice/list')) {
        const list: DeviceRow[] = [
          {
            id: 1,
            groupId: 1,
            groupName: '默认分组',
            locationId: 0,
            departmentId: 0,
            name: currentName,
            hostname: 'md-pc',
            ip: '192.168.200.178',
            macAddress: 'AA:BB:CC:DD:EE:01',
            deviceType: 'desktop',
            osName: 'Kylin Linux Desktop V10',
            architecture: 'arm64',
            kernelVersion: '5.4.18',
            clientVersion: '0.1.0',
            location: '',
            heartbeatAt: '2026-12-21T10:00:00Z',
            monitorReportedAt: null,
            remark: '',
            status: 1,
            createdAt: '2026-12-20T00:00:00Z',
            updatedAt: '2026-12-21T10:00:00Z',
            online: true,
          },
        ];
        return jsonResponse({ list, page: 1, pageSize: 20, pageCount: 1, totalCount: 1 });
      }
      if (url.includes('/opsDevice/edit')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        editCalls.push({ url, body });
        currentName = String(body.name || currentName);
        return jsonResponse({ id: 1, name: currentName });
      }
      if (url.includes('/opsDeviceGroup/option')) return jsonResponse([]);
      if (url.includes('/opsLocation/option')) return jsonResponse({ list: [] });
      if (url.includes('/dept/option')) return jsonResponse({ list: [] });
      return jsonResponse({});
    }) as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={query}>
            <TooltipProvider>
              <AccessProvider access={superAccess}>
                <MemoryRouter initialEntries={['/devices?view=table']}>
                  <Routes>
                    <Route path="/devices" element={<DevicesPage />} />
                  </Routes>
                </MemoryRouter>
              </AccessProvider>
            </TooltipProvider>
          </QueryClientProvider>,
        );
      });
      await flush();

      const renameBtn = host.querySelector<HTMLButtonElement>('button[aria-label="修改名称 银河麒麟-md-pc"]');
      expect(renameBtn).not.toBeNull();

      await act(async () => {
        renameBtn!.click();
      });

      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      const input = dialog!.querySelector<HTMLInputElement>('input');
      expect(input).not.toBeNull();
      expect(input!.value).toBe('银河麒麟-md-pc');

      await act(async () => {
        setInputValue(input!, '  研发测试机-麒麟  ');
      });

      const submitBtn = dialog!.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitBtn).not.toBeNull();
      expect(submitBtn!.disabled).toBe(false);

      await act(async () => {
        submitBtn!.click();
      });
      await flush();

      expect(editCalls).toHaveLength(1);
      expect(editCalls[0].body).toEqual({
        id: 1,
        name: '研发测试机-麒麟',
        nameOnly: true,
      });
      expect(host.textContent).toContain('研发测试机-麒麟');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  it('renames a device from DeviceDetails and hides action without edit permission', async () => {
    let currentName = 'Windows11-DESKTOP-H919A45';
    const editCalls: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = resolveUrl(input);
      if (url.includes('/opsDevice/view')) {
        const device: Device = {
          id: 2,
          groupId: 1,
          groupName: '默认分组',
          locationId: 0,
          departmentId: 0,
          name: currentName,
          hostname: 'DESKTOP-H919A45',
          ip: '192.168.1.45',
          macAddress: 'AA:BB:CC:DD:EE:02',
          deviceType: 'desktop',
          osName: 'Windows 11',
          architecture: 'amd64',
          kernelVersion: '10.0.26200',
          clientVersion: '0.1.0',
          location: '',
          heartbeatAt: '2026-12-21T10:00:00Z',
          monitorReportedAt: null,
          remark: '',
          status: 1,
          createdAt: '2026-12-20T00:00:00Z',
          updatedAt: '2026-12-21T10:00:00Z',
        };
        return jsonResponse(device);
      }
      if (url.includes('/opsDevice/edit')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        editCalls.push(body);
        currentName = String(body.name || currentName);
        return jsonResponse({ id: 2, name: currentName });
      }
      return jsonResponse({ list: [] });
    }) as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    // 1. Read-only user does not see "修改名称"
    const roHost = document.createElement('div');
    document.body.appendChild(roHost);
    const roRoot = createRoot(roHost);
    const roQuery = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await act(async () => {
        roRoot.render(
          <QueryClientProvider client={roQuery}>
            <TooltipProvider>
              <AccessProvider access={readOnlyAccess}>
                <MemoryRouter initialEntries={['/devices/2']}>
                  <Routes>
                    <Route path="/devices/:id" element={<DeviceDetails />} />
                  </Routes>
                </MemoryRouter>
              </AccessProvider>
            </TooltipProvider>
          </QueryClientProvider>,
        );
      });
      await flush();
      expect(roHost.textContent).toContain('Windows11-DESKTOP-H919A45');
      expect(roHost.textContent).not.toContain('修改名称');
    } finally {
      await act(async () => {
        roRoot.unmount();
      });
    }

    // 2. Super admin can rename from DeviceDetails header
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={query}>
            <TooltipProvider>
              <AccessProvider access={superAccess}>
                <MemoryRouter initialEntries={['/devices/2']}>
                  <Routes>
                    <Route path="/devices/:id" element={<DeviceDetails />} />
                  </Routes>
                </MemoryRouter>
              </AccessProvider>
            </TooltipProvider>
          </QueryClientProvider>,
        );
      });
      await flush();

      const renameBtn = Array.from(host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('修改名称'),
      );
      expect(renameBtn).toBeDefined();

      await act(async () => {
        renameBtn!.click();
      });

      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      const input = dialog!.querySelector<HTMLInputElement>('input');
      expect(input).not.toBeNull();

      await act(async () => {
        setInputValue(input!, '测试工位-Win11');
      });

      await act(async () => {
        dialog!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      });
      await flush();

      expect(editCalls).toEqual([{ id: 2, name: '测试工位-Win11', nameOnly: true }]);
      expect(host.textContent).toContain('测试工位-Win11');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
