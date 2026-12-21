// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import readXlsxFile from 'read-excel-file/universal';
import { DataTable, type DataTableColumn } from '../src/components/patterns';
import { DevicesPage } from '../src/features/devices/DevicesPage';
import { HardwarePage } from '../src/features/admin/related';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: { id: 1, token: 'fixture-token' },
    invalidate: vi.fn(),
  }),
}));

// Render Radix dropdown menu inline so happy-dom tests can interact with menu items deterministically
vi.mock('@radix-ui/react-dropdown-menu', async (load) => {
  const actual = await load<typeof import('@radix-ui/react-dropdown-menu')>();
  return {
    ...actual,
    Portal: ({ children }: { children: React.ReactNode }) => children,
  };
});

interface TreeNode {
  id: string;
  name: string;
  hosts: number;
  note: string;
  children?: TreeNode[];
}

const treeData: TreeNode[] = [
  {
    id: 'region-east',
    name: '华东核心机房',
    hosts: 24,
    note: '=SUM(B2:B4)',
    children: [
      {
        id: 'rack-a',
        name: 'A 区机柜',
        hosts: 12,
        note: '+1+2',
        children: [
          {
            id: 'node-a1',
            name: '主控节点 A1',
            hosts: 1,
            note: '00123',
          },
        ],
      },
      {
        id: 'rack-b',
        name: 'B 区机柜',
        hosts: 12,
        note: '正常',
      },
    ],
  },
  {
    id: 'region-west',
    name: '西南容灾机房',
    hosts: 8,
    note: '@ALERT',
  },
];

const treeColumns: DataTableColumn<TreeNode>[] = [
  {
    id: 'name',
    accessorKey: 'name',
    header: '节点名称',
    enableHiding: false,
    meta: { label: '节点名称' },
  },
  {
    id: 'hosts',
    accessorKey: 'hosts',
    header: '主机数',
    meta: { label: '主机数', align: 'right' },
  },
  {
    id: 'note',
    accessorKey: 'note',
    header: '备注',
    meta: { label: '备注' },
  },
  {
    id: 'actions',
    header: '操作',
    enableSorting: false,
    enableHiding: false,
    meta: { label: '操作', excludeFromExport: true },
    cell: () => <span>管理</span>,
  },
];

interface CapturedDownload {
  filename: string;
  blob: Blob;
}

