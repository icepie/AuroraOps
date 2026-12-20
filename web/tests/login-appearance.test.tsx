import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../src/components/ui';
import { LoginFrame } from '../src/features/login/LoginFrame';
import {
  defaultLoginAppearance,
  parseLoginAppearance,
  saveLoginAppearance,
  validCopyright,
} from '../src/features/settings/login-appearance';
import { LoginAppearanceSettingsPage } from '../src/features/settings/login-appearance-settings-page';
import { brandDefaults } from '../src/features/settings/branding';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 7, token: 'test-token' }, invalidate: vi.fn() }),
}));
afterEach(() => vi.unstubAllGlobals());

it('defaults to dual layout with conventional copyright and ignores legacy background fields', () => {
  expect(parseLoginAppearance(null)).toEqual(defaultLoginAppearance);
  expect(parseLoginAppearance({ layout: 'unknown', background: 'custom', backgroundColor: 'url(https://bad.test/)' }))
    .toEqual(defaultLoginAppearance);
  expect(parseLoginAppearance({ layout: 'single', background: 'warm', backgroundColor: '#aabbcc', copyright: '' }))
    .toEqual({ layout: 'single', copyright: '' });
  expect(validCopyright('💙'.repeat(120))).toBe(true);
  expect(validCopyright('💙'.repeat(121))).toBe(false);
  expect(validCopyright('bad\ntext')).toBe(false);
});

it('renders exactly the selected layout without background color overrides and escapes copyright as plain text', () => {
  const markup = renderToStaticMarkup(
    <TooltipProvider>
      <LoginFrame appearance={defaultLoginAppearance} brand={brandDefaults}>
        <p>Login form</p>
      </LoginFrame>
    </TooltipProvider>,
  );
  expect(markup).toContain('data-login-layout="dual"');
  expect(markup).toContain('ao-login-brand-panel');
  expect(markup).toContain('© AuroraOps');
  expect(markup).not.toContain('data-login-background');

  const frame = (copyright: string) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <LoginFrame appearance={{ layout: 'single', copyright }} brand={brandDefaults}>
          <p>Login form</p>
        </LoginFrame>
      </TooltipProvider>,
    );
  const single = frame('<img src=x onerror=alert(1)>');
  expect(single).toContain('data-login-layout="single"');
  expect(single).not.toContain('ao-login-brand-panel');
  expect(single).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(frame('')).not.toContain('ao-login-copyright');
});

it('preserves the official AuroraOps logo without duplicating it in single layout and supports compact preview mode', () => {
  const dual = renderToStaticMarkup(
    <TooltipProvider>
      <LoginFrame appearance={{ layout: 'dual', copyright: '© AuroraOps' }} brand={brandDefaults}>
        <p>Login form</p>
      </LoginFrame>
    </TooltipProvider>,
  );
  expect(dual).toContain('src="/assets/auroraops-mark.svg"');
  expect(dual).toContain('ao-login-split');
  expect(dual).toContain('ao-login-card');
  expect(dual).toContain('控制台能力概览');

  const single = renderToStaticMarkup(
    <TooltipProvider>
      <LoginFrame appearance={{ layout: 'single', copyright: '© AuroraOps' }} brand={brandDefaults}>
        <p>Login form</p>
      </LoginFrame>
    </TooltipProvider>,
  );
  const logoMatches = single.match(/class="brand-mark"/g) ?? [];
  expect(logoMatches).toHaveLength(1);
  expect(single).toContain('src="/assets/auroraops-mark.svg"');
  expect(single).toContain('ao-login-card');

  const previewDual = renderToStaticMarkup(
    <TooltipProvider>
      <LoginFrame appearance={{ layout: 'dual', copyright: '© Preview' }} brand={brandDefaults} preview>
        <p>Preview form</p>
      </LoginFrame>
    </TooltipProvider>,
  );
  expect(previewDual).toContain('ao-login-preview');
  expect(previewDual).toContain('ao-login-split--preview');
  expect(previewDual).not.toContain('切换外观');
});

it('gates settings on verified super role and omits background color controls', () => {
  const query = new QueryClient();
  query.setQueryData(['login-appearance'], defaultLoginAppearance);
  const render = (permissions: string[], isSuper: boolean) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <QueryClientProvider client={query}>
          <AccessProvider access={buildAccess({ permissions, isSuper }, { list: [] })}>
            <LoginAppearanceSettingsPage />
          </AccessProvider>
        </QueryClientProvider>
      </TooltipProvider>,
    );
  expect(render(['POST:/settings/appearance'], false)).toContain('没有访问权限');
  const admin = render(['*'], true);
  expect(admin).toContain('实时预览');
  expect(admin).toContain('恢复默认值');
  expect(admin).toContain('保存登录外观');
  expect(admin).not.toContain('背景颜色');
  expect(admin).not.toContain('十六进制颜色');
});

it('saves layout and copyright with neutral background payload using administrator token', async () => {
  vi.stubGlobal('window', { location: { href: 'https://fixture.test/admin#/settings/login-appearance' } });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: defaultLoginAppearance }));
  vi.stubGlobal('fetch', request);
  const updated = await saveLoginAppearance('test', { layout: 'single', copyright: '© MyOps' });
  expect(updated).toEqual(defaultLoginAppearance);
  expect(String(request.mock.calls[0][0])).toBe('https://fixture.test/admin/settings/appearance');
  expect(request.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer test' }, method: 'POST' });
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
    layout: 'single',
    background: 'neutral',
    backgroundColor: '',
    copyright: '© MyOps',
  });
});
