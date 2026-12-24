// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrandingDocument } from '../src/features/settings/branding';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface IcoFrame {
  size: number;
  png: Buffer;
}

function icoFrames(buf: Buffer): IcoFrame[] {
  expect(buf.readUInt16LE(0)).toBe(0);
  expect(buf.readUInt16LE(2)).toBe(1);
  const count = buf.readUInt16LE(4);
  const frames: IcoFrame[] = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + 16 * i;
    const width = buf[entry] || 256;
    const height = buf[entry + 1] || 256;
    expect(width).toBe(height);
    const size = buf.readUInt32LE(entry + 8);
    const offset = buf.readUInt32LE(entry + 12);
    frames.push({ size: width, png: buf.subarray(offset, offset + size) });
  }
  return frames;
}

/** Minimal RGBA (8-bit, colour type 6, non-interlaced) PNG decoder for the
 * icon frames, so the test can prove the transparent ribbon cut survives. */
function decodePngRgba(png: Buffer): { width: number; height: number; rgba: Buffer } {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.subarray(pos + 4, pos + 8).toString('ascii');
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  expect(bitDepth).toBe(8);
  expect(colorType).toBe(6);
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upLeft = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let value = row[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[y * stride + x] = value & 0xff;
    }
  }
  return { width, height, rgba: out };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('favicon.ico', () => {
  it('ships 16-256px frames rasterized from the brand mark with the ribbon cut intact', () => {
    const buf = readFileSync(resolve(process.cwd(), 'public/favicon.ico'));
    const frames = icoFrames(buf);
    expect(frames.map((f) => f.size)).toEqual([16, 32, 48, 64, 128, 256]);
    for (const frame of frames) {
      const { width, height, rgba } = decodePngRgba(frame.png);
      expect(width).toBe(frame.size);
      expect(height).toBe(frame.size);
      let opaque = 0;
      let transparent = 0;
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] > 200) opaque++;
        else if (rgba[i] < 32) transparent++;
      }
      expect(opaque).toBeGreaterThan(0);
      // The gap between the two aurora ribbons must stay transparent.
      expect(transparent).toBeGreaterThan(0);
    }
  });

  it('serves a versioned default icon in index.html so cached old favicons are refreshed', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain('<link rel="icon" href="/favicon.ico?v=2" />');
    expect(html).toContain('type="image/svg+xml" href="/assets/auroraops-mark.svg?v=2"');
  });
});

describe('BrandingDocument icon links', () => {
  function seedIcons() {
    document.head.innerHTML =
      '<link rel="icon" href="/favicon.ico?v=2" />' +
      '<link rel="icon" type="image/svg+xml" href="/assets/auroraops-mark.svg?v=2" />';
    document.title = 'AuroraOps · 运维控制台';
  }

  async function renderBranding(data: Record<string, unknown>) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ code: 0, message: 'ok', data })),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <BrandingDocument />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return { root, host };
  }

  it('keeps the versioned default links (and SVG type) when no custom brand icon is set', async () => {
    seedIcons();
    const { root, host } = await renderBranding({
      name: 'AuroraOps',
      logoUrl: '/assets/auroraops-mark.svg',
      iconUrl: '/favicon.ico',
      version: 'default',
    });
    try {
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
      expect(links.map((l) => l.getAttribute('href'))).toEqual([
        '/favicon.ico?v=2',
        '/assets/auroraops-mark.svg?v=2',
      ]);
      expect(links[1].getAttribute('type')).toBe('image/svg+xml');
      expect(document.title).toBe('AuroraOps · 运维控制台');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('applies a custom uploaded brand icon to every icon link', async () => {
    seedIcons();
    const { root, host } = await renderBranding({
      name: '北辰运维',
      logoUrl: '/assets/auroraops-mark.svg',
      iconUrl: '/admin/site/branding/icon?v=abc123',
      version: 'abc123',
    });
    try {
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
      expect(links.map((l) => l.getAttribute('href'))).toEqual([
        '/admin/site/branding/icon?v=abc123',
        '/admin/site/branding/icon?v=abc123',
      ]);
      expect(links.every((l) => l.getAttribute('type') === null)).toBe(true);
      expect(document.title).toBe('北辰运维 · 运维控制台');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
