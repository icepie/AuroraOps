import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../src/api/operations', () => ({
  getDevices: vi.fn(),
  getDevice: vi.fn(),
  getDeviceGroups: vi.fn(),
  getLocationOptions: vi.fn(),
  saveDevice: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: { id: 9, token: 'fixture-token', username: 'fixture' },
    invalidate: vi.fn(),
  }),
}));

import { DevicesPage } from '../src/features/devices/DevicesPage';
import { HardwarePage } from '../src/features/admin/related';
import * as adminApi from '../src/features/admin/data';
import {
  LocationAdminPage,
  LocationDeleteDialog,
  LocationEditor,
} from '../src/features/locations/LocationAdminPage';
import * as locApi from '../src/features/locations/data';
import { AccessProvider } from '../src/state/access';
import { buildAccess, safeReturnTo } from '../src/state/access-model';

afterEach(() => vi.unstubAllGlobals());

const leafMenu = (name: string, path: string) => ({ name, path, meta: { type: 2 } });
const branchMenu = (path: string, children: unknown[]) => ({ path, meta: { type: 1 }, children });
const catalog = {
  list: [
    branchMenu('/ops', [
      leafMenu('opsDevice', 'device'),
      leafMenu('opsHardware', 'hardware'),
      leafMenu('opsLocation', 'location'),
    ]),
  ],
};

const syntheticTree: locApi.LocationNode[] = [
  {
    id: 1,
    pid: 0,
    name: '华东园区',
    code: 'DC-EAST',
    type: 'campus',
    address: '合成园区大道 10 号',
    level: 1,
    tree: '',
    sort: 10,
    remark: '',
    status: 1,
    path: '华东园区',
    childCount: 1,
    deviceCount: 0,
    assetCount: 0,
    children: [
      {
        id: 2,
        pid: 1,
        name: 'A栋',
        code: 'DC-EAST-A',
        type: 'building',
        address: 'A栋主楼',
        level: 2,
        tree: 'tr_1 ',
        sort: 10,
        remark: '',
        status: 1,
        path: '华东园区 / A栋',
        childCount: 1,
        deviceCount: 0,
        assetCount: 0,
        children: [
          {
            id: 3,
            pid: 2,
            name: '3F机房',
            code: 'DC-EAST-A-3F',
            type: 'room',
            address: '3层核心机房',
            level: 3,
            tree: 'tr_1 tr_2 ',
            sort: 10,
            remark: '温控区域',
            status: 1,
            path: '华东园区 / A栋 / 3F机房',
            childCount: 0,
            deviceCount: 2,
            assetCount: 1,
          },
        ],
      },
    ],
  },
  {
    id: 4,
    pid: 0,
    name: '华北园区',
    code: 'DC-NORTH',
    type: 'campus',
    address: '合成路 88 号',
    level: 1,
    tree: '',
    sort: 20,
    remark: '',
    status: 2,
    path: '华北园区',
    childCount: 0,
    deviceCount: 0,
    assetCount: 0,
  },
];