describe('DataTable interactive tree expansion/collapse & Excel/CSV export', () => {
  let container: HTMLDivElement;
  let root: Root;
  let downloads: CapturedDownload[];
  let origCreateObjectURL: typeof URL.createObjectURL;
  let origRevokeObjectURL: typeof URL.revokeObjectURL;
  let origAnchorClick: typeof HTMLAnchorElement.prototype.click;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    downloads = [];

    const blobRegistry = new Map<string, Blob>();
    let seq = 0;
    origCreateObjectURL = URL.createObjectURL;
    origRevokeObjectURL = URL.revokeObjectURL;
    origAnchorClick = HTMLAnchorElement.prototype.click;

    URL.createObjectURL = vi.fn((obj: Blob | MediaSource) => {
      const url = `blob:test-${++seq}`;
      if (obj instanceof Blob) blobRegistry.set(url, obj);
      return url;
    });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      const blob = blobRegistry.get(this.href);
      if (blob) {
        downloads.push({ filename: this.download, blob });
      }
    };
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    HTMLAnchorElement.prototype.click = origAnchorClick;
    vi.restoreAllMocks();
  });

  function bodyRowTexts(): string[] {
    return Array.from(container.querySelectorAll('tbody tr')).map((tr) => tr.textContent ?? '');
  }

  async function openExportMenu(): Promise<HTMLElement> {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="导出当前页数据（Excel / CSV）"]',
    );
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      trigger!.click();
    });
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    return menu!;
  }

  async function triggerExportMenuItem(labelText: string) {
    const menu = await openExportMenu();
    const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes(labelText),
    );
    expect(item, `Expected menu item containing "${labelText}"`).toBeDefined();
    await act(async () => {
      item!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }

  it('expands/collapses tree rows (per-row and all) and exports only currently expanded rows by default', async () => {
    await act(async () => {
      root.render(
        <DataTable
          data={treeData}
          columns={treeColumns}
          getRowId={(r) => r.id}
          getSubRows={(r) => r.children}
          defaultExpanded
          ariaLabel="机房树形资产"
          exportFileName="auroraops-tree-expanded"
        />,
      );
    });

    // Initially all 5 tree rows are expanded & visible
    expect(bodyRowTexts()).toHaveLength(5);
    expect(container.textContent).toContain('主控节点 A1');

    // Open export menu and verify explicit scope label
    const menu = await openExportMenu();
    expect(menu.textContent).toContain(
      '范围：当前页 · 当前已展开树形行 · 可见列 · 已授权数据（共 5 行，3 列）',
    );
    expect(menu.textContent).toContain('导出 Excel (.xlsx)');
    expect(menu.textContent).toContain('导出 CSV (.csv)');

    // Export Excel while fully expanded
    await act(async () => {
      const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
        el.textContent?.includes('导出 Excel (.xlsx)'),
      );
      item!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe('auroraops-tree-expanded.xlsx');
    const [expandedSheet] = await readXlsxFile(await downloads[0].blob.arrayBuffer());
    expect(expandedSheet.sheet).toBe('机房树形资产');
    expect(expandedSheet.data).toEqual([
      ['节点名称', '主机数', '备注'],
      ['华东核心机房', 24, '=SUM(B2:B4)'],
      ['A 区机柜', 12, '+1+2'],
      ['主控节点 A1', 1, '00123'],
      ['B 区机柜', 12, '正常'],
      ['西南容灾机房', 8, '@ALERT'],
    ]);
    // Verify typed numbers & literal strings
    expect(typeof expandedSheet.data[1][1]).toBe('number');
    expect(typeof expandedSheet.data[3][2]).toBe('string');

    // Collapse ONLY the nested "A 区机柜" branch via its per-row toggle button
    const collapseButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="收起子行"]'),
    );
    expect(collapseButtons).toHaveLength(2); // region-east and rack-a
    await act(async () => {
      collapseButtons[1].click();
    });

    // Now grandchild "主控节点 A1" is hidden; 4 rows remain visible
    expect(bodyRowTexts()).toHaveLength(4);
    expect(container.textContent).not.toContain('主控节点 A1');

    await triggerExportMenuItem('导出 Excel (.xlsx)');
    expect(downloads).toHaveLength(2);
    const [partialSheet] = await readXlsxFile(await downloads[1].blob.arrayBuffer());
    expect(partialSheet.data).toEqual([
      ['节点名称', '主机数', '备注'],
      ['华东核心机房', 24, '=SUM(B2:B4)'],
      ['A 区机柜', 12, '+1+2'],
      ['B 区机柜', 12, '正常'],
      ['西南容灾机房', 8, '@ALERT'],
    ]);

    // Click "全部折叠" -> only 2 root rows remain
    const collapseAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '全部折叠',
    );
    expect(collapseAllBtn).toBeDefined();
    await act(async () => {
      collapseAllBtn!.click();
    });
    expect(bodyRowTexts()).toHaveLength(2);
    expect(container.textContent).not.toContain('A 区机柜');

    // Export both Excel and CSV while collapsed -> both match collapsed tree scope (2 data rows)
    await triggerExportMenuItem('导出 Excel (.xlsx)');
    await triggerExportMenuItem('导出 CSV (.csv)');
    expect(downloads).toHaveLength(4);

    const [collapsedSheet] = await readXlsxFile(await downloads[2].blob.arrayBuffer());
    expect(collapsedSheet.data).toEqual([
      ['节点名称', '主机数', '备注'],
      ['华东核心机房', 24, '=SUM(B2:B4)'],
      ['西南容灾机房', 8, '@ALERT'],
    ]);

    expect(downloads[3].filename).toBe('auroraops-tree-expanded.csv');
    const csvText = await downloads[3].blob.text();
    expect(csvText).toBe('\uFEFF节点名称,主机数,备注\r\n华东核心机房,24,=SUM(B2:B4)\r\n西南容灾机房,8,@ALERT');

    // Click "全部展开" -> all 5 rows visible again
    const expandAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '全部展开',
    );
    await act(async () => {
      expandAllBtn!.click();
    });
    expect(bodyRowTexts()).toHaveLength(5);
    expect(container.textContent).toContain('主控节点 A1');
  });

  it('supports explicit exportTreeScope="all" to include collapsed sub-rows in depth-first order', async () => {
    await act(async () => {
      root.render(
        <DataTable
          data={treeData}
          columns={treeColumns}
          getRowId={(r) => r.id}
          getSubRows={(r) => r.children}
          defaultExpanded={false}
          exportTreeScope="all"
          ariaLabel="完整树形资产"
          exportFileName="auroraops-tree-all"
        />,
      );
    });

    // DOM starts collapsed (2 root rows only)
    expect(bodyRowTexts()).toHaveLength(2);

    const menu = await openExportMenu();
    expect(menu.textContent).toContain(
      '范围：当前页 · 全部已加载树形行（含折叠子行） · 可见列 · 已授权数据（共 5 行，3 列）',
    );

    await act(async () => {
      const item = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
        el.textContent?.includes('导出 Excel (.xlsx)'),
      );
      item!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(downloads).toHaveLength(1);
    const [sheet] = await readXlsxFile(await downloads[0].blob.arrayBuffer());
    expect(sheet.data).toEqual([
      ['节点名称', '主机数', '备注'],
      ['华东核心机房', 24, '=SUM(B2:B4)'],
      ['A 区机柜', 12, '+1+2'],
      ['主控节点 A1', 1, '00123'],
      ['B 区机柜', 12, '正常'],
      ['西南容灾机房', 8, '@ALERT'],
    ]);
  });

  it('exports only visible columns after hiding a column via column visibility controls', async () => {
    await act(async () => {
      root.render(
        <DataTable
          data={treeData}
          columns={treeColumns}
          getRowId={(r) => r.id}
          ariaLabel="可见列测试"
          exportFileName="auroraops-visible-cols"
        />,
      );
    });

    // Open column settings menu and hide "备注"
    const colBtn = container.querySelector<HTMLButtonElement>('button[aria-label="列显示设置"]');
    expect(colBtn).not.toBeNull();
    await act(async () => {
      colBtn!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      colBtn!.click();
    });
    const colMenu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(colMenu).not.toBeNull();
    const noteOption = Array.from(colMenu!.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (el) => el.textContent?.includes('备注'),
    );
    expect(noteOption).toBeDefined();
    await act(async () => {
      noteOption!.click();
    });
    // Close column menu via Escape so export menu can open cleanly
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    await triggerExportMenuItem('导出 Excel (.xlsx)');
    expect(downloads).toHaveLength(1);
    const [sheet] = await readXlsxFile(await downloads[0].blob.arrayBuffer());
    expect(sheet.data[0]).toEqual(['节点名称', '主机数']);
    expect(sheet.data[1]).toEqual(['华东核心机房', 24]);
  });

  it('automatically enables real .xlsx export on DevicesPage and HardwarePage via shared DataTable opt-in', async () => {
    const query = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });
    query.setQueryData(
      ['devices', 1, { name: '', status: '', groupId: '', locationId: '', departmentId: '', page: 1, pageSize: 20 }],
      {
        list: [
          {
            id: 101,
            name: '网关主机-01',
            hostname: 'gw-01',
            ip: '10.0.0.10',
            osName: 'Kylin V10',
            architecture: 'arm64',
            groupName: '核心网络',
            locationPath: '华东/一号楼',
            online: true,
            status: 1,
            heartbeatAt: '2026-12-20 12:00:00',
          },
        ],
        totalCount: 1,
        page: 1,
        pageSize: 20,
        pageCount: 1,
      },
    );
    query.setQueryData(['admin-hardware', 1, 1, '', 0, 0, 0], {
      list: [
        {
          deviceId: 101,
          deviceName: '网关主机-01',
          hostname: 'gw-01',
          ip: '10.0.0.10',
          osName: 'Kylin V10',
          architecture: 'arm64',
          locationPath: '华东/一号楼',
          cpu: '飞腾 FT-2000+',
          gpu: '',
          memory: '64 GB',
          disk: '2 TB NVMe',
        },
      ],
      totalCount: 1,
      page: 1,
      pageSize: 20,
      pageCount: 1,
    });

    const access = buildAccess(
      { permissions: ['GET:/opsDevice/list', 'GET:/opsHardware/overview'] },
      { list: [] },
    );

    // 1. Verify DevicesPage exports auroraops-devices.xlsx
    await act(async () => {
      root.render(
        <QueryClientProvider client={query}>
          <MemoryRouter initialEntries={['/devices']}>
            <AccessProvider access={access}>
              <DevicesPage />
            </AccessProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });

    await triggerExportMenuItem('导出 Excel (.xlsx)');
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe('auroraops-devices.xlsx');
    const [devicesSheet] = await readXlsxFile(await downloads[0].blob.arrayBuffer());
    expect(devicesSheet.sheet).toBe('设备列表');
    expect(devicesSheet.data[0]).toEqual(['设备', '连接状态', '平台', '分组', '位置', '最近心跳', '启用状态']);
    expect(devicesSheet.data[1][0]).toBe('网关主机-01 10.0.0.10');
    expect(devicesSheet.data[1][1]).toBe('在线');
    expect(devicesSheet.data[1][2]).toBe('Kylin V10 · arm64');
    expect(devicesSheet.data[1][3]).toBe('核心网络');
    expect(devicesSheet.data[1][4]).toBe('华东/一号楼');

    // 2. Verify HardwarePage (assets overview) exports auroraops-hardware.xlsx
    await act(async () => {
      root.render(
        <QueryClientProvider client={query}>
          <MemoryRouter initialEntries={['/ops/hardware']}>
            <AccessProvider access={access}>
              <HardwarePage />
            </AccessProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });

    await triggerExportMenuItem('导出 Excel (.xlsx)');
    expect(downloads).toHaveLength(2);
    expect(downloads[1].filename).toBe('auroraops-hardware.xlsx');
    const [hardwareSheet] = await readXlsxFile(await downloads[1].blob.arrayBuffer());
    expect(hardwareSheet.sheet).toBe('硬件资产表格');
    expect(hardwareSheet.data[0]).toEqual([
      '设备',
      'IP 地址',
      '位置',
      '平台',
      'CPU',
      'GPU',
      '内存',
      '磁盘',
      '外设 (USB/打印机/光驱)',
      '采集状态',
    ]);
    expect(hardwareSheet.data[1]).toEqual([
      '网关主机-01',
      '10.0.0.10',
      '华东/一号楼',
      'Kylin V10 · arm64',
      '飞腾 FT-2000+',
      null,
      '64 GB',
      '2 TB NVMe',
      null,
      '未采集',
    ]);
  });
});
