// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceRow } from '../src/api/contracts';
import { TooltipProvider } from '../src/components/ui';
import { DevicesPage } from '../src/features/devices/DevicesPage';
import { DeviceTelemetryMonitor } from '../src/features/devices/DeviceTelemetryMonitor';
import { MAX_SCREEN_TILES, ScreenMonitorView } from '../src/features/devices/ScreenMonitorView';
import { DeptAdminPage } from '../src/features/admin/related';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';
import {
  clearStoredSession,
  loadStoredSession,
  saveStoredSession,
} from '../src/state/session';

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

function makeDevices(count: number): DeviceRow[] {
  return Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    return {
      id,
      groupId: 1,
      groupName: '核心机房',
      locationId: 10,
      departmentId: 20,
      locationName: '3F机房',
      locationPath: '华东园区 / 3F机房',
      name: `终端-${String(id).padStart(2, '0')}`,
      hostname: `host-${id}`,
      ip: `10.0.1.${id}`,
      macAddress: 'AA:BB:CC:DD:EE:01',
      deviceType: 'desktop',
      osName: id % 2 === 0 ? 'Kylin Linux Desktop V10' : 'Windows 11',
      architecture: id % 2 === 0 ? 'arm64' : 'amd64',
      kernelVersion: '5.10',
      clientVersion: '1.2.0',
      location: '华东园区',
      heartbeatAt: '2026-12-21T03:00:00Z',
      monitorReportedAt: null,
      remark: '',
      status: 1,
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
      online: id <= 35,
    };
  });
}

const superAccess = buildAccess(
  { isSuper: true, permissions: ['*'] },
  {
    list: [
      { id: 1, name: 'opsDevice', path: '/ops/device', meta: { type: 2, title: '设备管理' } },
      { id: 2, name: 'org_dept', path: '/org/dept', meta: { type: 2, title: '部门管理' } },
    ],
  },
);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('session persistence (remember me)', () => {
  it('persists session in localStorage when remembered and sessionStorage when not remembered', () => {
    const future = Math.floor(Date.now() / 1000) + 7200;
    saveStoredSession({ id: 7, username: 'ops', token: 'tok-local', expires: future }, true);
    expect(window.localStorage.getItem('auroraops.session.v1')).toContain('tok-local');
    expect(window.sessionStorage.getItem('auroraops.session.v1')).toBeNull();
    expect(loadStoredSession()?.token).toBe('tok-local');

    saveStoredSession({ id: 7, username: 'ops', token: 'tok-tab', expires: future }, false);
    expect(window.localStorage.getItem('auroraops.session.v1')).toBeNull();
    expect(window.sessionStorage.getItem('auroraops.session.v1')).toContain('tok-tab');
    expect(loadStoredSession()?.token).toBe('tok-tab');

    // Expired session is rejected and purged automatically
    saveStoredSession({ id: 7, username: 'ops', token: 'tok-old', expires: 1000 }, true);
    expect(loadStoredSession()).toBeNull();
    expect(window.localStorage.getItem('auroraops.session.v1')).toBeNull();

    clearStoredSession();
    expect(loadStoredSession()).toBeNull();
  });
});