function renderWithAccess(
  ui: React.ReactNode,
  access: ReturnType<typeof buildAccess>,
  seed?: (query: QueryClient) => void,
  initialEntry = '/ops/location',
) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(query);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AccessProvider access={access}>{ui}</AccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('standalone Location Management tree model, API contracts, and UI', () => {
  it('excludes self, descendants, and orphans from selectable parents and validates cycles', () => {
    expect([...locApi.collectDescendantIds(syntheticTree, 1)].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect([...locApi.collectDescendantIds(syntheticTree, 2)].sort((a, b) => a - b)).toEqual([2, 3]);

    const optionsForEast = locApi.parentOptionsForLocation(syntheticTree, 1);
    expect(optionsForEast.map((opt) => opt.id)).toEqual([4]);

    const optionsForBuilding = locApi.parentOptionsForLocation(syntheticTree, 2);
    expect(optionsForBuilding.map((opt) => opt.id)).toEqual([1, 4]);

    expect(
      locApi.validateLocationDraft({ ...locApi.newLocationDraft(3), id: 1, name: '华东园区' }, syntheticTree),
    ).toContain('不能将位置移动到自身或其下级位置下');
    expect(
      locApi.validateLocationDraft({ ...locApi.newLocationDraft(1), id: 1, name: '华东园区' }, syntheticTree),
    ).toContain('上级位置不能是自身');
    expect(
      locApi.validateLocationDraft({ ...locApi.newLocationDraft(4), id: 2, name: 'A栋' }, syntheticTree),
    ).toBe('');
  });

  it('filters location tree while preserving ancestor path context for matching leaves', () => {
    const byKeyword = locApi.filterLocationTree(syntheticTree, {
      keyword: '3F机房',
      type: '',
      status: '',
    });
    expect(byKeyword).toHaveLength(1);
    expect(byKeyword[0].id).toBe(1);
    expect(byKeyword[0].children?.[0].id).toBe(2);
    expect(byKeyword[0].children?.[0].children?.[0].id).toBe(3);

    const byStatusDisabled = locApi.filterLocationTree(syntheticTree, {
      keyword: '',
      type: '',
      status: '2',
    });
    expect(byStatusDisabled.map((n) => n.id)).toEqual([4]);

    const byTypeRoom = locApi.filterLocationTree(syntheticTree, {
      keyword: '',
      type: 'room',
      status: '',
    });
    expect(byTypeRoom[0].children?.[0].children?.[0].code).toBe('DC-EAST-A-3F');
  });

  it('wires location CRUD endpoints and optional hardware location filter accurately', async () => {
    vi.stubGlobal('window', { location: { href: 'https://fixture.test/#/ops/location' } });
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => Response.json({ code: 0, data: { list: [], id: 7 } }));
    vi.stubGlobal('fetch', fetchMock);

    await locApi.locationTree({ token: 'fixture-token' });
    await locApi.locationOptions({ token: 'fixture-token' });
    await locApi.saveLocation('fixture-token', {
      ...locApi.newLocationDraft(1),
      name: 'B栋',
      code: 'DC-EAST-B',
      type: 'building',
    });
    await locApi.deleteLocation('fixture-token', 7);
    await adminApi.hardwareRecords({ token: 'fixture-token' }, 1, 'node', 3);

    const urls = fetchMock.mock.calls.map(
      ([url]) => new URL(String(url)).pathname + new URL(String(url)).search,
    );
    expect(urls).toEqual([
      '/admin/opsLocation/list',
      '/admin/opsLocation/option',
      '/admin/opsLocation/edit',
      '/admin/opsLocation/delete',
      '/admin/opsHardware/overview?page=1&pageSize=20&name=node&locationId=3',
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toMatchObject({
      pid: 1,
      name: 'B栋',
      code: 'DC-EAST-B',
      type: 'building',
    });
    expect(fetchMock.mock.calls[3][1]).toMatchObject({ method: 'POST', body: '{"id":7}' });
  });

  it('grants /ops/location route only with GET:/opsLocation/list and allows safe return URL', () => {
    const readOnly = buildAccess({ permissions: ['GET:/opsLocation/list'] }, catalog);
    expect(readOnly.canRoute('locations')).toBe(true);
    expect(readOnly.navigation.map((r) => r.path)).toEqual(['/ops/location']);
    expect(buildAccess({ permissions: ['POST:/opsLocation/edit'] }, catalog).canRoute('locations')).toBe(false);
    expect(safeReturnTo('/ops/location')).toBe('/ops/location');
  });

  it('renders LocationAdminPage with shared DataTable getSubRows tree, accessible fold/unfold, and scoped permissions', () => {
    const superAccess = buildAccess({ isSuper: true, permissions: ['*'] }, catalog);
    const html = renderWithAccess(<LocationAdminPage />, superAccess, (q) => {
      q.setQueryData(['ops-locations', 9], { list: syntheticTree });
    });

    // Shared DataTable tree mode toolbar controls
    expect(html).toContain('全部展开');
    expect(html).toContain('全部折叠');
    // Accessible disclosure controls on branches, not on leaf rows
    expect(html).toContain('aria-label="折叠 华东园区"');
    expect(html).toContain('aria-label="折叠 A栋"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain('aria-label="折叠 3F机房"');
    expect(html).not.toContain('aria-label="折叠 华北园区"');
    // All nested nodes, types, and resource reference counts render
    expect(html).toContain('华东园区');
    expect(html).toContain('A栋');
    expect(html).toContain('3F机房');
    expect(html).toContain('DC-EAST-A-3F');
    expect(html).toContain('2 台设备 · 1 项资产');
    expect(html).toContain('新建位置');
    expect(html).toContain('新增子位置');

    // Read-only account sees rows but no write actions
    const readerAccess = buildAccess({ permissions: ['GET:/opsLocation/list'] }, catalog);
    const readHtml = renderWithAccess(<LocationAdminPage />, readerAccess, (q) => {
      q.setQueryData(['ops-locations', 9], { list: syntheticTree });
    });
    expect(readHtml).toContain('华东园区');
    expect(readHtml).not.toContain('新建位置');
    expect(readHtml).not.toContain('新增子位置');
    expect(readHtml).not.toContain('>删除<');
  });

  it('renders cycle-safe parent options in LocationEditor and blocker guards in LocationDeleteDialog', () => {
    const superAccess = buildAccess({ isSuper: true, permissions: ['*'] }, catalog);
    const editorHtml = renderWithAccess(
      <LocationEditor
        value={locApi.toLocationDraft(syntheticTree[0])}
        tree={syntheticTree}
        token="fixture-token"
        cancel={() => {}}
        done={() => {}}
      />,
      superAccess,
    );
    const parentSelectMatch = editorHtml.match(/<label>上级位置<select>.*?<\/select><\/label>/);
    expect(parentSelectMatch).not.toBeNull();
    const parentSelectHtml = parentSelectMatch![0];
    expect(parentSelectHtml).toContain('顶级位置（无上级）');
    expect(parentSelectHtml).toContain('华北园区 (DC-NORTH)（停用）');
    // Self and descendants must not appear as selectable parent <option>
    expect(parentSelectHtml).not.toContain('value="1"');
    expect(parentSelectHtml).not.toContain('value="2"');
    expect(parentSelectHtml).not.toContain('value="3"');

    const blockedHtml = renderWithAccess(
      <LocationDeleteDialog
        location={syntheticTree[0].children![0].children![0]}
        token="fixture-token"
        cancel={() => {}}
        done={() => {}}
      />,
      superAccess,
    );
    expect(blockedHtml).toContain('当前位置暂不能删除');
    expect(blockedHtml).toContain('2 台关联设备、1 项关联资产');
    expect(blockedHtml).toMatch(/disabled=""[^>]*>确认删除/);

    const cleanHtml = renderWithAccess(
      <LocationDeleteDialog
        location={syntheticTree[1]}
        token="fixture-token"
        cancel={() => {}}
        done={() => {}}
      />,
      superAccess,
    );
    expect(cleanHtml).not.toContain('当前位置暂不能删除');
    expect(cleanHtml).toContain('服务端会拒绝删除');
  });

  it('integrates location display and permission-gated filtering on DevicesPage and HardwarePage', () => {
    const access = buildAccess(
      { permissions: ['GET:/opsDevice/list', 'GET:/opsHardware/overview', 'GET:/opsLocation/option'] },
      catalog,
    );
    const locationChoiceTree = [
      { id: 1, pid: 0, name: '华东园区', path: '华东园区', label: '华东园区', value: 1 },
    ];
    const devicesHtml = renderWithAccess(
      <DevicesPage />,
      access,
      (q) => {
        q.setQueryData(
          ['devices', 9, { name: '', status: '', groupId: '', locationId: '', departmentId: '', page: 1, pageSize: 20 }],
          {
            list: [
              {
                id: 11,
                groupId: 0,
                groupName: '',
                locationId: 3,
                locationName: '3F机房',
                locationPath: '华东园区 / A栋 / 3F机房',
                name: 'synthetic-node-01',
                hostname: 'syn-01',
                ip: '10.10.0.11',
                macAddress: '',
                deviceType: '',
                osName: 'Linux',
                architecture: 'amd64',
                kernelVersion: '',
                clientVersion: '',
                location: '',
                heartbeatAt: null,
                monitorReportedAt: null,
                remark: '',
                status: 1,
                createdAt: '',
                updatedAt: '',
                online: true,
              },
            ],
            page: 1,
            pageSize: 20,
            pageCount: 1,
            totalCount: 1,
          },
        );
        q.setQueryData(['ops-location-options', 9], { list: locationChoiceTree });
      },
      '/devices',
    );
    expect(devicesHtml).toContain('华东园区 / A栋 / 3F机房');
    expect(devicesHtml).toContain('aria-label="设备位置"');

    const hardwareHtml = renderWithAccess(
      <HardwarePage />,
      access,
      (q) => {
        q.setQueryData(['admin-hardware', 9, 1, '', 0, 0, 0], {
          list: [
            {
              deviceId: 11,
              deviceName: 'synthetic-node-01',
              hostname: 'syn-01',
              ip: '10.10.0.11',
              locationId: 3,
              locationName: '3F机房',
              locationPath: '华东园区 / A栋 / 3F机房',
              osName: 'Linux',
              architecture: 'amd64',
              cpu: 'Synthetic EPYC',
              gpu: '',
              memory: '64GB',
              disk: '2TB NVMe',
            },
          ],
          page: 1,
          pageSize: 20,
          pageCount: 1,
          totalCount: 1,
        });
        q.setQueryData(['ops-location-options', 9], { list: locationChoiceTree });
      },
      '/ops/hardware',
    );
    expect(hardwareHtml).toContain('华东园区 / A栋 / 3F机房');
    expect(hardwareHtml).toContain('aria-label="设备位置"');
  });
});
