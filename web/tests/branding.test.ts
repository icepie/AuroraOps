import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  brandDefaults, brandingFormData, clientFileError, maxAssetBytes, parseBranding, saveBranding,
} from '../src/features/settings/branding';

afterEach(() => vi.unstubAllGlobals());

describe('branding presentation', () => {
  it('only accepts the same-origin branding asset paths', () => {
    const site = parseBranding({
      name: '  北辰运维  ',
      logoUrl: '/admin/site/branding/logo?v=rev_101',
      iconUrl: '/admin/site/branding/icon?v=rev-101',
      version: '101',
    });
    expect(site).toEqual({
      name: '北辰运维', logoUrl: '/admin/site/branding/logo?v=rev_101',
      iconUrl: '/admin/site/branding/icon?v=rev-101', version: '101',
    });
    for (const bad of ['//cdn.invalid/logo.png', 'https://cdn.invalid/logo.png', 'data:image/svg+xml,', '/admin/site/branding/icon?v=1', '/admin/site/branding/logo?v=1&a=2', '/admin/site/branding/logo?v=1#test']) {
      expect(parseBranding({ logoUrl: bad }).logoUrl).toBe(brandDefaults.logoUrl);
    }
    expect(parseBranding({ name: ' ' })).toEqual(brandDefaults);
    expect(() => parseBranding(null)).toThrow();
  });

  it('checks both file size and asset-specific dimensions', () => {
    const png = { type: 'image/png', size: maxAssetBytes };
    expect(clientFileError(png, 'logo', { width: 1024, height: 1024 })).toBe('');
    expect(clientFileError(png, 'icon', { width: 512, height: 512 })).toBe('');
    expect(clientFileError(png, 'icon', { width: 513, height: 512 })).not.toBe('');
    expect(clientFileError({ ...png, size: maxAssetBytes + 1 }, 'logo')).not.toBe('');
    expect(clientFileError({ ...png, size: 0 }, 'logo')).not.toBe('');
    expect(clientFileError({ ...png, type: 'image/svg+xml' }, 'logo')).not.toBe('');
  });

  it('encodes uploads and restores separately and respects Unicode name length', () => {
    const logo = new File(['png'], 'brand.png', { type: 'image/png' });
    const payload = brandingFormData({ name: '  北辰运维  ', logo, resetIcon: true });
    expect(payload.get('name')).toBe('北辰运维');
    expect(payload.get('logo')).toBe(logo);
    expect(payload.get('resetIcon')).toBe('true');
    expect(payload.has('icon')).toBe(false);
    expect(payload.has('resetLogo')).toBe(false);
    expect(() => brandingFormData({ name: '😀'.repeat(80) })).not.toThrow();
    expect(() => brandingFormData({ name: '😀'.repeat(81) })).toThrow();
    expect(() => brandingFormData({ name: '品牌', logo, resetLogo: true })).toThrow();
  });
});

describe('branding writes', () => {
  it('sends multipart updates only to the same-origin authenticated endpoint', async () => {
    vi.stubGlobal('window', { location: { href: 'https://install.invalid/settings/branding' } });
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 0, data: { ...brandDefaults, name: '新名字' } }));
    vi.stubGlobal('fetch', send);
    await expect(saveBranding('test-session', { name: '新名字', resetIcon: true })).resolves.toMatchObject({ name: '新名字' });
    expect(send).toHaveBeenCalledOnce();
    const [url, request] = send.mock.calls[0];
    expect(String(url)).toBe('https://install.invalid/admin/settings/branding');
    expect(request).toMatchObject({
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { Accept: 'application/json', Authorization: 'Bearer test-session' },
    });
    expect((request?.body as FormData).get('resetIcon')).toBe('true');
  });

  it('allows remote HTTP and surfaces a forbidden write', async () => {
    vi.stubGlobal('window', { location: { href: 'http://install.invalid/settings/branding' } });
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }));
    vi.stubGlobal('fetch', send);
    await expect(saveBranding('test-session', { name: '更名' })).rejects.toMatchObject({ code: 403 });
    expect(send).toHaveBeenCalledTimes(1);
    vi.stubGlobal('window', { location: { href: 'http://127.0.0.1:8000/settings/branding' } });
    await expect(saveBranding('test-session', { name: '更名' })).rejects.toMatchObject({ code: 403 });
  });
});
