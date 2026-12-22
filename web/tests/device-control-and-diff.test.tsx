// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import {
  GitHubDiffStat,
  HardwareDiffView,
  computeInlineDiff,
  formatDiffItemLabel,
  fromChangeEvents,
} from '../src/features/assets/HardwareDiffView';
import { DeviceActionMenu } from '../src/features/devices/DeviceActionMenu';
import {
  clearRememberedScreenSources,
  countRememberedScreenSources,
  loadControlPreferences,
  saveControlPreferences,
} from '../src/features/devices/control-preferences';
import type { DeviceRow } from '../src/api/contracts';
import type { InventoryChangeEvent } from '../src/api/inventory';

const sampleDevice: DeviceRow = {
  id: 42,
  name: '研发-工作站-01',
  hostname: 'dev-ws-01',
  ip: '192.168.1.42',
  osName: 'Windows 11',
  architecture: 'amd64',
  status: 1,
  online: true,
  groupId: 1,
  locationId: 2,
  departmentId: 3,
};

describe('HardwareDiffView (GitHub Diff style)', () => {
  it('strips duplicated category prefixes cleanly', () => {
    expect(formatDiffItemLabel('monitor', '显示器 Generic Non-PnP Monitor')).toBe(
      'Generic Non-PnP Monitor',
    );
    expect(formatDiffItemLabel('gpu', '显卡 Microsoft Basic Render Driver')).toBe(
      'Microsoft Basic Render Driver',
    );
    expect(formatDiffItemLabel('nic', '网卡 enaphyt46i0')).toBe('enaphyt46i0');
    expect(formatDiffItemLabel('motherboard', '主板与 BIOS')).toBe('主板与 BIOS');
  });

  it('computes inline token diff highlighting only changed tokens', () => {
    const { beforeSegments, afterSegments } = computeInlineDiff(
      '16 GiB · DDR4 · 2666 MHz',
      '32 GiB · DDR4 · 3200 MHz',
    );
    expect(beforeSegments.some((s) => s.changed && s.text.includes('16'))).toBe(true);
    expect(afterSegments.some((s) => s.changed && s.text.includes('32'))).toBe(true);
  });

  it('renders unified and split diff with clean added/removed/modified semantics', () => {
    const events: InventoryChangeEvent[] = [
      {
        id: 1,
        deviceId: 42,
        snapshotId: 'snap-1',
        category: 'monitor',
        itemKey: 'mon-1',
        fieldLabel: '显示器 Generic Non-PnP Monitor',
        changeType: 'removed',
        beforeState: 'present',
        afterState: 'removed',
        beforeValue: '',
        afterValue: '',
        ackStatus: 'unacked',
      },
      {
        id: 2,
        deviceId: 42,
        snapshotId: 'snap-1',
        category: 'gpu',
        itemKey: 'gpu-1',
        fieldLabel: '显卡 DRM Graphics',
        changeType: 'added',
        beforeState: 'none',
        afterState: 'present',
        beforeValue: '',
        afterValue: 'DRM Graphics · PCIe',
        ackStatus: 'acked',
        ackedBy: 'admin',
        ackNote: '已核查',
      },
      {
        id: 3,
        deviceId: 42,
        snapshotId: 'snap-1',
        category: 'memory_physical',
        itemKey: 'mem-1',
        fieldLabel: '物理内存',
        changeType: 'modified',
        beforeState: 'present',
        afterState: 'present',
        beforeValue: '16 GiB DDR4',
        afterValue: '32 GiB DDR4',
        ackStatus: 'unacked',
      },
    ];

    const entries = fromChangeEvents(events);
    const unifiedHtml = renderToStaticMarkup(
      <HardwareDiffView entries={entries} mode="unified" hunkSummary="内存扩容与外设变化" />,
    );
    expect((unifiedHtml.match(/data-diff-line="removed"/g) ?? []).length).toBe(2);
    expect((unifiedHtml.match(/data-diff-line="added"/g) ?? []).length).toBe(2);
    expect(unifiedHtml).not.toContain('已移除');
    expect(unifiedHtml).not.toContain('未采集');
    expect(unifiedHtml).toContain('Generic Non-PnP Monitor');
    expect(unifiedHtml).toContain('已由 admin 核查：已核查');

    const splitHtml = renderToStaticMarkup(
      <HardwareDiffView entries={entries} mode="split" hunkSummary="内存扩容与外设变化" />,
    );
    expect((splitHtml.match(/data-diff-split-row=""/g) ?? []).length).toBe(3);
  });

  it('renders GitHubDiffStat with 5 proportional blocks', () => {
    const html = renderToStaticMarkup(<GitHubDiffStat added={2} modified={1} removed={1} />);
    expect(html).toContain('data-github-diffstat=""');
    expect(html).toContain('+2');
    expect(html).toContain('~1');
    expect(html).toContain('−1');
    expect((html.match(/rounded-\[1\.5px\]/g) ?? []).length).toBe(5);
  });
});

describe('DeviceActionMenu single-device controls', () => {
  it('renders trigger and mounts cleanly when actions are permitted', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    act(() => {
      root.render(
        <MemoryRouter>
          <DeviceActionMenu
            device={sampleDevice}
            handlers={{
              canDetail: true,
              canEdit: true,
              canAssignLocation: true,
              canAssignDepartment: true,
              canPower: true,
              canExec: true,
              canCollect: true,
              canStatus: true,
              canDelete: true,
              onRename: vi.fn(),
              onAssign: vi.fn(),
              onCollect: vi.fn(),
              onPower: vi.fn(),
              onToggleStatus: vi.fn(),
              onDelete: vi.fn(),
            }}
          />
        </MemoryRouter>,
      );
    });

    const trigger = host.querySelector('button[data-device-action-trigger="42"]');
    expect(trigger).toBeTruthy();
    expect(trigger?.getAttribute('aria-label')).toContain('更多操作 研发-工作站-01');

    act(() => {
      root.unmount();
    });
    host.remove();
  });
});

describe('Device control preferences & toast z-index contract', () => {
  it('persists batch timeout, high-risk confirmation, and cleans remembered desktop screens', () => {
    window.localStorage.clear();
    expect(loadControlPreferences()).toEqual({
      batchDefaultTimeoutSec: 30,
      confirmHighRiskPower: true,
    });
    saveControlPreferences({ batchDefaultTimeoutSec: 90, confirmHighRiskPower: false });
    expect(loadControlPreferences()).toEqual({
      batchDefaultTimeoutSec: 90,
      confirmHighRiskPower: false,
    });

    window.localStorage.setItem(
      'auroraops.desktop.device-sources.v1',
      JSON.stringify({ '1': 'display:0', '2': 'display:1' }),
    );
    expect(countRememberedScreenSources()).toBe(2);
    clearRememberedScreenSources();
    expect(countRememberedScreenSources()).toBe(0);
  });

  it('keeps toast container above modal dialogs, drawers, icon pickers, and lock screen', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/bb/toast.css'), 'utf8');
    const match = css.match(/\[data-bb-toaster\][\s\S]*?z-index:\s*(\d+)\s*;/);
    expect(match).toBeTruthy();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(110);
  });
});