describe('DevicesPage 3-view workspace, virtualization, 32-tile cap, and RDev monitor', () => {
  it('switches between table, virtualized RDev cards, and screen monitor while sharing selection and bulk bar', () => {
    const devices = makeDevices(30);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    query.setQueryData(
      ['devices', 1, { name: '', status: '', groupId: '', locationId: '', departmentId: '', page: 1, pageSize: 20 }],
      { list: devices, page: 1, pageSize: 20, pageCount: 2, totalCount: 30 },
    );
    query.setQueryData(['ops-location-options', 1], {
      list: [{ id: 10, pid: 0, name: '华东园区', path: '华东园区', label: '华东园区', value: 10 }],
    });
    query.setQueryData(['device-department-options', 1], {
      list: [{ value: 20, label: '研发部' }],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <QueryClientProvider client={query}>
          <TooltipProvider>
            <MemoryRouter initialEntries={['/devices']}>
              <AccessProvider access={superAccess}>
                <Routes>
                  <Route path="/devices" element={<DevicesPage />} />
                  <Route path="/ops/batch" element={<div data-testid="batch-dest">Batch</div>} />
                </Routes>
              </AccessProvider>
            </MemoryRouter>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });

    // Collapsible dual-tree sidebar renders
    expect(container.querySelector('[data-device-scope-sidebar]')).not.toBeNull();
    expect(container.textContent).toContain('位置');
    expect(container.textContent).toContain('部门');

    // Switch to Card view (30 devices triggers virtualized grid)
    const cardBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '卡片')!;
    act(() => cardBtn.click());
    const cardGrid = container.querySelector('[data-device-card-grid]');
    expect(cardGrid).not.toBeNull();
    expect(cardGrid?.getAttribute('data-virtualized')).toBe('true');

    // Select a card checkbox -> Bulk Action Bar appears with WOL, Reboot, Shutdown, and Batch Execute
    const firstCardCheckbox = container.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="选择设备"]')!;
    act(() => firstCardCheckbox.click());
    const bulkBar = container.querySelector('[data-device-bulk-bar]');
    expect(bulkBar).not.toBeNull();
    expect(bulkBar?.textContent).toContain('已选 1 台设备');
    expect(bulkBar?.textContent).toContain('批量唤醒 (WOL)');
    expect(bulkBar?.textContent).toContain('批量重启');
    expect(bulkBar?.textContent).toContain('批量关机');
    expect(bulkBar?.textContent).toContain('批量执行');

    // Switch to Screen Monitor view (auto-joins visible devices without manual selection)
    const monitorBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '屏幕监控')!;
    act(() => monitorBtn.click());
    expect(container.querySelector('[data-screen-monitor-view]')).not.toBeNull();
    expect(container.textContent).toContain(`30 / ${MAX_SCREEN_TILES} 路同屏`);

    act(() => root.unmount());
  });

  it('strictly caps ScreenMonitorView at 32 simultaneous tiles and blocks the 33rd device', () => {
    const devices = makeDevices(34);
    let watched = devices.slice(0, 32).map((d) => d.id);
    const onChange = vi.fn((next: number[]) => {
      watched = next;
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <TooltipProvider>
          <MemoryRouter>
            <ScreenMonitorView devices={devices} watchedIds={watched} onChangeWatchedIds={onChange} />
          </MemoryRouter>
        </TooltipProvider>,
      );
    });

    expect(container.querySelectorAll('[data-screen-tile]').length).toBe(32);

    // Open picker and try to add 33rd device
    const openPicker = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('添加监控设备'),
    )!;
    act(() => openPicker.click());

    const device33Btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('终端-33'),
    )!;
    act(() => device33Btn.click());

    expect(onChange).not.toHaveBeenCalled();
    expect(container.textContent).toContain('最多同时查看 32 路画面');

    act(() => root.unmount());
  });

  it('renders RDev-style DeviceTelemetryMonitor default view and DeptAdminPage interactive tree workspace', () => {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    query.setQueryData(['admin-depts', 1], {
      list: [
        { id: 1, pid: 0, name: '技术中心', code: 'TECH', type: '', leader: '张三', phone: '13800000001', email: 'tech@example.com', level: 1, tree: '', sort: 10, status: 1 },
        { id: 2, pid: 1, name: '运维组', code: 'OPS', type: '', leader: '李四', phone: '', email: '', level: 2, tree: 'tr_1 ', sort: 10, status: 1 },
      ],
    });
    const device = makeDevices(1)[0];

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <QueryClientProvider client={query}>
          <TooltipProvider>
            <MemoryRouter>
              <AccessProvider access={superAccess}>
                <DeviceTelemetryMonitor device={device} online={true} />
                <DeptAdminPage />
              </AccessProvider>
            </MemoryRouter>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });

    // RDev MonitorInfoBar & 4 core chart cards
    expect(container.textContent).toContain('默认平铺');
    expect(container.textContent).toContain('分页签');
    expect(container.textContent).toContain('处理器使用率');
    expect(container.textContent).toContain('内存使用');
    expect(container.textContent).toContain('磁盘吞吐');
    expect(container.textContent).toContain('网络带宽');

    // DeptAdminPage interactive tree workspace
    expect(container.textContent).toContain('架构视图');
    expect(container.textContent).toContain('组织部门');
    expect(container.textContent).toContain('技术中心');
    expect(container.textContent).toContain('运维组');
    expect(container.textContent).toContain('查看设备');

    act(() => root.unmount());
  });
});
