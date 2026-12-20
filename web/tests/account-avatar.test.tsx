import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountAvatar, uploadedAvatarSource, wmsAvatarSeed } from '../src/components/AccountAvatar';

describe('account avatar', () => {
  it('uses deterministic WMS account seeds and renders a local image', () => {
    expect(wmsAvatarSeed(1)).toBe(46433380);
    expect(wmsAvatarSeed(42)).toBe(23657835);
    const first = renderToStaticMarkup(<AccountAvatar memberID={42} />);
    expect(first).toContain('data-generated-avatar="wms-v1"');
    expect(first).not.toContain('<img');
    expect(renderToStaticMarkup(<AccountAvatar memberID={42} avatar=" " />)).toBe(first);
    expect(renderToStaticMarkup(<AccountAvatar memberID={43} />)).not.toBe(first);
  });

  it('gives a stored avatar precedence and rejects unsupported URLs', () => {
    const uploaded = renderToStaticMarkup(<AccountAvatar memberID={42} avatar="/attachment/avatar.png" />);
    expect(uploaded).toContain('src="/attachment/avatar.png"');
    expect(uploaded).not.toContain('data-generated-avatar');
    expect(uploadedAvatarSource('https://files.example.org/avatar.png')).toBe('https://files.example.org/avatar.png');
    for (const url of ['//host/image', '/\\host/image', 'javascript:void(0)', 'data:image/svg+xml,test', 'http://host/image']) {
      expect(uploadedAvatarSource(url)).toBeUndefined();
    }
  });
});
