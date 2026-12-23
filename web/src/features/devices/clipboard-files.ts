export interface ClipboardFileEntry {
  name: string;
  size: number;
  isDir?: boolean;
}

export interface ClipboardFileOffer {
  offerId: string;
  files: ClipboardFileEntry[];
  receivedAt: number;
}

const DEFAULT_RECEIPT_TTL_MS = 5_000;
const DEFAULT_OFFER_TTL_MS = 5 * 60_000;

/**
 * Tracks recently written remote clipboard text to suppress A->B->A echo loops.
 */
export class ClipboardReceiptGuard {
  private lastText: string | null = null;
  private expiresAt = 0;

  constructor(private readonly ttlMs = DEFAULT_RECEIPT_TTL_MS) {}

  recordRemoteWrite(text: string, now = Date.now()): void {
    this.lastText = text;
    this.expiresAt = now + this.ttlMs;
  }

  shouldSuppressEcho(text: string, now = Date.now()): boolean {
    if (this.lastText === null || now > this.expiresAt) {
      return false;
    }
    return this.lastText === text;
  }
}

/**
 * Stores clipboard file offers (metadata only) so file transfer is deferred
 * until the user explicitly pastes (`Ctrl+V`) or triggers a pull.
 */
export class ClipboardFileOfferManager {
  private current: ClipboardFileOffer | null = null;

  constructor(private readonly ttlMs = DEFAULT_OFFER_TTL_MS) {}

  setOffer(offerId: string, files: ClipboardFileEntry[], now = Date.now()): void {
    if (!offerId || files.length === 0) {
      this.current = null;
      return;
    }
    this.current = { offerId, files: [...files], receivedAt: now };
  }

  getActiveOffer(now = Date.now()): ClipboardFileOffer | null {
    if (!this.current) return null;
    if (now - this.current.receivedAt > this.ttlMs) {
      this.current = null;
      return null;
    }
    return this.current;
  }

  buildPullRequest(fileName: string, now = Date.now()): {
    type: 'clipboard';
    action: 'file_pull';
    offerId: string;
    name: string;
  } | null {
    const offer = this.getActiveOffer(now);
    if (!offer) return null;
    const found = offer.files.find((f) => f.name === fileName && !f.isDir);
    if (!found) return null;
    return {
      type: 'clipboard',
      action: 'file_pull',
      offerId: offer.offerId,
      name: found.name,
    };
  }

  clear(): void {
    this.current = null;
  }
}
