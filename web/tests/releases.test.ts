import { afterEach, describe, expect, it, vi } from 'vitest';
import { artifactError, createDraft, displayBytes, draftFormData, maxReleaseSize, readReleases, setReleasePublication, updateDraft } from '../src/features/releases/data';

const id = '01a1b2c3d4e5f601a1b2c3d4e5f6a789';
const downloadUrl = `/admin/site/releases/${id}/download`;
const fixture = {
  id, version: '1.2.0', platform: 'linux', arch: 'arm64', notes: 'Linux ARM64 build',
  filename: 'client-linux-arm64.tar.gz', size: 2048, sha256: '0'.repeat(64),
  published: true, publishedAt: '2026-01-02T12:34:56Z', downloadUrl,
};
const metadata = { version: '1.2.0', platform: 'linux', arch: 'arm64', notes: ' notes ' } as const;
const artifact = new File(['data'], 'client.tar.gz');
afterEach(() => vi.unstubAllGlobals());

describe('public/download release contract', () => {
  it('includes only published releases with exact same-origin download routes', () => {
    const list = [
      { ...fixture, published: false, publishedAt: null, downloadUrl: '' },
      { ...fixture, downloadUrl: 'https://example.org/fake.tar.gz' },
      { ...fixture, downloadUrl: `${downloadUrl}?external=anything` },
      fixture,
    ];
    expect(readReleases({ list }, true)).toEqual([fixture]);
    expect(readReleases({ list }, false).map((row) => row.downloadUrl)).toEqual(['', '', '', downloadUrl]);
    expect(readReleases({ list: [] }, true)).toEqual([]);
  });

  it('rejects malformed payloads rather than fabricating an empty response', () => {
    expect(() => readReleases(undefined, true)).toThrow();
    expect(() => readReleases({ list: [{ ...fixture, sha256: 'bad' }] }, true)).toThrow();
    expect(() => readReleases({ list: [{ ...fixture, platform: '__proto__' }] }, true)).toThrow();
    expect(displayBytes(2048)).toBe('2.0 KiB');
  });
});

describe('admin release contract', () => {
  it('creates a draft with a file and trimmed fields', () => {
    const form = draftFormData({ ...metadata, artifact });
    expect(form.get('notes')).toBe('notes');
    expect(form.get('artifact')).toBe(artifact);
    expect(form.has('published')).toBe(false);
    expect(artifactError(artifact)).toBe('');
    expect(artifactError({ name: '../../file.zip', size: 1 })).not.toBe('');
    expect(artifactError({ name: 'file.zip', size: maxReleaseSize + 1 })).not.toBe('');
    expect(() => draftFormData({ ...metadata, version: ' ', artifact })).toThrow();
  });

  it('keeps admin credentials on same origin over HTTPS (or loopback)', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 0, data: fixture }));
    vi.stubGlobal('fetch', send);
    vi.stubGlobal('window', { location: { href: 'http://test.example/hidden/#/settings/releases' } });
    await expect(createDraft('bearer', { ...metadata, artifact })).rejects.toThrow(/HTTPS/);
    await expect(updateDraft('bearer', id, metadata)).rejects.toThrow(/HTTPS/);
    expect(send).not.toHaveBeenCalled();
    vi.stubGlobal('window', { location: { href: 'https://test.example/hidden/#/settings/releases' } });
    await createDraft('bearer', { ...metadata, artifact });
    await updateDraft('bearer', id, metadata);
    await setReleasePublication('bearer', id, 'publish');
    expect(send.mock.calls.map(([url]) => String(url))).toEqual([
      'https://test.example/admin/settings/releases',
      `https://test.example/admin/settings/releases/${id}/edit`,
      `https://test.example/admin/settings/releases/${id}/publish`,
    ]);
    expect(send.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin', redirect: 'error', headers: { Authorization: 'Bearer bearer' } });
    expect(send.mock.calls[1][1]?.body).toBe(JSON.stringify({ ...metadata, notes: 'notes' }));
    await expect(setReleasePublication('bearer', '../wrong', 'unpublish')).rejects.toThrow();
  });
});
