// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../src/components/ui';
import { AssetChangesPage } from '../src/features/assets/AssetChangesPage';
import { AssetLedgerPage } from '../src/features/assets/AssetLedgerPage';
import { AssetOverviewPage } from '../src/features/assets/AssetOverviewPage';
import { AssetPeripheralsPage } from '../src/features/assets/AssetPeripheralsPage';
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

const assetNavMenus = {
  list: [
    {
      id: 90,
      name: 'assetManage',
      path: '/assets',
      meta: { type: 1, title: '资产管理' },
      children: [
        { id: 91, name: 'assetOverview', path: 'overview', meta: { type: 2, title: '资产总览' } },
        { id: 92, name: 'assetLedger', path: 'ledger', meta: { type: 2, title: '资产台账' } },
        { id: 93, name: 'assetPeripherals', path: 'peripherals', meta: { type: 2, title: '外设与部件' } },
        { id: 94, name: 'assetChanges', path: 'changes', meta: { type: 2, title: '变更审计' } },
      ],
    },
  ],
};

function makeAccess(superRole = true) {
  return buildAccess(
    superRole
      ? { isSuper: true, roleId: 1, permissions: ['*'] }
      : {
          isSuper: false,
          roleId: 2,
          permissions: [
            'GET:/opsHardware/overview',
            'GET:/opsAsset/unified',
            'GET:/opsAsset/summary',
            'GET:/opsHardware/summary',
            'GET:/opsAsset/items',
            'GET:/opsAsset/changes',
            'GET:/opsAsset/deviceInventory',
            'POST:/opsAsset/enrollDevices',
            'POST:/opsAsset/enrollItem',
            'POST:/opsAsset/changes/ack',
          ],
        },
    assetNavMenus,
  );
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('Asset Management Redesign (navigation, unified ledger, drawer, peripherals, changes)', () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : 'url' in input ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const ok = (data: unknown) =>
        new Response(JSON.stringify({ code: 0, message: 'ok', data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.includes('/opsHardware/summary') || url.includes('/opsAsset/summary')) {
        return ok({
          deviceTotal: 2,
          onlineCount: 2,
          collectedCount: 2,
          completeCount: 2,
          partialCount: 0,
          uncollectedCount: 0,
          enrolledDeviceCount: 1,
          unenrolledDeviceCount: 1,
          standaloneAssetCount: 1,
          registeredPeripheralCount: 1,
          totalPhysicalCores: 16,
          totalLogicalCores: 24,
          totalMemoryBytes: 32 * 1024 ** 3,
          totalDiskBytes: 1024 * 1024 ** 3,
          totalGpuCount: 2,
          usbStorageCount: 1,
          printerCount: 1,
          opticalDriveCount: 0,
          usbDeviceCount: 2,
          unackedChangeCount: 1,
          manualAssetCount: 2,
          expiringWarrantyCount: 1,
          expiredWarrantyCount: 0,
          archDistribution: { arm64: 1, amd64: 1 },
          lifecycleDistribution: { in_use: 2 },
          assetTypeDistribution: { host: 1, printer: 1 },
        });
      }
      if (url.includes('/opsAsset/unified')) {
        return ok({
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 2,
          list: [
            {
              rowKey: 'dev-1',
              recordKind: 'device',
              enrolled: false,
              assetId: 0,
              assetCode: '',
              assetName: '银河麒麟-md-pc',
              assetType: 'host',
              lifecycleStatus: 'in_use',
              isPrimary: true,
              brand: 'GreatWall',
              model: 'DF712',
              serialNo: 'GW-001',
              specification: '',
              custodian: '',
              supplier: '',
              purchasePrice: 0,
              purchaseDate: '',
              warrantyExpireAt: '',
              source: 'discovered',
              remark: '',
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              hostname: 'md-pc',
              ip: '192.168.200.178',
              online: true,
              osName: 'Kylin V10 SP1',
              architecture: 'arm64',
              departmentId: 0,
              locationId: 1,
              locationName: '研发中心',
              locationPath: '总部 / 研发中心',
              cpu: 'Phytium D2000 8C',
              gpu: 'Innosilicon Fantasy II-M',
              memory: '16 GiB',
              disk: '512 GiB NVMe',
              peripheralsSummary: '打印机×1 · 移动存储×1',
              peripheralCount: 2,
              completeness: 'complete',
              unackedChangeCount: 1,
              attachedAssetCount: 0,
              updatedAt: '2026-12-22T02:00:00Z',
            },
            {
              rowKey: 'asset-9',
              recordKind: 'standalone',
              enrolled: true,
              assetId: 9,
              assetCode: 'PRT-009',
              assetName: '3F 惠普激光打印机',
              assetType: 'printer',
              lifecycleStatus: 'in_use',
              isPrimary: false,
              brand: 'HP',
              model: 'M403dn',
              serialNo: 'HP-SN-99',
              specification: '双面网络打印',
              custodian: '行政部',
              supplier: '京东企业购',
              purchasePrice: 2899,
              purchaseDate: '2026-01-10',
              warrantyExpireAt: '2029-01-10',
              source: 'manual',
              remark: '',
              deviceId: 0,
              deviceName: '',
              hostname: '',
              ip: '',
              osName: '',
              architecture: '',
              departmentId: 0,
              locationId: 1,
              locationName: '研发中心',
              locationPath: '总部 / 研发中心',
              cpu: '',
              gpu: '',
              memory: '',
              disk: '',
              peripheralsSummary: '',
              peripheralCount: 0,
              completeness: '',
              unackedChangeCount: 0,
              attachedAssetCount: 0,
              updatedAt: '2026-12-22T01:00:00Z',
            },
          ],
        });
      }
      if (url.includes('/opsAsset/enrollDevices') && method === 'POST') {
        return ok({
          total: 1,
          created: 1,
          skipped: 0,
          items: [{ deviceId: 1, deviceName: '银河麒麟-md-pc', assetId: 11, assetCode: 'AST-0001', status: 'created', message: '已自动建档' }],
        });
      }
      if (url.includes('/opsAsset/enrollItem') && method === 'POST') {
        return ok({ id: 12, assetCode: 'PER-1-100', created: true });
      }
      if (url.includes('/opsAsset/deviceInventory')) {
        return ok({
          deviceId: 1,
          latestSnapshot: {
            id: 1,
            deviceId: 1,
            snapshotId: 'snap-1',
            completeness: 'complete',
            collectedAt: '2026-12-22T02:00:00Z',
          },
          observedItems: [
            {
              id: 1,
              deviceId: 1,
              category: 'usb_storage',
              itemKey: 'usb:kingston-1',
              displayName: 'Kingston DataTraveler 64GB',
              specSummary: '64 GiB USB 3.0',
              attributesJson: JSON.stringify({ serialNo: 'KST-001' }),
              source: 'linux:sysfs',
              quality: 'observed',
              state: 'active',
              lastSnapshotId: 'snap-1',
              observedAt: '2026-12-22T02:00:00Z',
              updatedAt: '2026-12-22T02:00:00Z',
            },
          ],
          manualAssets: [],
          changeBatches: [],
        });
      }
      if (url.includes('/opsAsset/items')) {
        return ok({
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 2,
          list: [
            {
              id: 1,
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              hostname: 'md-pc',
              ip: '192.168.200.178',
              locationId: 1,
              locationPath: '总部 / 研发中心',
              departmentId: 0,
              category: 'usb_storage',
              itemKey: 'usb:kingston-1',
              displayName: 'Kingston DataTraveler 64GB',
              specSummary: '64 GiB USB 3.0',
              serialNo: 'KST-001',
              source: 'linux:sysfs',
              quality: 'observed',
              state: 'active',
              lastSnapshotId: 'snap-1',
              observedAt: '2026-12-22T02:00:00Z',
              updatedAt: '2026-12-22T02:00:00Z',
            },
            {
              id: 2,
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              hostname: 'md-pc',
              ip: '192.168.200.178',
              locationId: 1,
              locationPath: '总部 / 研发中心',
              departmentId: 0,
              category: 'printer',
              itemKey: 'prt:hp-1',
              displayName: 'HP LaserJet Pro',
              specSummary: '网络打印',
              linkedAssetId: 9,
              linkedAssetCode: 'PRT-009',
              source: 'linux:cups',
              quality: 'observed',
              state: 'active',
              lastSnapshotId: 'snap-1',
              observedAt: '2026-12-22T02:00:00Z',
              updatedAt: '2026-12-22T02:00:00Z',
            },
          ],
        });
      }
      if (url.includes('/opsAsset/changes/ack') && method === 'POST') {
        return ok({ updated: 1 });
      }
      if (url.includes('/opsAsset/changes')) {
        return ok({
          list: [
            {
              deviceId: 1,
              deviceName: '银河麒麟-md-pc',
              snapshotId: 'snap-2',
              collectedAt: '2026-12-22T02:05:00Z',
              receivedAt: '2026-12-22T02:05:01Z',
              completeness: 'complete',
              isBaseline: false,
              changeSummary: '新增 U 盘 Kingston 64GB',
              addedCount: 1,
              removedCount: 0,
              modifiedCount: 0,
              unackedCount: 1,
              events: [
                {
                  id: 101,
                  deviceId: 1,
                  snapshotId: 'snap-2',
                  prevSnapshotId: 'snap-1',
                  category: 'usb_storage',
                  itemKey: 'usb:kingston-1',
                  changeType: 'added',
                  fieldLabel: 'Kingston DataTraveler 64GB',
                  beforeValue: '',
                  afterValue: '64 GiB USB 3.0',
                  beforeState: 'none',
                  afterState: 'value',
                  source: 'linux:sysfs',
                  occurredAt: '2026-12-22T02:05:00Z',
                  ackStatus: 'unacked',
                },
              ],
            },
          ],
        });
      }
      return ok({ list: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });

  async function mountPage(ui: React.ReactElement, initialPath: string) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <TooltipProvider>
            <AccessProvider access={makeAccess(true)}>
              <MemoryRouter initialEntries={[initialPath]}>
                <Routes>
                  <Route path="*" element={ui} />
                </Routes>
              </MemoryRouter>
            </AccessProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  it('registers all 4 asset routes under the dedicated assets section in access-model', () => {
    const access = makeAccess(false);
    expect(access.navigation.map((r) => [r.section, r.path, r.title])).toEqual([
      ['assets', '/assets/overview', '资产总览'],
      ['assets', '/assets/ledger', '资产台账'],
      ['assets', '/assets/peripherals', '外设与部件'],
      ['assets', '/assets/changes', '变更审计'],
    ]);
  });

  it('renders AssetOverviewPage with enrollment rate, architecture breakdown, and pending changes', async () => {
    await mountPage(<AssetOverviewPage />, '/assets/overview');
    expect(document.body.textContent).toContain('终端建档率');
    expect(document.body.textContent).toContain('50%');
    expect(document.body.textContent).toContain('arm64');
    expect(document.body.textContent).toContain('新增 U 盘 Kingston 64GB');
  });

  it('renders unified AssetLedgerPage, triggers one-click enroll, and opens slide-over detail drawer', async () => {
    await mountPage(<AssetLedgerPage />, '/assets/ledger');
    expect(document.body.textContent).toContain('银河麒麟-md-pc');
    expect(document.body.textContent).toContain('3F 惠普激光打印机');
    expect(document.body.textContent).toContain('PRT-009');

    // Unenrolled device shows 未建档 status instead of misleading 在用, and table has row checkboxes enabled
    expect(document.body.textContent).toContain('未建档');
    expect(host.querySelectorAll('input[type="checkbox"], button[role="checkbox"]').length).toBeGreaterThan(0);

    const enrollBtn = host.querySelector('button[aria-label="一键建档 银河麒麟-md-pc"]') as HTMLButtonElement | null;
    expect(enrollBtn).toBeTruthy();
    expect(host.querySelector('button[aria-label="更多操作 银河麒麟-md-pc"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="查看资产详情 3F 惠普激光打印机"]')).toBeTruthy();
    await act(async () => {
      enrollBtn!.click();
    });
    await flush();
    expect(
      fetchMock.mock.calls.some(
        ([u, init]) => String(u).includes('/opsAsset/enrollDevices') && (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(true);

    const nameBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('银河麒麟-md-pc'),
    ) as HTMLButtonElement | undefined;
    expect(nameBtn).toBeTruthy();
    await act(async () => {
      nameBtn!.click();
    });
    await flush();
    expect(document.body.textContent).toContain('基础台账信息');
    expect(document.body.textContent).toContain('硬件配置');
    expect(document.body.textContent).toContain('关联外设');
  });

  it('renders AssetPeripheralsPage with reconciliation badge and one-click peripheral enrollment', async () => {
    await mountPage(<AssetPeripheralsPage />, '/assets/peripherals');
    expect(document.body.textContent).toContain('Kingston DataTraveler 64GB');
    expect(document.body.textContent).toContain('PRT-009');

    const enrollBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('入账登记'),
    );
    expect(enrollBtn).toBeTruthy();
    await act(async () => {
      enrollBtn!.click();
    });
    await flush();
    expect(
      fetchMock.mock.calls.some(
        ([u, init]) => String(u).includes('/opsAsset/enrollItem') && (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(true);
  });

  it('renders AssetChangesPage with unacked peripheral event and batch ack support', async () => {
    await mountPage(<AssetChangesPage />, '/assets/changes');
    expect(document.body.textContent).toContain('新增 U 盘 Kingston 64GB');
    expect(document.body.textContent).toContain('核查确认');
  });
});
