import fs from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchEnrollmentImageBlob } from '../src/api/enrollment';
import type { DeviceInventoryView, InventoryChangeBatch } from '../src/api/inventory';
import { HardwarePage } from '../src/features/admin/related';
import * as adminApi from '../src/features/admin/data';
import { DeviceContextWorkspacePage } from '../src/features/devices/DeviceContextPages';
import { DeviceDetails } from '../src/features/devices/DeviceDetails';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/api/operations', () => ({
  getDevice: vi.fn(),
  getDevices: vi.fn(),
  getLocationOptions: vi.fn(),
  saveDevice: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: { id: 12, token: 'qa-inventory-token' },
    invalidate: vi.fn(),
  }),
}));

afterEach(() => vi.unstubAllGlobals());

const leaf = (name: string, path: string) => ({ name, path, meta: { type: 2 } });
const root = (path: string, children: unknown[]) => ({ path, meta: { type: 1 }, children });
const navMenus = {
  list: [
    root('/ops', [leaf('opsDevice', 'device'), leaf('opsHardware', 'hardware')]),
  ],
};

const syntheticHardwareRows: adminApi.HardwareRecord[] = [
  {
    deviceId: 101,
    deviceName: '研发终端-Kylin-01',
    hostname: 'kylin-arm-01',
    ip: '10.20.1.11',
    osName: 'Kylin Linux Advanced Server V10',
    architecture: 'aarch64',
    cpu: 'Phytium,FT-2000/4',
    gpu: '',
    memory: '16 GiB (2x8 GiB DDR4)',
    disk: 'YMTC PC300-512GB / Samsung 870 EVO 1TB',
  },
  {
    deviceId: 102,
    deviceName: '算力节点-UOS-02',
    hostname: 'uos-hygon-02',
    ip: '10.20.1.12',
    osName: 'UnionTech OS Server 20',
    architecture: 'x86_64',
    cpu: 'Hygon C86 7285',
    gpu: 'Synthetic Compute GPU',
    memory: '80 GiB DDR5',
    disk: 'WDC WD40EFAX',
  },
  {
    deviceId: 103,
    deviceName: '边缘采集机-03',
    hostname: 'edge-partial-03',
    ip: '',
    osName: '',
    architecture: '',
    cpu: '',
    gpu: '',
    memory: '',
    disk: '',
  },
];

function renderWithProviders(
  ui: React.ReactNode,
  access: ReturnType<typeof buildAccess>,
  initialEntries = ['/ops/hardware'],
  seed?: (q: QueryClient) => void,
) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(query);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={initialEntries}>
        <AccessProvider access={access}>{ui}</AccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('renders synthetic multi-platform hardware overview with device links when detail permission is granted', () => {
  const access = buildAccess(
    { permissions: ['GET:/opsHardware/overview', 'GET:/opsDevice/list', 'GET:/opsDevice/view'] },
    navMenus,
  );
  const html = renderWithProviders(<HardwarePage />, access, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: syntheticHardwareRows,
      totalCount: syntheticHardwareRows.length,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
  });

  expect(html).toContain('研发终端-Kylin-01');
  expect(html).toContain('href="/devices/101"');
  expect(html).toContain('Kylin Linux Advanced Server V10 · aarch64');
  expect(html).toContain('Phytium,FT-2000/4');
  expect(html).toContain('YMTC PC300-512GB / Samsung 870 EVO 1TB');
  expect(html).toContain('算力节点-UOS-02');
  expect(html).toContain('Hygon C86 7285');
  expect(html).toContain('80 GiB DDR5');
  expect(html).toContain('边缘采集机-03');
  expect(html).toContain('—');
});

it('omits device detail links when caller only has hardware overview permission', () => {
  const access = buildAccess({ permissions: ['GET:/opsHardware/overview'] }, navMenus);
  const html = renderWithProviders(<HardwarePage />, access, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: [syntheticHardwareRows[0]],
      totalCount: 1,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
  });

  expect(html).toContain('研发终端-Kylin-01');
  expect(html).not.toContain('href="/devices/101"');
});

it('renders empty state and RBAC denial states cleanly on HardwarePage', () => {
  const allowed = buildAccess({ permissions: ['GET:/opsHardware/overview'] }, navMenus);
  const emptyHtml = renderWithProviders(<HardwarePage />, allowed, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: [],
      totalCount: 0,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
  });
  expect(emptyHtml).toContain('暂无匹配设备');

  const denied = buildAccess({ permissions: ['GET:/opsDevice/list'] }, navMenus);
  const deniedHtml = renderWithProviders(<HardwarePage />, denied);
  expect(deniedHtml).toContain('没有访问权限');
  expect(deniedHtml).not.toContain('硬件资产表格');
});

