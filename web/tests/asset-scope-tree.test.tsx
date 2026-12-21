import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssetScopeTree } from '../src/features/inventory/AssetScopeTree';
import type { HardwareRecord } from '../src/features/admin/data';

const fixture = (id: number, label: string, locationId: number, departmentId = 0): HardwareRecord => ({
  deviceId: id,
  deviceName: label,
  hostname: '',
  ip: '',
  locationId,
  departmentId,
  osName: '',
  architecture: '',
  cpu: '',
  gpu: '',
  memory: '',
  disk: '',
});

const baseScope = {
  allowed: true,
  selected: 0,
  set: () => {},
  failed: false,
  loading: false,
  retry: () => {},
};

describe('asset scope tree', () => {
  it('uses only displayed devices, explains pagination without dev jargon, and hides unauthorized views', () => {
    const result = renderToStaticMarkup(
      <AssetScopeTree
        scopes={{
          location: { ...baseScope, tree: [{ value: 3, label: '园区', children: [{ value: 9, label: '机房' }] }] },
          department: { ...baseScope, allowed: false },
        }}
        rows={[fixture(10, '本页终端', 9), fixture(11, '目录外终端', 99), fixture(12, '待归类', 0)]}
        page={2}
        pageCount={4}
        waiting={false}
        failed={false}
        device={null}
        selectDevice={() => {}}
      />,
    );
    expect(result).toContain('第 2 / 4 页');
    expect(result).toContain('换页查看更多');
    expect(result).toContain('目录范围外的设备仅在表格显示');
    expect(result).toContain('本页终端');
    expect(result).toContain('待归类');
    expect(result).not.toContain('目录外终端');
    expect(result).not.toContain('按部门');
    expect(result).not.toContain('设备叶子');
    expect(result).toContain('motion-reduce:transition-none');
  });

  it('clearly displays combined selected location, department, and exact device even when collapsed', () => {
    const result = renderToStaticMarkup(
      <AssetScopeTree
        scopes={{
          location: {
            ...baseScope,
            selected: 9,
            tree: [{ value: 3, label: '上海总部园区', children: [{ value: 9, label: '核心机房' }] }],
          },
          department: {
            ...baseScope,
            selected: 21,
            tree: [{ value: 20, label: '基础架构中心', children: [{ value: 21, label: '平台运维组' }] }],
          },
        }}
        rows={[fixture(10, '核心网关-01', 9, 21)]}
        page={1}
        pageCount={1}
        waiting={false}
        failed={false}
        device={{ id: 10, label: '核心网关-01' }}
        selectDevice={() => {}}
      />,
    );
    expect(result).toContain('已筛 3 项');
    expect(result).toContain('上海总部园区 / 核心机房');
    expect(result).toContain('基础架构中心 / 平台运维组');
    expect(result).toContain('核心网关-01');
    expect(result).toContain('aria-label="取消位置范围"');
    expect(result).toContain('aria-label="取消部门范围"');
    expect(result).toContain('aria-label="清除设备筛选"');
    expect(result).toContain('aria-pressed="true"');
  });

  it('explains filtered empty state and empty directory in plain language', () => {
    const filteredEmpty = renderToStaticMarkup(
      <AssetScopeTree
        scopes={{
          location: { ...baseScope, selected: 9, tree: [{ value: 9, label: '空闲机房' }] },
          department: { ...baseScope, allowed: false },
        }}
        rows={[]}
        page={1}
        pageCount={0}
        waiting={false}
        failed={false}
        device={null}
        selectDevice={() => {}}
      />,
    );
    expect(filteredEmpty).toContain('当前筛选条件下第 1 页暂无匹配设备');
    expect(filteredEmpty).toContain('空闲机房');
    expect(filteredEmpty).not.toContain('设备叶子');

    const emptyDirectory = renderToStaticMarkup(
      <AssetScopeTree
        scopes={{
          location: { ...baseScope, tree: [] },
          department: { ...baseScope, allowed: false },
        }}
        rows={[]}
        page={1}
        pageCount={0}
        waiting={false}
        failed={false}
        device={null}
        selectDevice={() => {}}
      />,
    );
    expect(emptyDirectory).toContain('暂无可用位置目录');
    expect(emptyDirectory).toContain('当前第 1 页暂无可展示的设备记录');
  });

  it('renders search filter input, quick filter pills, and all-scope reset row for rich hardware rows', () => {
    const rich: HardwareRecord = {
      ...fixture(1, '银河麒麟-md-pc', 0),
      ip: '192.168.200.178',
      osName: 'Kylin V10 SP1',
      online: true,
      peripheralCount: 1,
      unackedChangeCount: 2,
    };
    const html = renderToStaticMarkup(
      <AssetScopeTree
        scopes={{
          location: { ...baseScope, tree: [] },
          department: { ...baseScope, tree: [] },
        }}
        rows={[rich]}
        page={1}
        pageCount={1}
        waiting={false}
        failed={false}
        device={null}
        selectDevice={() => {}}
      />,
    );
    expect(html).toContain('placeholder="筛选位置或设备…"');
    expect(html).toContain('全部位置');
    expect(html).toContain('aria-label="快捷筛选"');
    expect(html).toContain('有外设');
    expect(html).toContain('待核查');
    expect(html).toContain('192.168.200.178');
  });
});
