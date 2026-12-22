// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { LockScreen, useIdleLockScreen } from '../src/components/LockScreen';
import { ThemeSettingsDrawer } from '../src/components/ThemeSettingsDrawer';
import { ACCENT_PRESETS, DEFAULT_PREFS, useWorkspace } from '../src/state/workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const verifyOwnPasswordMock = vi.fn();
vi.mock('../src/api/operations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/operations')>();
  return {
    ...actual,
    verifyOwnPassword: (...args: unknown[]) => verifyOwnPasswordMock(...args),
  };
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function makeQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  localStorage.clear();
  verifyOwnPasswordMock.mockReset();
  useWorkspace.setState({
    ...DEFAULT_PREFS,
    compactSidebar: false,
    locked: false,
    lockedAt: null,
  });
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('Theme, Layout & HotGo LockScreen', () => {
  it('persists layout, accent, sidebar tone, display toggles, and resets cleanly', () => {
    const store = useWorkspace.getState();
    store.setTheme('dark');
    store.setAccent('aurora');
    store.setLayout('mix');
    store.setSidebarTone('dark');
    store.setSidebarWidth('wide');
    store.setShowTabs(false);
    store.setShowBreadcrumbs(false);
    store.setCompactRows(true);
    store.setLockAutoMinutes(15);

    const updated = useWorkspace.getState();
    expect(updated.theme).toBe('dark');
    expect(updated.accent).toBe('aurora');
    expect(updated.layout).toBe('mix');
    expect(updated.sidebarTone).toBe('dark');
    expect(updated.sidebarWidth).toBe('wide');
    expect(updated.showTabs).toBe(false);
    expect(updated.showBreadcrumbs).toBe(false);
    expect(updated.compactRows).toBe(true);
    expect(updated.lockAutoMinutes).toBe(15);

    const storedPrefs = JSON.parse(localStorage.getItem('auroraops.workspace-prefs.v1') || '{}');
    expect(storedPrefs).toMatchObject({
      accent: 'aurora',
      layout: 'mix',
      sidebarTone: 'dark',
      sidebarWidth: 'wide',
      showTabs: false,
      showBreadcrumbs: false,
      compactRows: true,
      lockAutoMinutes: 15,
    });

    updated.resetPreferences();
    expect(useWorkspace.getState()).toMatchObject(DEFAULT_PREFS);
  });

  it('renders ThemeSettingsDrawer controls and triggers lockScreen from drawer action', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onOpenChange = vi.fn();

    act(() => {
      root!.render(<ThemeSettingsDrawer open onOpenChange={onOpenChange} />);
    });

    const drawer = document.querySelector('[data-theme-settings-drawer]');
    expect(drawer).toBeTruthy();

    for (const preset of ACCENT_PRESETS) {
      expect(drawer!.textContent).toContain(preset.label);
    }
    expect(drawer!.textContent).toContain('左侧菜单');
    expect(drawer!.textContent).toContain('顶部菜单');
    expect(drawer!.textContent).toContain('混合菜单');
    expect(drawer!.textContent).toContain('深色侧栏');

    // Switch layout to top
    const topBtn = Array.from(drawer!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('顶部菜单'),
    );
    expect(topBtn).toBeTruthy();
    act(() => topBtn!.click());
    expect(useWorkspace.getState().layout).toBe('top');

    // Switch accent to emerald
    const emeraldBtn = Array.from(drawer!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('翡翠绿'),
    );
    expect(emeraldBtn).toBeTruthy();
    act(() => emeraldBtn!.click());
    expect(useWorkspace.getState().accent).toBe('emerald');

    // Click immediate lock button
    const lockBtn = Array.from(drawer!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即锁定屏幕'),
    );
    expect(lockBtn).toBeTruthy();
    act(() => lockBtn!.click());
    expect(useWorkspace.getState().locked).toBe(true);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders HotGo LockScreen clock stage, verifies password via backend API, and unlocks', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useWorkspace.getState().lockScreen();
    expect(JSON.parse(localStorage.getItem('auroraops.lockscreen.v1') || '{}').locked).toBe(true);

    const onLogout = vi.fn();
    const onSessionExpired = vi.fn();
    const query = makeQueryClient();

    act(() => {
      root!.render(
        <QueryClientProvider client={query}>
          <LockScreen
            memberId={1}
            username="admin"
            realName="系统管理员"
            token="valid-jwt"
            onLogout={onLogout}
            onSessionExpired={onSessionExpired}
          />
        </QueryClientProvider>,
      );
    });

    const lockEl = container.querySelector('[data-lock-screen]');
    expect(lockEl).toBeTruthy();
    expect(lockEl!.textContent).toContain('点击屏幕或按任意键输入密码解锁');

    // Click clock stage to reveal password card
    const clockBtn = Array.from(lockEl!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点击屏幕或按任意键输入密码解锁'),
    );
    act(() => clockBtn!.click());

    const pwdInput = lockEl!.querySelector<HTMLInputElement>('input[aria-label="锁屏解锁密码"]');
    expect(pwdInput).toBeTruthy();

    // Wrong password shows backend error and stays locked
    verifyOwnPasswordMock.mockRejectedValueOnce(new ApiError(400, '当前密码不正确'));
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(pwdInput, 'wrong-pass');
      pwdInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = lockEl!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(verifyOwnPasswordMock).toHaveBeenCalledWith('valid-jwt', 'wrong-pass');
    expect(lockEl!.textContent).toContain('当前密码不正确');
    expect(useWorkspace.getState().locked).toBe(true);

    // Correct password unlocks screen
    verifyOwnPasswordMock.mockResolvedValueOnce({ verified: true });
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(pwdInput, 'super123');
      pwdInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(verifyOwnPasswordMock).toHaveBeenCalledWith('valid-jwt', 'super123');
    expect(useWorkspace.getState().locked).toBe(false);
    expect(container.querySelector('[data-lock-screen]')).toBeNull();
    expect(onLogout).not.toHaveBeenCalled();
    expect(onSessionExpired).not.toHaveBeenCalled();
  });

  it('locks screen on Alt+L keyboard shortcut', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    function Harness() {
      useIdleLockScreen(true);
      return <div>active</div>;
    }

    act(() => {
      root!.render(<Harness />);
    });
    expect(useWorkspace.getState().locked).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', altKey: true, bubbles: true }));
    });
    expect(useWorkspace.getState().locked).toBe(true);
  });
});