it('renders synthetic device OS/architecture/kernel details and handles invalid device IDs', () => {
  const access = buildAccess({ permissions: ['GET:/opsDevice/view'] }, navMenus);
  const html = renderWithProviders(
    <Routes>
      <Route path="/devices/:id" element={<DeviceDetails />} />
    </Routes>,
    access,
    ['/devices/101'],
    (q) => {
      q.setQueryData(['device', 12, '101'], {
        id: 101,
        groupId: 3,
        name: '研发终端-Kylin-01',
        hostname: 'kylin-arm-01',
        deviceType: 'workstation',
        ip: '10.20.1.11',
        macAddress: '02:42:ac:11:00:02',
        osName: 'Kylin Linux Advanced Server V10',
        architecture: 'aarch64',
        kernelVersion: '4.19.90-24.4.v2101.ky10.aarch64',
        clientVersion: '0.1.0-qa',
        location: '研发楼 3F',
        remark: '信创测试样机',
        status: 1,
        online: false,
        heartbeatAt: '',
        monitorReportedAt: '',
        createdAt: '2026-12-20T08:00:00Z',
        updatedAt: '2026-12-20T09:00:00Z',
      });
    },
  );

  expect(html).toContain('研发终端-Kylin-01');
  expect(html).toContain('Kylin Linux Advanced Server V10');
  expect(html).toContain('aarch64');
  expect(html).toContain('4.19.90-24.4.v2101.ky10.aarch64');
  expect(html).toContain('0.1.0-qa');
  expect(html).toContain('10.20.1.11');

  const invalidHtml = renderWithProviders(
    <Routes>
      <Route path="/devices/:id" element={<DeviceDetails />} />
    </Routes>,
    access,
    ['/devices/not-a-number'],
  );
  expect(invalidHtml).toContain('设备编号无效');
});

it('decodes synthetic hardware overview envelopes and trims search keywords', async () => {
  vi.stubGlobal('window', { location: { href: 'https://qa.local/#/ops/hardware' } });
  const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      code: 0,
      message: 'ok',
      data: {
        list: syntheticHardwareRows,
        totalCount: 3,
        page: 1,
        pageSize: 20,
        pageCount: 1,
      },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const page = await adminApi.hardwareRecords({ token: 'qa-inventory-token' }, 1, '  kylin  ');
  expect(page.totalCount).toBe(3);
  expect(page.list[0].cpu).toBe('Phytium,FT-2000/4');
  expect(String(fetchMock.mock.calls[0][0])).toBe(
    'https://qa.local/admin/opsHardware/overview?page=1&pageSize=20&name=kylin',
  );
  expect(fetchMock.mock.calls[0][1]).toMatchObject({
    headers: { Authorization: 'Bearer qa-inventory-token' },
  });
});

const baseDeviceDetail = {
  id: 101,
  groupId: 3,
  name: '研发终端-Kylin-01',
  hostname: 'kylin-arm-01',
  deviceType: 'workstation',
  ip: '10.20.1.11',
  macAddress: '02:42:ac:11:00:02',
  osName: 'Kylin Linux Advanced Server V10',
  architecture: 'aarch64',
  kernelVersion: '4.19.90-24.4.v2101.ky10.aarch64',
  clientVersion: '0.1.0-qa',
  location: '研发楼 3F',
  remark: '信创测试样机',
  status: 1,
  online: false,
  heartbeatAt: '',
  monitorReportedAt: '',
  createdAt: '2026-12-20T08:00:00Z',
  updatedAt: '2026-12-20T09:00:00Z',
};

function renderDeviceDetailsWithInventory(
  permissions: string[],
  inventoryData?: DeviceInventoryView,
) {
  const access = buildAccess({ permissions }, navMenus);
  return renderWithProviders(
    <Routes>
      <Route path="/devices/:id" element={<DeviceDetails />} />
    </Routes>,
    access,
    ['/devices/101'],
    (q) => {
      q.setQueryData(['device', 12, '101'], baseDeviceDetail);
      if (inventoryData !== undefined) {
        q.setQueryData(['device-observed-inventory', 12, '101'], inventoryData);
      }
    },
  );
}

