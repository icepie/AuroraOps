// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../src/components/ui';
import { LoginPage } from '../src/features/login/LoginPage';
import { appearanceKey, type LoginAppearance } from '../src/features/settings/login-appearance';
import { brandDefaults, brandingKey } from '../src/features/settings/branding';

const loginMock = vi.fn();
let sessionValue: { id: number; token: string } | null = null;

vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: sessionValue,
    login: loginMock,
    logout: vi.fn(),
    invalidate: vi.fn(),
  }),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mountLogin({
  appearance = { layout: 'dual', copyright: '© AuroraOps' },
  initialState,
}: {
  appearance?: LoginAppearance;
  initialState?: { returnTo?: string; reason?: string };
} = {}) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  query.setQueryData(brandingKey, brandDefaults);
  query.setQueryData(appearanceKey, appearance);

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <QueryClientProvider client={query}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[{ pathname: '/login', state: initialState }]}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/devices" element={<div data-testid="devices-dest">Devices</div>} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );
  });

  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setPageUrl(url: string) {
  const happy = (window as unknown as { happyDOM?: { setURL: (next: string) => void } }).happyDOM;
  if (happy) happy.setURL(url);
}

beforeEach(() => {
  sessionValue = null;
  loginMock.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  setPageUrl('https://fixture.test/admin#/login');
});

afterEach(() => {
  document.body.innerHTML = '';
});

it('renders commercial login copy, official brand mark, remember toggle, and password visibility toggle', () => {
  const view = mountLogin();
  try {
    expect(view.container.querySelector('#login-heading')?.textContent).toBe('登录控制台');
    expect(view.container.querySelector('img.brand-mark')?.getAttribute('src')).toBe(
      '/assets/auroraops-mark.svg',
    );
    expect(view.container.textContent).toContain('记住登录状态');
    expect(view.container.textContent).toContain('刷新或重新打开控制台将自动保持登录');

    const passwordInput = view.container.querySelector<HTMLInputElement>('#password')!;
    const toggle = view.container.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    expect(passwordInput.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      toggle.click();
    });
    expect(passwordInput.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  } finally {
    view.unmount();
  }
});

it('submits trimmed synthetic credentials with remember option and surfaces API errors cleanly', async () => {
  loginMock.mockRejectedValueOnce(new Error('账号或密码不正确。'));
  const view = mountLogin({ appearance: { layout: 'single', copyright: '© Synthetic Corp' } });

  try {
    expect(view.container.querySelector('[data-login-layout="single"]')).not.toBeNull();
    expect(view.container.querySelector('.ao-login-copyright')?.textContent).toBe('© Synthetic Corp');

    const username = view.container.querySelector<HTMLInputElement>('#username')!;
    const password = view.container.querySelector<HTMLInputElement>('#password')!;
    const form = view.container.querySelector<HTMLFormElement>('form')!;

    await act(async () => {
      setInputValue(username, '  synthetic-ops  ');
      setInputValue(password, 'synthetic-pass-only');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(loginMock).toHaveBeenCalledWith(
      {
        username: 'synthetic-ops',
        password: 'synthetic-pass-only',
      },
      { remember: true },
    );
    expect(view.container.querySelector('#signin-error')?.textContent).toContain('账号或密码不正确。');

    // Subsequent successful login clears the password field and remembers username
    loginMock.mockResolvedValueOnce(undefined);
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(password.value).toBe('');
    expect(window.localStorage.getItem('auroraops.login.username')).toBe('synthetic-ops');
  } finally {
    view.unmount();
  }
});

it('disables form submission on insecure non-localhost HTTP origins and surfaces password-changed notice', () => {
  setPageUrl('http://192.0.2.10/admin#/login');
  const view = mountLogin({ initialState: { reason: 'password-changed' } });

  try {
    expect(view.container.textContent).toContain('密码已修改，请使用新密码重新登录。');
    expect(view.container.textContent).toContain('请使用 HTTPS 或本机地址登录。');
    expect(view.container.querySelector<HTMLInputElement>('#username')?.disabled).toBe(true);
    expect(view.container.querySelector<HTMLInputElement>('#password')?.disabled).toBe(true);
    expect(view.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  } finally {
    view.unmount();
  }
});
