import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { LoginFrame } from '../src/features/login/LoginFrame';
import { defaultLoginAppearance, parseLoginAppearance, saveLoginAppearance, validCopyright } from '../src/features/settings/login-appearance';
import { LoginAppearanceSettingsPage } from '../src/features/settings/login-appearance-settings-page';
import { brandDefaults } from '../src/features/settings/branding';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 7, token: 'test-token' }, invalidate: vi.fn() }),
}));
afterEach(() => vi.unstubAllGlobals());

it('defaults to dual neutral layout with conventional copyright and falls back on unsafe input', () => {
  expect(parseLoginAppearance(null)).toEqual(defaultLoginAppearance);
  expect(parseLoginAppearance({ layout: 'unknown', background: 'custom', backgroundColor: 'url(https://bad.test/)' }))
    .toEqual(defaultLoginAppearance);
  expect(parseLoginAppearance({ layout: 'single', background: 'warm', backgroundColor: '#aabbcc', copyright: '' }))
    .toEqual({ layout: 'single', background: 'warm', backgroundColor: '', copyright: '' });
  expect(parseLoginAppearance({ layout: 'single', background: 'custom', backgroundColor: '#AABCFF', copyright: '' }).backgroundColor)
    .toBe('#aabcff');
  expect(validCopyright('💙'.repeat(120))).toBe(true);
  expect(validCopyright('💙'.repeat(121))).toBe(false);
  expect(validCopyright('bad\ntext')).toBe(false);
});

it('renders exactly the selected layout and escapes copyright as plain text', () => {
  const markup = renderToStaticMarkup(<LoginFrame appearance={defaultLoginAppearance} brand={brandDefaults}><p>Login form</p></LoginFrame>);
  expect(markup).toContain('data-login-layout="dual"');
  expect(markup).toContain('ao-login-brand-panel');
  expect(markup).toContain('© AuroraOps');
  const frame = (copyright: string) => renderToStaticMarkup(<LoginFrame appearance={{
    layout: 'single', background: 'custom', backgroundColor: '#112233', copyright,
  }} brand={brandDefaults}><p>Login form</p></LoginFrame>);
  const single = frame('<img src=x onerror=alert(1)>');
  expect(single).toContain('data-login-layout="single"');
  expect(single).toContain('--ao-login-custom:#112233');
  expect(single).not.toContain('ao-login-brand-panel');
  expect(single).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(frame('')).not.toContain('ao-login-copyright');
});

it('gates settings on verified super role even if an ordinary account has a direct POST grant', () => {
  const query = new QueryClient();
  query.setQueryData(['login-appearance'], defaultLoginAppearance);
  const render = (permissions: string[], isSuper: boolean) => renderToStaticMarkup(<QueryClientProvider client={query}>
    <AccessProvider access={buildAccess({ permissions, isSuper }, { list: [] })}><LoginAppearanceSettingsPage /></AccessProvider>
  </QueryClientProvider>);
  expect(render(['POST:/settings/appearance'], false)).toContain('没有访问权限');
  const admin = render(['*'], true);
  expect(admin).toContain('实时预览');
  expect(admin).toContain('恢复默认值');
  expect(admin).toContain('保存登录外观');
});

it('saves only safe same-origin JSON with the administrator token', async () => {
  vi.stubGlobal('window', { location: { href: 'https://fixture.test/admin#/settings/login-appearance' } });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: defaultLoginAppearance }));
  vi.stubGlobal('fetch', request);
  const updated = await saveLoginAppearance('test', { ...defaultLoginAppearance, background: 'custom', backgroundColor: '#AABBCC' });
  expect(updated).toEqual(defaultLoginAppearance);
  expect(String(request.mock.calls[0][0])).toBe('https://fixture.test/admin/settings/appearance');
  expect(request.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer test' }, method: 'POST' });
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ background: 'custom', backgroundColor: '#aabbcc' });
});