it('renders explicit forbidden, missing, partial, empty-change, and populated observed inventory states on DeviceDetails', () => {
  // 1. Forbidden state (no GET:/opsAsset/deviceInventory), preserving location edit action.
  const forbiddenHtml = renderDeviceDetailsWithInventory([
    'GET:/opsDevice/view',
    'POST:/opsDevice/edit',
    'GET:/opsLocation/option',
  ]);
  expect(forbiddenHtml).toContain('无硬件观测权限');
  expect(forbiddenHtml).toContain('调整位置');

  // 2. Missing state (no snapshot yet, manual ledger remains separate).
  const missingHtml = renderDeviceDetailsWithInventory(
    ['GET:/opsDevice/view', 'GET:/opsAsset/deviceInventory'],
    {
      deviceId: 101,
      latestSnapshot: null,
      observedItems: [],
      manualAssets: [{ id: 1, deviceId: 101, assetType: 'workstation', assetName: '手工台账主机' }],
      changeBatches: [],
    },
  );
  expect(missingHtml).toContain('尚未收到观测快照');
  expect(missingHtml).toContain('手工资产台账（1 条）保持独立未受影响');

  // 3. Partial snapshot + permission_denied quality + empty change history.
  const partialHtml = renderDeviceDetailsWithInventory(
    ['GET:/opsDevice/view', 'GET:/opsAsset/deviceInventory'],
    {
      deviceId: 101,
      latestSnapshot: {
        id: 7,
        deviceId: 101,
        deviceUuid: '11111111-1111-4111-8111-111111111111',
        snapshotId: 'snap-partial-01',
        schemaVersion: 1,
        trigger: 'scheduled',
        completeness: 'partial',
        clientCore: 'go',
        clientGui: 'mygo',
        clientVersion: '0.1.0-qa',
        collectedAt: '2026-12-20T10:00:00Z',
        receivedAt: '2026-12-20T10:00:02Z',
        isBaseline: true,
        hasChanges: false,
        changeSummary: '',
        addedCount: 0,
        removedCount: 0,
        modifiedCount: 0,
      },
      observedItems: [
        {
          id: 1,
          deviceId: 101,
          category: 'memory_os',
          itemKey: 'os_visible',
          displayName: 'OS 可见内存',
          specSummary: '15.7 GiB',
          source: 'linux:proc_meminfo',
          quality: 'observed',
          state: 'active',
          lastSnapshotId: 'snap-partial-01',
          observedAt: '2026-12-20T10:00:00Z',
          updatedAt: '2026-12-20T10:00:02Z',
        },
        {
          id: 2,
          deviceId: 101,
          category: 'memory_physical',
          itemKey: 'physical_installed',
          displayName: '物理安装内存',
          specSummary: '',
          source: 'linux:smbios_dmi_table',
          quality: 'permission_denied',
          state: 'active',
          lastSnapshotId: 'snap-partial-01',
          observedAt: '2026-12-20T10:00:00Z',
          updatedAt: '2026-12-20T10:00:02Z',
        },
      ],
      manualAssets: [],
      changeBatches: [],
    },
  );
  expect(partialHtml).toContain('部分观测');
  expect(partialHtml).toContain('基线快照');
  expect(partialHtml).toContain('观测快照不完整');
  expect(partialHtml).toContain('权限受限');
  expect(partialHtml).toContain('linux:smbios_dmi_table');
  expect(partialHtml).toContain('暂无观测变更记录');

  // 4. Complete snapshot with change batches (reattach/upgrade).
  const completeHtml = renderDeviceDetailsWithInventory(
    ['GET:/opsDevice/view', 'GET:/opsAsset/deviceInventory'],
    {
      deviceId: 101,
      latestSnapshot: {
        id: 8,
        deviceId: 101,
        deviceUuid: '11111111-1111-4111-8111-111111111111',
        snapshotId: 'snap-upgrade-02',
        schemaVersion: 1,
        trigger: 'manual',
        completeness: 'complete',
        clientCore: 'rust',
        clientGui: 'cpui',
        clientVersion: '0.1.0-qa',
        collectedAt: '2026-12-20T11:00:00Z',
        receivedAt: '2026-12-20T11:00:02Z',
        isBaseline: false,
        hasChanges: true,
        changeSummary: '物理安装内存 16 GiB → 32 GiB',
        addedCount: 1,
        removedCount: 0,
        modifiedCount: 1,
      },
      observedItems: [
        {
          id: 3,
          deviceId: 101,
          category: 'memory_physical',
          itemKey: 'physical_installed',
          displayName: '物理安装内存',
          specSummary: '32 GiB',
          source: 'linux:smbios_dmi_table',
          quality: 'observed',
          state: 'active',
          lastSnapshotId: 'snap-upgrade-02',
          observedAt: '2026-12-20T11:00:00Z',
          updatedAt: '2026-12-20T11:00:02Z',
        },
      ],
      manualAssets: [{ id: 1, deviceId: 101, assetType: 'cpu', assetName: '手工台账' }],
      changeBatches: [
        {
          deviceId: 101,
          snapshotId: 'snap-upgrade-02',
          collectedAt: '2026-12-20T11:00:00Z',
          receivedAt: '2026-12-20T11:00:02Z',
          completeness: 'complete',
          isBaseline: false,
          changeSummary: '物理安装内存 16 GiB → 32 GiB',
          addedCount: 1,
          removedCount: 0,
          modifiedCount: 1,
          events: [
            {
              id: 21,
              deviceId: 101,
              snapshotId: 'snap-upgrade-02',
              prevSnapshotId: 'snap-partial-01',
              category: 'memory_physical',
              itemKey: 'physical_installed',
              changeType: 'modified',
              fieldLabel: '物理安装内存',
              beforeValue: '16 GiB',
              afterValue: '32 GiB',
              beforeState: 'value',
              afterState: 'value',
              source: 'linux:smbios_dmi_table',
              occurredAt: '2026-12-20T11:00:00Z',
            },
            {
              id: 22,
              deviceId: 101,
              snapshotId: 'snap-upgrade-02',
              prevSnapshotId: 'snap-partial-01',
              category: 'disk',
              itemKey: 'wwn:eui.001',
              changeType: 'added',
              fieldLabel: 'YMTC PC300-512GB',
              beforeValue: '',
              afterValue: '512 GiB NVMe',
              beforeState: 'removed',
              afterState: 'value',
              source: 'linux:sysfs_block',
              occurredAt: '2026-12-20T11:00:00Z',
            },
          ],
        },
      ],
    },
  );
  expect(completeHtml).toContain('完整观测');
  expect(completeHtml).toContain('16 GiB → 32 GiB');
  expect(completeHtml).toContain('已移除 → 512 GiB NVMe');
  expect(completeHtml).toContain('独立保存（1 条）');
});

