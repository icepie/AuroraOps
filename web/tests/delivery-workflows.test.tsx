// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceRow } from '../src/api/contracts';
import { TooltipProvider } from '../src/components/ui';
import { appendTargets, DeliveryTargets, loadDeliveryDevices } from '../src/features/devices/DeliveryTargets';
import { WallpaperSettingsPage } from '../src/features/devices/WallpaperSettingsPage';
import { matchesDeploymentPackage, normalizeDeploymentPlatform } from '../src/features/software/deployment-compatibility';
import { SoftwareDeployPage } from '../src/features/software/SoftwareDeployPage';
import type { SoftwarePackage } from '../src/features/software/SoftwareEditorDialog';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 1, token: 'fixture-token', username: 'ops' } }),
}));

function device(id: number, osName = 'Windows 11', architecture = 'amd64', online = true): DeviceRow {
  return {
    id, name: `终端 ${id}`, hostname: '', ip: '', groupId: 0, groupName: '', macAddress: '',
    deviceType: 'desktop', osName, architecture, kernelVersion: '', clientVersion: '',
    location: '', heartbeatAt: null, monitorReportedAt: null, remark: '', status: 1,
    createdAt: '', updatedAt: '', online,
  };
}

function packageFixture(id: number, name: string, platform = 'windows'): SoftwarePackage {
  return {
    id, name, platform, version: '1.2', category: '其他', description: '', arch: 'all',
    filename: 'setup.exe', size: 123, sha256: '', installPreset: 'custom', installArgs: '',
    autoInstallOnEnroll: false, autoInstallOnOnline: false, createdAt: '', createdBy: 'ops',
  };
}

let root: Root;
let container: HTMLDivElement;
let query: QueryClient;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  query = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  sessionStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  query.clear();
  container.remove();
  vi.unstubAllGlobals();
});

function render(component: React.ReactNode) {
  act(() => root.render(
    <QueryClientProvider client={query}>
      <TooltipProvider>{component}</TooltipProvider>
    </QueryClientProvider>,
  ));
}

function click(text: string, index = 0) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .filter((candidate) => candidate.textContent?.trim() === text)[index];
  expect(button, text).toBeDefined();
  expect(button.disabled, text).toBe(false);
  act(() => button.click());
}

describe('delivery target selection', () => {
  it('loads all server pages with connection status and enforces a batch limit without truncation', async () => {
    const rows = Array.from({ length: 401 }, (_, index) => device(index + 1));
    const fetchPage = vi.fn<typeof import('../src/api/operations').getDevices>(async (_token, filters) => {
      const offset = (filters.page - 1) * filters.pageSize;
      return { list: rows.slice(offset, offset + filters.pageSize), page: filters.page,
        pageSize: filters.pageSize, pageCount: 3, totalCount: rows.length };
    });
    expect(await loadDeliveryDevices('fixture', undefined, fetchPage)).toHaveLength(401);
    expect(fetchPage.mock.calls.map(([, filter]) => [filter.page, filter.pageSize, filter.delivery]))
      .toEqual([[1, 200, true], [2, 200, true], [3, 200, true]]);
    const firstHundred = rows.slice(0, 100).map((item) => item.id);
    expect(appendTargets(firstHundred, [100], 100)).toEqual(firstHundred);
    expect(appendTargets(firstHundred, [101], 100)).toBeNull();
  });

  it('keeps targets selected across pages and shows targets hidden by a filter', () => {
    const devices = Array.from({ length: 25 }, (_, index) => device(index + 1));
    function Fixture() {
      const [selected, setSelected] = useState<number[]>([]);
      const [filtered, setFiltered] = useState(devices);
      return (
        <>
          <button onClick={() => setFiltered(devices.slice(1, 2))}>筛掉已选</button>
          <DeliveryTargets devices={devices} filtered={filtered} selected={selected} onChange={setSelected}
            eligible={() => true} loading={false} error={false} reload={() => {}} />
        </>
      );
    }
    render(<Fixture />);
    const choose = (label: string) => {
      const row = [...container.querySelectorAll('label')].find((element) => element.textContent?.includes(label));
      if (!row) throw new Error(`missing ${label}`);
      act(() => row.querySelector('input')?.click());
    };
    choose('终端 1');
    click('下一页');
    choose('终端 21');
    click('筛掉已选');
    expect(container.textContent).toContain('2 台不在当前筛选结果');
    click('查看已选');
    expect(container.querySelectorAll('input:checked')).toHaveLength(2);
  });
});

