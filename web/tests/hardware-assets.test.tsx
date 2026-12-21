// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../src/components/ui';
import { HardwareAssetsPage } from '../src/features/inventory/HardwareAssetsPage';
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

const superAccess = buildAccess(
  { isSuper: true, permissions: ['*'] },
  {
    list: [
      { id: 1, name: 'opsHardware', path: '/ops/hardware', meta: { type: 2, title: '硬件管理' } },
      { id: 2, name: 'opsDevice', path: '/ops/device', meta: { type: 2, title: '设备管理' } },
    ],
  },
);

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

async function flush(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe('HardwareAssetsPage 4-tab workbench (overview, components/peripherals, manual ledger, audit)', () => {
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

  it('renders KPI summary, switches all 4 tabs, opens hardware drawer, and triggers on-demand collect', async () => {
    const collectCalls: number[][] = [];
    const ackCalls: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = resolveUrl(input);
      if (url.includes('/opsHardware/summary')) {
        return jsonResponse({
          deviceTotal: 2,
          onlineCount: 2,
          collectedCount: 2,
          completeCount: 2,
          partialCount: 0,
          uncollectedCount: 0,
          totalPhysicalCores: 16,
          totalLogicalCores: 16,
          totalMemoryBytes: 32 * 1024 * 1024 * 1024,
          totalDiskBytes: 1500 * 1024 * 1024 * 1024,
          totalGpuCount: 1,
          usbStorageCount: 1,
          printerCount: 1,
          opticalDriveCount: 1,
          usbDeviceCount: 2,
          unackedChangeCount: 1,
          manualAssetCount: 1,
          expiringWarrantyCount: 1,
          expiredWarrantyCount: 0,
          archDistribution: { arm64: 1, amd64: 1 },
        });
      }
      if (url.includes('/opsHardware/overview')) {
        return jsonResponse({
          list: [
            {
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              hostname: 'md-pc',
              ip: '192.168.200.178',
              online: true,
              osName: 'Kylin V10 SP1',
              architecture: 'arm64',
              cpu: 'Phytium D3000 · 8 核 8 线程',
              gpu: 'Moore Threads MTT S30',
              memory: '16 GiB',
              disk: 'NVMe 512 GiB',
              peripheralsSummary: '移动存储×1 · 打印机×1 · 光驱×1',
              peripheralCount: 3,
              completeness: 'complete',
              lastCollectedAt: '2026-12-21T10:00:00Z',
              unackedChangeCount: 1,
              manualAssetCount: 1,
            },
          ],
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 1,
        });
      }
      if (url.includes('/opsAsset/items')) {
        return jsonResponse({
          list: [
            {
              id: 101,
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              hostname: 'md-pc',
              ip: '192.168.200.178',
              locationId: 0,
              locationPath: '研发中心',
              departmentId: 0,
              category: 'usb_storage',
              itemKey: '0951:1666:KINGSTON01',
              displayName: '移动存储 Kingston DataTraveler 64G',
              specSummary: '64 GiB · USB 3.0 (5 Gbps)',
              serialNo: 'KINGSTON01',
              source: 'linux:sysfs_usb',
              quality: 'observed',
              state: 'active',
              lastSnapshotId: 'snap-1',
              observedAt: '2026-12-21T10:00:00Z',
              updatedAt: '2026-12-21T10:00:00Z',
            },
          ],
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 1,
        });
      }
      if (url.includes('/opsAsset/list')) {
        return jsonResponse({
          list: [
            {
              id: 501,
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              assetCode: 'AO-PRT-001',
              assetType: 'printer',
              assetName: '办公区惠普激光打印机',
              brand: 'HP',
              model: 'M403dn',
              serialNo: 'HP-SN-8899',
              custodian: '张运维',
              warrantyExpireAt: '2027-01-10',
            },
          ],
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 1,
        });
      }
      if (url.includes('/opsAsset/changes/ack')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        ackCalls.push(body);
        return jsonResponse({ updated: 1 });
      }
      if (url.includes('/opsAsset/changes')) {
        return jsonResponse({
          list: [
            {
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              snapshotId: 'snap-2',
              collectedAt: '2026-12-21T10:05:00Z',
              receivedAt: '2026-12-21T10:05:01Z',
              completeness: 'complete',
              isBaseline: false,
              changeSummary: '新增 1 个移动存储',
              addedCount: 1,
              removedCount: 0,
              modifiedCount: 0,
              unackedCount: 1,
              events: [
                {
                  id: 9001,
                  deviceId: 1,
                  snapshotId: 'snap-2',
                  prevSnapshotId: 'snap-1',
                  category: 'usb_storage',
                  itemKey: '0951:1666:KINGSTON01',
                  changeType: 'added',
                  fieldLabel: '移动存储 Kingston DataTraveler 64G',
                  beforeValue: '',
                  afterValue: '64 GiB',
                  beforeState: 'none',
                  afterState: 'value',
                  source: 'linux:sysfs_usb',
                  occurredAt: '2026-12-21T10:05:00Z',
                  ackStatus: 'unacked',
                },
              ],
            },
          ],
        });
      }
      if (url.includes('/opsAsset/deviceInventory')) {
        return jsonResponse({
          deviceId: 1,
          latestSnapshot: {
            id: 2,
            deviceId: 1,
            deviceUuid: 'uuid-1',
            snapshotId: 'snap-2',
            schemaVersion: 1,
            trigger: 'admin_refresh',
            completeness: 'complete',
            clientCore: 'rust',
            clientGui: 'cpui',
            clientVersion: '0.1.0',
            collectedAt: '2026-12-21T10:05:00Z',
            receivedAt: '2026-12-21T10:05:01Z',
            isBaseline: false,
            hasChanges: true,
            changeSummary: '新增 1 个移动存储',
            addedCount: 1,
            removedCount: 0,
            modifiedCount: 0,
          },
          observedItems: [
            {
              id: 1,
              deviceId: 1,
              category: 'optical_drive',
              itemKey: 'sr:sr0',
              displayName: '光驱 HL-DT-ST DVDRAM',
              specSummary: 'sr0 · SATA · CD-R/DVD',
              attributesJson: JSON.stringify({ deviceName: 'sr0', busType: 'SATA' }),
              source: 'linux:sysfs_sr',
              quality: 'observed',
              state: 'active',
              lastSnapshotId: 'snap-2',
              observedAt: '2026-12-21T10:05:00Z',
              updatedAt: '2026-12-21T10:05:00Z',
            },
          ],
          manualAssets: [],
          changeBatches: [],
        });
      }
      if (url.includes('/opsAsset/collect')) {
        const body = JSON.parse(String(init?.body || '{}')) as { ids?: number[] };
        collectCalls.push(body.ids ?? []);
        return jsonResponse({
          total: 1,
          succeeded: 1,
          failed: 0,
          results: [{ deviceId: 1, deviceName: '银河麒麟-md-pc', ok: true, code: 'ok', message: '已完成硬件与外设采集' }],
        });
      }
      return jsonResponse({ list: [] });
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
                <MemoryRouter initialEntries={['/ops/hardware']}>
                  <Routes>
                    <Route path="/ops/hardware" element={<HardwareAssetsPage />} />
                  </Routes>
                </MemoryRouter>
              </AccessProvider>
            </TooltipProvider>
          </QueryClientProvider>,
        );
      });
      await flush();

      // KPI + overview table with peripherals badge
      expect(host.textContent).toContain('外设资产 (USB/打印/光驱)');
      expect(host.textContent).toContain('移动存储×1 · 打印机×1 · 光驱×1');

      // Trigger single-device collect
      const collectBtn = host.querySelector<HTMLButtonElement>('button[aria-label="立即采集 银河麒麟-md-pc"]');
      expect(collectBtn).not.toBeNull();
      await act(async () => {
        collectBtn!.click();
      });
      await flush();
      expect(collectCalls).toEqual([[1]]);

      // Open hardware drawer and inspect optical drive
      const drawerBtn = host.querySelector<HTMLButtonElement>('button[aria-label="查看硬件档案 银河麒麟-md-pc"]');
      expect(drawerBtn).not.toBeNull();
      await act(async () => {
        drawerBtn!.click();
      });
      await flush();
      expect(document.body.textContent).toContain('光驱 HL-DT-ST DVDRAM');

      const closeBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭窗口"]');
      await act(async () => {
        closeBtn?.click();
      });
      await flush();

      // Switch to Tab 2: 部件与外设清单
      const compTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes('部件与外设清单'),
      );
      expect(compTab).toBeDefined();
      await act(async () => {
        compTab!.click();
      });
      await flush();
      expect(host.textContent).toContain('Kingston DataTraveler 64G');

      // Switch to Tab 3: 手工台账
      const manualTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes('手工台账'),
      );
      expect(manualTab).toBeDefined();
      await act(async () => {
        manualTab!.click();
      });
      await flush();
      expect(host.textContent).toContain('AO-PRT-001');
      expect(host.textContent).toContain('办公区惠普激光打印机');

      // Switch to Tab 4: 变更审计 & verify ack flow
      const auditTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes('变更审计'),
      );
      expect(auditTab).toBeDefined();
      await act(async () => {
        auditTab!.click();
      });
      await flush();
      expect(host.textContent).toContain('待核查 1 项');
      const ackBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('核查确认'),
      );
      expect(ackBtn).toBeDefined();
      await act(async () => {
        ackBtn!.click();
      });
      await flush();
      const submitAck = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]');
      expect(submitAck).not.toBeNull();
      await act(async () => {
        submitAck!.click();
      });
      await flush();
      expect(ackCalls).toHaveLength(1);
      expect(ackCalls[0]).toMatchObject({ deviceId: 1, snapshotId: 'snap-2' });
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
