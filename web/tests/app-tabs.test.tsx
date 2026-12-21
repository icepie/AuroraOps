// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppTabs } from '../src/components/AppTabs';
import { defaultHomeTab, useWorkspaceTabs, type WorkspaceTab } from '../src/state/tabs';

vi.mock('@radix-ui/react-dropdown-menu', async (load) => {
  const actual = await load<typeof import('@radix-ui/react-dropdown-menu')>();
  return {
    ...actual,
    Portal: ({ children }: { children: React.ReactNode }) => children,
  };
});

const readWebFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const SAMPLE_TABS: WorkspaceTab[] = [
  { key: '/dashboard', path: '/dashboard', title: '运维总览', pinned: true },
  { key: '/devices', path: '/devices', title: '设备目录' },
  { key: '/ops/terminal?deviceId=1024', path: '/ops/terminal?deviceId=1024', title: '远程终端 #1024' },
  { key: '/ops/hardware', path: '/ops/hardware', title: '硬件清册' },
];

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="loc">{`${loc.pathname}${loc.search}`}</output>;
}

describe('AppTabs GetBB-aligned visuals, accessibility, overflow, and preserved AuroraOps logic', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useWorkspaceTabs.setState({
      tabs: SAMPLE_TABS,
      activeKey: '/ops/terminal?deviceId=1024',
      history: ['/ops/terminal?deviceId=1024', '/devices', '/dashboard'],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useWorkspaceTabs.setState({
      tabs: [defaultHomeTab],
      activeKey: defaultHomeTab.key,
      history: [defaultHomeTab.key],
    });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderTabs(initialEntry = '/ops/terminal?deviceId=1024') {
    const queryClient = new QueryClient();
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[initialEntry]}>
            <AppTabs />
            <LocationProbe />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  }

  it('renders null when there are no open tabs', () => {
    useWorkspaceTabs.setState({ tabs: [], activeKey: '', history: [] });
    renderTabs('/dashboard');
    expect(container.querySelector('[data-workspace-tabs]')).toBeNull();
  });

  it('preserves AuroraOps tab switching, pinned tab protection, and close navigation logic', () => {
    renderTabs();

    const tablist = container.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute('aria-label')).toBe('已打开页面标签');

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(4);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('true');

    // Pinned tab has no close button; closable tabs have vector SVG close icons
    expect(container.querySelector('[aria-label="关闭标签 运维总览"]')).toBeNull();
    const closeTerminal = container.querySelector<HTMLButtonElement>('[aria-label="关闭标签 远程终端 #1024"]');
    expect(closeTerminal).not.toBeNull();
    expect(closeTerminal?.querySelector('svg')).not.toBeNull();
    expect(closeTerminal?.textContent?.trim()).toBe('');

    // Clicking an inactive tab navigates without mutating tab list order
    act(() => {
      tabs[1]?.click();
    });
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('/devices');

    // Closing active tab uses AuroraOps history fallback and navigates to returned path
    act(() => {
      closeTerminal?.click();
    });
    expect(useWorkspaceTabs.getState().tabs.map((t) => t.key)).toEqual([
      '/dashboard',
      '/devices',
      '/ops/hardware',
    ]);
    expect(useWorkspaceTabs.getState().activeKey).toBe('/devices');
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('/devices');
  });

  it('aligns visual tokens, dividers, sizing, hover, and close affordance with GetBB without stale CSS vars', () => {
    const appTabsSrc = readWebFile('src/components/AppTabs.tsx');
    const stylesSrc = readWebFile('src/styles.css');

    // Stale broken variables must not reappear
    expect(appTabsSrc).not.toContain('--line');
    expect(appTabsSrc).not.toContain('--surface)');
    expect(appTabsSrc).not.toContain('--accent-soft');
    expect(appTabsSrc).not.toContain('rgba(37,99,235');

    // GetBB semantic surface, seam, selection, hover, sizing, and reduced-motion hooks
    expect(appTabsSrc).toContain('bg-sidebar');
    expect(appTabsSrc).toContain('border-border-seam');
    expect(appTabsSrc).toContain('bg-state-active');
    expect(appTabsSrc).toContain('hover:bg-state-hover');
    expect(appTabsSrc).toContain('text-muted-foreground');
    expect(appTabsSrc).toContain('max-md:pointer-coarse:h-9');
    expect(appTabsSrc).toContain('motion-reduce:transition-none');

    // CSS defines .no-scrollbar and covers [data-workspace-tabs] under prefers-reduced-motion
    expect(stylesSrc).toContain('.no-scrollbar');
    expect(stylesSrc).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\[data-workspace-tabs\]/s);

    renderTabs();
    const bar = container.querySelector('[data-workspace-tabs]');
    expect(bar?.getAttribute('data-surface-tone')).toBe('sidebar');
    expect(container.querySelector('[data-workspace-tab-divider]')).not.toBeNull();
    expect(container.querySelector('[data-workspace-tab-actions-divider]')).not.toBeNull();
    expect(container.querySelectorAll('[data-overflow-fade]')).toHaveLength(2);
    expect(container.querySelector('[aria-label="标签操作"]')).not.toBeNull();
  });

  it('tracks overflow with edge fades, scroll chevrons, focus handoff, wheel translation, and reduced-motion scroll behavior', () => {
    let resizeCallback: ResizeObserverCallback | undefined;
    let rafCallback: FrameRequestCallback | undefined;
    let reducedMotion = false;

    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

    renderTabs();

    const strip = container.querySelector<HTMLDivElement>('[data-workspace-tab-strip]')!;
    const viewport = container.querySelector<HTMLDivElement>('.no-scrollbar')!;
    const content = container.querySelector<HTMLDivElement>('[data-workspace-tab-content]')!;
    const leftBtn = container.querySelector<HTMLButtonElement>('[aria-label="向左滚动标签"]')!;
    const rightBtn = container.querySelector<HTMLButtonElement>('[aria-label="向右滚动标签"]')!;
    const leftFade = container.querySelector<HTMLDivElement>('[data-overflow-fade="left"]')!;
    const rightFade = container.querySelector<HTMLDivElement>('[data-overflow-fade="right"]')!;

    // Initially collapsed without overflow
    expect(leftBtn.getAttribute('aria-hidden')).toBe('true');
    expect(rightBtn.getAttribute('aria-hidden')).toBe('true');
    expect(leftBtn.tabIndex).toBe(-1);
    expect(rightBtn.tabIndex).toBe(-1);

    // Simulate horizontal overflow at scrollLeft = 0
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 260 });
    Object.defineProperty(content, 'scrollWidth', { configurable: true, value: 640 });
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 240 },
      scrollWidth: { configurable: true, value: 640 },
      scrollLeft: { configurable: true, value: 0, writable: true },
    });

    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });

    expect(leftBtn.getAttribute('aria-hidden')).toBe('true');
    expect(rightBtn.getAttribute('aria-hidden')).toBe('false');
    expect(rightBtn.tabIndex).toBe(0);
    expect(leftFade.className).toContain('opacity-0');
    expect(rightFade.className).toContain('opacity-100');

    // Clicking right chevron scrolls smoothly by 140px when motion is allowed
    const scrollBy = vi.fn();
    Object.defineProperty(viewport, 'scrollBy', { configurable: true, value: scrollBy });
    act(() => {
      rightBtn.click();
    });
    expect(scrollBy).toHaveBeenCalledWith({ left: 140, behavior: 'smooth' });

    // Under prefers-reduced-motion: reduce, scrolling uses auto instead of smooth
    reducedMotion = true;
    act(() => {
      rightBtn.click();
    });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 140, behavior: 'auto' });

    // Vertical wheel translates into horizontal scroll
    const wheelEvent = new WheelEvent('wheel', { deltaY: 80, cancelable: true });
    act(() => {
      viewport.dispatchEvent(wheelEvent);
    });
    expect(wheelEvent.defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(80);

    // Focus handoff when right scroll button reaches end and disables
    rightBtn.focus();
    expect(document.activeElement).toBe(rightBtn);
    viewport.scrollLeft = 400;
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
      rafCallback?.(0);
    });
    expect(rightBtn.getAttribute('aria-hidden')).toBe('true');
    expect(leftBtn.getAttribute('aria-hidden')).toBe('false');
    expect(document.activeElement).toBe(leftBtn);
  });

  it('supports drag-and-drop reordering of unpinned tabs while keeping pinned tabs locked', () => {
    renderTabs();

    const pills = Array.from(container.querySelectorAll<HTMLDivElement>('[data-tab-pill]'));
    expect(pills[0]?.getAttribute('draggable')).toBe('false');
    expect(pills[1]?.getAttribute('draggable')).toBe('true');
    expect(pills[3]?.getAttribute('draggable')).toBe('true');

    // Reorder store: move /ops/hardware before /devices
    act(() => {
      useWorkspaceTabs.getState().reorderTab('/ops/hardware', '/devices', 'before');
    });
    expect(useWorkspaceTabs.getState().tabs.map((t) => t.key)).toEqual([
      '/dashboard',
      '/ops/hardware',
      '/devices',
      '/ops/terminal?deviceId=1024',
    ]);

    // Pinned tab cannot be moved or displaced
    act(() => {
      useWorkspaceTabs.getState().reorderTab('/dashboard', '/devices', 'after');
      useWorkspaceTabs.getState().reorderTab('/devices', '/dashboard', 'before');
    });
    expect(useWorkspaceTabs.getState().tabs[0]?.key).toBe('/dashboard');
  });

  it('opens a custom right-click context menu on tabs with close-left, close-right, close-others, close-all, and Escape dismissal', () => {
    renderTabs();

    const targetPill = container.querySelector<HTMLDivElement>(
      '[data-tab-key="/ops/terminal?deviceId=1024"]',
    )!;
    const ctxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 240,
      clientY: 48,
    });
    act(() => {
      targetPill.dispatchEvent(ctxEvent);
    });
    expect(ctxEvent.defaultPrevented).toBe(true);

    const menu = document.body.querySelector<HTMLDivElement>('[data-tab-context-menu]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain('重新加载');
    expect(menu?.textContent).toContain('关闭左侧标签');
    expect(menu?.textContent).toContain('关闭右侧标签');
    expect(menu?.textContent).toContain('关闭全部标签');

    // Close tabs to the left of terminal (closes /devices, keeps pinned /dashboard)
    const closeLeftBtn = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (b) => b.textContent?.includes('关闭左侧标签'),
    )!;
    act(() => {
      closeLeftBtn.click();
    });
    expect(document.body.querySelector('[data-tab-context-menu]')).toBeNull();
    expect(useWorkspaceTabs.getState().tabs.map((t) => t.key)).toEqual([
      '/dashboard',
      '/ops/terminal?deviceId=1024',
      '/ops/hardware',
    ]);

    // Re-open on /dashboard (pinned) and verify Escape dismisses menu
    const homePill = container.querySelector<HTMLDivElement>('[data-tab-key="/dashboard"]')!;
    act(() => {
      homePill.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const homeMenu = document.body.querySelector<HTMLDivElement>('[data-tab-context-menu]');
    expect(homeMenu).not.toBeNull();
    const closeCurrent = Array.from(homeMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (b) => b.textContent?.includes('关闭当前标签'),
    )!;
    expect(closeCurrent.disabled).toBe(true);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[data-tab-context-menu]')).toBeNull();
  });
});
