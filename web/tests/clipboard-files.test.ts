import { describe, expect, it } from 'vitest';
import { ClipboardFileOfferManager, ClipboardReceiptGuard } from '../src/features/devices/clipboard-files';

describe('clipboard-files', () => {
  it('suppresses echo loops within TTL and expires afterwards', () => {
    const guard = new ClipboardReceiptGuard(5000);
    guard.recordRemoteWrite('copied-from-remote', 1000);
    expect(guard.shouldSuppressEcho('copied-from-remote', 3000)).toBe(true);
    expect(guard.shouldSuppressEcho('local-change', 3000)).toBe(false);
    expect(guard.shouldSuppressEcho('copied-from-remote', 7000)).toBe(false);
  });

  it('defers file transfer until explicit pull request for offered files', () => {
    const mgr = new ClipboardFileOfferManager(60_000);
    mgr.setOffer(
      'offer-1',
      [
        { name: 'logs.zip', size: 4096 },
        { name: 'folder', size: 0, isDir: true },
      ],
      1000,
    );

    expect(mgr.buildPullRequest('logs.zip', 2000)).toEqual({
      type: 'clipboard',
      action: 'file_pull',
      offerId: 'offer-1',
      name: 'logs.zip',
    });
    // Directories and unoffered files cannot be pulled.
    expect(mgr.buildPullRequest('folder', 2000)).toBeNull();
    expect(mgr.buildPullRequest('../etc/passwd', 2000)).toBeNull();
    // Expired offer returns null.
    expect(mgr.buildPullRequest('logs.zip', 70_000)).toBeNull();
  });
});
