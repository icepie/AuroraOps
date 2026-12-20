// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccountAvatar,
  accountAvatarSeed,
  generatedAvatarDataUri,
  uploadedAvatarSource,
} from '../src/components/AccountAvatar';
import { avatarDataUri, createAvatar, decodeDNA, dnaFromSeed, encodeDNA } from '../src/components/monster-avatar/index';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('account avatar', () => {
  it('generates deterministic offline monster-avatar data URIs per account', () => {
    expect(accountAvatarSeed(1)).toBe('auroraops:member:1');
    expect(accountAvatarSeed(42)).toBe('auroraops:member:42');
    expect(accountAvatarSeed(42.9)).toBe('auroraops:member:42');
    expect(accountAvatarSeed(Number.NaN)).toBe('auroraops:member:0');

    const uri42 = generatedAvatarDataUri(42);
    expect(uri42).toBe(avatarDataUri('auroraops:member:42'));
    expect(uri42.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);

    const decodedSvg = decodeURIComponent(uri42.slice('data:image/svg+xml;charset=utf-8,'.length));
    expect(decodedSvg).toBe(createAvatar('auroraops:member:42'));
    expect(decodedSvg).toContain('class="monster-avatar"');
    expect(decodedSvg).toContain('viewBox="0 0 256 256"');
    // Offline guarantee: only the standard SVG XML namespace URL is allowed.
    const urls = decodedSvg.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
    expect(urls).toEqual(['http://www.w3.org/2000/svg']);

    const first = renderToStaticMarkup(<AccountAvatar memberID={42} />);
    expect(first).toContain('data-generated-avatar="monster-avatar"');
    expect(first).toContain('src="data:image/svg+xml;charset=utf-8,');
    expect(renderToStaticMarkup(<AccountAvatar memberID={42} avatar=" " />)).toBe(first);
    expect(renderToStaticMarkup(<AccountAvatar memberID={43} />)).not.toBe(first);
  });

  it('gives a stored avatar precedence and rejects unsupported URLs', () => {
    const uploaded = renderToStaticMarkup(<AccountAvatar memberID={42} avatar="/attachment/avatar.png" />);
    expect(uploaded).toContain('src="/attachment/avatar.png"');
    expect(uploaded).not.toContain('data-generated-avatar');

    expect(uploadedAvatarSource('https://files.example.org/avatar.png')).toBe('https://files.example.org/avatar.png');
    for (const url of [
      '//host/image',
      '/\\host/image',
      'javascript:void(0)',
      'data:image/svg+xml,test',
      'http://host/image',
      'https://user:pass@files.example.org/avatar.png',
    ]) {
      expect(uploadedAvatarSource(url)).toBeUndefined();
    }
  });

  it('falls back to the deterministic monster avatar when an uploaded image fails to load', async () => {
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<AccountAvatar memberID={42} avatar="/attachment/missing-avatar.png" />);
      });

      const uploadedImg = container.querySelector('img');
      expect(uploadedImg?.getAttribute('src')).toBe('/attachment/missing-avatar.png');
      expect(uploadedImg?.getAttribute('data-generated-avatar')).toBeNull();

      await act(async () => {
        uploadedImg?.dispatchEvent(new Event('error'));
      });

      const fallbackImg = container.querySelector('img');
      expect(fallbackImg?.getAttribute('data-generated-avatar')).toBe('monster-avatar');
      expect(fallbackImg?.getAttribute('src')).toBe(generatedAvatarDataUri(42));

      // Updating to a new valid upload URL resets the error state and restores upload precedence.
      await act(async () => {
        root.render(<AccountAvatar memberID={42} avatar="/attachment/new-avatar.png" />);
      });

      const updatedImg = container.querySelector('img');
      expect(updatedImg?.getAttribute('src')).toBe('/attachment/new-avatar.png');
      expect(updatedImg?.getAttribute('data-generated-avatar')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  });

  it('preserves vendored monster-avatar DNA round-trip and SVG safety invariants', () => {
    const dna = dnaFromSeed('auroraops:member:7');
    expect(decodeDNA(encodeDNA(dna))).toEqual(dna);
    const payload = '"><script>alert(1)</script><svg onload="alert(1)';
    const svg = createAvatar(payload, { label: payload });
    expect(svg).not.toMatch(/<script\b|\sonload="/);
  });
});
