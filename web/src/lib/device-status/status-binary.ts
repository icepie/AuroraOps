import type { DeviceStatuses, DeviceStatus } from './status-stream';

export const binaryDeviceStatusProtocol = 'aurora-device-status.v1';
export const maxDeviceStatusRows = 100;
const header = 6;
const width = 17;
const magic = 0x41445331; // ASCII ADS1
const maxDate = 8_640_000_000_000_000;
const lowBase = 2 ** 32;

export function isBoundedBinaryStatusFrame(raw: unknown): raw is ArrayBuffer {
  return (
    raw instanceof ArrayBuffer &&
    raw.byteLength >= header &&
    raw.byteLength <= header + maxDeviceStatusRows * width
  );
}

// No BigInt prerequisite: use two words and reject values beyond the precisely
// supported JavaScript number/date range before exposing a snapshot.
export function decodeBinaryDeviceStatusFrame(
  raw: unknown,
  subscribed: ReadonlySet<number>,
): DeviceStatuses | null {
  if (!isBoundedBinaryStatusFrame(raw)) return null;
  const bytes = new DataView(raw);
  if (bytes.getUint32(0) !== magic) return null;
  const count = bytes.getUint16(4);
  if (count > maxDeviceStatusRows || bytes.byteLength !== header + count * width) return null;

  const rows = new Map<number, DeviceStatus>();
  for (let offset = header; offset < bytes.byteLength; offset += width) {
    const id = bytes.getUint32(offset) * lowBase + bytes.getUint32(offset + 4);
    const flags = bytes.getUint8(offset + 8);
    const millis = bytes.getInt32(offset + 9) * lowBase + bytes.getUint32(offset + 13);
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      !subscribed.has(id) ||
      rows.has(id) ||
      (flags & ~3) !== 0 ||
      !Number.isSafeInteger(millis) ||
      Math.abs(millis) > maxDate ||
      ((flags & 2) === 0 && millis !== 0)
    ) {
      return null;
    }
    rows.set(id, {
      id,
      online: (flags & 1) !== 0,
      lastSeen: flags & 2 ? new Date(millis).toISOString() : null,
    });
  }
  return rows;
}