it('renders HardwarePage recent observed changes states (forbidden, empty, populated) without displacing export', () => {
  // Forbidden on /opsAsset/changes while allowed on /opsHardware/overview
  const hwOnlyAccess = buildAccess({ permissions: ['GET:/opsHardware/overview'] }, navMenus);
  const hwOnlyHtml = renderWithProviders(<HardwarePage />, hwOnlyAccess, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: [syntheticHardwareRows[0]],
      totalCount: 1,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
  });
  expect(hwOnlyHtml).toContain('导出');
  expect(hwOnlyHtml).toContain('无硬件变更观测权限');

  // Empty changes list
  const changesAccess = buildAccess(
    { permissions: ['GET:/opsHardware/overview', 'GET:/opsAsset/changes', 'GET:/opsDevice/list', 'GET:/opsDevice/view'] },
    navMenus,
  );
  const emptyChangesHtml = renderWithProviders(<HardwarePage />, changesAccess, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: [syntheticHardwareRows[0]],
      totalCount: 1,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
    q.setQueryData(['hardware-observed-changes', 12, 0, 0, 0, ''], { list: [] });
  });
  expect(emptyChangesHtml).toContain('暂无硬件观测变更记录');

  // Populated partial change batch with device detail link
  const batch: InventoryChangeBatch = {
    deviceId: 101,
    snapshotId: 'snap-hw-diff-01',
    collectedAt: '2026-12-20T12:00:00Z',
    receivedAt: '2026-12-20T12:00:02Z',
    completeness: 'partial',
    isBaseline: false,
    changeSummary: '新增 1 块物理磁盘',
    addedCount: 1,
    removedCount: 0,
    modifiedCount: 0,
    events: [
      {
        id: 31,
        deviceId: 101,
        snapshotId: 'snap-hw-diff-01',
        prevSnapshotId: 'snap-hw-base',
        category: 'disk',
        itemKey: 'wwn:eui.002',
        changeType: 'added',
        fieldLabel: 'Samsung 870 EVO 1TB',
        beforeValue: '',
        afterValue: '1024 GiB SSD',
        beforeState: 'none',
        afterState: 'value',
        source: 'linux:sysfs_block',
        occurredAt: '2026-12-20T12:00:00Z',
      },
    ],
  };
  const popHtml = renderWithProviders(<HardwarePage />, changesAccess, ['/ops/hardware'], (q) => {
    q.setQueryData(['admin-hardware', 12, 1, '', 0, 0, 0], {
      list: [syntheticHardwareRows[0]],
      totalCount: 1,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });
    q.setQueryData(['hardware-observed-changes', 12, 0, 0, 0, ''], { list: [batch] });
  });
  expect(popHtml).toContain('snap-hw-diff-01');
  expect(popHtml).toContain('部分观测');
  expect(popHtml).toContain('设备 #101');
  expect(popHtml).toContain('无 → 1024 GiB SSD');
  expect(popHtml).toContain('导出');
});

