import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEVICE_FILTER_VALUE,
  DeviceFilterToolbar,
  DeviceScopeTreePanel,
  filterScopeTree,
  findScopeLabel,
  toDepartmentTree,
  toLocationTree,
} from '../src/components/patterns/device-filter';

describe('unified device-filter', () => {
  it('filters location and department trees and resolves labels', () => {
    const tree = toLocationTree([
      {
        value: 1,
        label: '华北园区',
        name: '华北园区',
        children: [{ value: 2, label: 'A1 机房', name: 'A1 机房', children: [] }],
      },
      { value: 3, label: '华南园区', name: '华南园区', children: [] },
    ]);

    expect(findScopeLabel(tree, '2')).toBe('A1 机房');
    const filtered = filterScopeTree(tree, '机房');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].label).toBe('华北园区');
    expect(filtered[0].children).toHaveLength(1);

    const depts = toDepartmentTree([{ value: 10, label: '运维部', children: [] } as never]);
    expect(findScopeLabel(depts, '10')).toBe('运维部');
  });

  it('renders node counts and selected scope chips in DeviceScopeTreePanel', () => {
    const html = renderToStaticMarkup(
      <DeviceScopeTreePanel
        open={true}
        onToggleOpen={() => {}}
        canLocation={true}
        canDepartment={false}
        locations={[{ value: 1, label: '总控机房', name: '总控机房', children: [] }]}
        departments={[]}
        locationId="1"
        departmentId=""
        onSelectLocation={() => {}}
        onSelectDepartment={() => {}}
        locationCounts={{ '1': 18 }}
      />,
    );

    expect(html).toContain('总控机房');
    expect(html).toContain('>18<');
    expect(html).toContain('位置: 总控机房');
  });

  it('renders active filter chips, scope toggle and reset action in DeviceFilterToolbar', () => {
    const html = renderToStaticMarkup(
      <DeviceFilterToolbar
        value={{ ...DEFAULT_DEVICE_FILTER_VALUE, keyword: 'kylin' }}
        onChange={() => {}}
        onReset={() => {}}
        hasScopeCapability={true}
        hasScopeSelection={true}
        treeOpen={false}
        onToggleTree={() => {}}
        features={{ scopeToggle: true, keyword: true, online: true, platform: true }}
        activeChips={[{ key: 'location', label: '位置: 总控机房', onRemove: () => {} }]}
      />,
    );

    expect(html).toContain('范围树');
    expect(html).toContain('位置: 总控机房');
    expect(html).toContain('清空筛选');
  });
});