describe('software deployment', () => {
  it('matches artifacts, install hooks and legacy package metadata without classifying Darwin as Windows', () => {
    const pkg = { ...packageFixture(1, 'Agent', 'linux'), arch: 'arm64' };
    expect(normalizeDeploymentPlatform('Darwin')).toBe('macos');
    expect(matchesDeploymentPackage(pkg, device(1, 'Kylin V10', 'aarch64'))).toBe(true);
    expect(matchesDeploymentPackage(pkg, device(2, 'Darwin', 'arm64'))).toBe(false);
    expect(matchesDeploymentPackage({ ...pkg, installScripts: [{ platform: 'all', arch: 'all', shell: 'sh', preRemove: 'remove' }] }, device(2, 'Darwin'))).toBe(false);
    expect(matchesDeploymentPackage({ ...pkg, installScripts: [{ platform: 'macos', arch: 'all', shell: 'sh', script: 'install' }] }, device(2, 'Darwin'))).toBe(true);
  });

  it('requires an explicit package and clears selected targets when switching packages', () => {
    query.setQueryData(['software-packages', 1], { list: [packageFixture(1, 'First App'), packageFixture(2, 'Second App')] });
    query.setQueryData(['delivery-devices', 1], [device(1), device(2, 'Windows 11', 'amd64', false)]);
    render(<SoftwareDeployPage />);
    click('选择终端');
    expect(container.textContent).toContain('请选择要下发的软件');
    click('返回软件仓库');
    click('下发', 0);
    act(() => container.querySelector<HTMLInputElement>('label input[type=checkbox]')?.click());
    click('选择筛选结果');
    click('确认下发（2 台）');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('在线 1 台，离线 1 台');
    click('取消');
    click('更换软件');
    click('下发', 1);
    expect(container.textContent).toContain('Second App · 1.2');
    expect(container.textContent).toContain('已选 0 / 100 台');
  });
});

it('submits a wallpaper draft to the receipt workflow without saving global policy', async () => {
  query.setQueryData(['ops-wallpaper-policy', 1], { id: 1, version: 0, fit: 'fill', serverFilePath: '' });
  query.setQueryData(['ops-wallpaper-presets', 1], { list: [] });
  query.setQueryData(['ops-wallpaper-status', 1], { list: [] });
  query.setQueryData(['site-branding'], { name: 'AuroraOps', logoUrl: '', iconUrl: '', version: 'default' });
  query.setQueryData(['delivery-devices', 1], [device(1), device(2, 'Windows 11', 'amd64', false)]);
  vi.stubGlobal('Image', class {
    naturalWidth = 1920;
    naturalHeight = 1080;
    onload?: () => void;
    set src(_url: string) { queueMicrotask(() => this.onload?.()); }
  });
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
    requests.push(url.pathname);
    if (url.pathname === '/admin/opsDevice/batchWallpaper') {
      const body = options.body as FormData;
      expect(body.get('deviceIds')).toBe('[1]');
      expect(body.get('async')).toBe('true');
      expect(body.get('file')).toBeInstanceOf(File);
      return Response.json({ code: 0, data: { jobId: 'job-1', status: 'completed', total: 1, succeeded: 1, failed: 0,
        results: [{ deviceId: 1, deviceName: '终端 1', ok: true, message: '已应用' }] } });
    }
    if (url.pathname === '/admin/opsDevice/wallpaperStatus') return Response.json({ code: 0, data: { list: [] } });
    throw new Error(`unexpected request: ${url.pathname}`);
  }));
  render(<WallpaperSettingsPage />);
  const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['image'], 'draft.png', { type: 'image/png' })] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  click('选择终端');
  click('选择筛选结果');
  click('确认下发（1 台）');
  await act(async () => {
    click('提交下发');
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(container.textContent).toContain('成功 1');
  expect(container.textContent).toContain('返回选终端');
  expect(requests.filter((path) => path === '/admin/opsDevice/batchWallpaper')).toHaveLength(1);
  expect(requests).not.toContain('/admin/opsDevice/wallpaperPolicy');
});