it('migrates newly introduced device context and enrollment selectors to SingleSelect without native <select>', () => {
  const access = buildAccess({ permissions: ['GET:/opsDevice/list', 'GET:/opsDevice/view'] }, navMenus);
  const ctxHtml = renderWithProviders(<DeviceContextWorkspacePage kind="telemetry" />, access, ['/ops/telemetry'], (q) => {
    q.setQueryData(['device-selector-list'], {
      list: [{ id: 101, name: '研发终端-Kylin-01', online: false }],
      totalCount: 1,
      page: 1,
      pageSize: 100,
      pageCount: 1,
    });
  });
  expect(ctxHtml).toContain('role="combobox"');
  expect(ctxHtml).toContain('aria-labelledby="selector-telemetry-label"');
  expect(ctxHtml).toContain('ao-select-inline');

  const enrollSource = fs.readFileSync(
    path.resolve(__dirname, '..', 'src/features/enrollment/EnrollmentSettingsPage.tsx'),
    'utf8',
  );
  const ctxSource = fs.readFileSync(
    path.resolve(__dirname, '..', 'src/features/devices/DeviceContextPages.tsx'),
    'utf8',
  );
  expect(enrollSource).toContain('SingleSelect');
  expect(enrollSource).not.toContain('<select');
  expect(enrollSource).not.toContain('<table');
  expect(enrollSource).not.toMatch(/var\(--(line|surface|muted|ink|bg|accent)\)/);
  expect(ctxSource).toContain('SingleSelect');
  expect(ctxSource).not.toContain('<select');
  expect(ctxSource).not.toMatch(/var\(--(line|surface|muted|ink|bg|accent)\)/);
});

it('fetches enrollment images strictly scoped by deviceId via Authorization header (never URL token) and fails closed', async () => {
  vi.stubGlobal('window', { location: { href: 'https://qa.local/#/settings/enrollment' } });
  const fetchMock = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetchMock);

  // Rejects invalid/traversal fileId or invalid deviceId before network I/O
  await expect(fetchEnrollmentImageBlob('tok', 101, '../etc/passwd')).rejects.toThrow('无效的设备或图片标识');
  await expect(fetchEnrollmentImageBlob('tok', 0, 'img_abcdefgh1234')).rejects.toThrow('无效的设备或图片标识');
  expect(fetchMock).not.toHaveBeenCalled();

  // Succeeds with Bearer header and deviceId scope, never token in URL
  fetchMock.mockResolvedValueOnce(
    new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    }),
  );
  const blob = await fetchEnrollmentImageBlob('secret-bearer', 101, 'img_abcdefgh1234');
  expect(blob.size).toBe(4);
  const [reqUrl, reqInit] = fetchMock.mock.calls[0];
  expect(String(reqUrl)).toBe('https://qa.local/admin/enrollment/images/img_abcdefgh1234?deviceId=101');
  expect(String(reqUrl)).not.toContain('secret-bearer');
  expect(reqInit).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    headers: { Authorization: 'Bearer secret-bearer' },
  });

  // Fails closed on 403 or non-image content-type
  fetchMock.mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
  await expect(fetchEnrollmentImageBlob('secret-bearer', 101, 'img_abcdefgh1234')).rejects.toThrow('没有查看登记图片的权限');

  fetchMock.mockResolvedValueOnce(
    new Response('<html>bad</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
  );
  await expect(fetchEnrollmentImageBlob('secret-bearer', 101, 'img_abcdefgh1234')).rejects.toThrow('服务端未返回有效图片内容');
});
