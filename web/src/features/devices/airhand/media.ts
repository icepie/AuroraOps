// Airhand v10 binary media packet & Ack wire helpers.
// Byte-for-byte compatible with `client-rs/src/airhand/proto.rs` and `sqlpxc/airhand`.

export const AIRHAND_HEADER_LEN = 24;
export const AIRHAND_KIND_VIDEO = 1;
export const AIRHAND_KIND_CURSOR = 2;
export const AIRHAND_KIND_AUDIO = 3;

export const AIRHAND_ACK_MAGIC = 0xa1;
export const AIRHAND_ACK_LEN = 14;

export type AirhandCodec = 'h264' | 'h265' | 'av1';

const CODEC_TABLE: AirhandCodec[] = ['h264', 'h265', 'av1'];

export interface AirhandVideoHeader {
  seq: number;
  stream: number;
  keyframe: boolean;
  codec: AirhandCodec;
  width: number;
  height: number;
  captureUs: number;
}

export interface AirhandCursorHeader {
  visible: boolean;
  inFrame: boolean;
  slot: number;
  cached: boolean;
  shape: { width: number; height: number; hotX: number; hotY: number } | null;
}

export function airhandHeaderLen(dv: DataView): number {
  if (dv.byteLength < AIRHAND_HEADER_LEN) return 0;
  const n = dv.getUint8(3);
  return n >= AIRHAND_HEADER_LEN && n <= dv.byteLength ? n : 0;
}

export function airhandPacketKind(dv: DataView): number {
  return airhandHeaderLen(dv) === 0 ? 0 : dv.getUint8(0);
}

export function airhandPayload(pkt: Uint8Array, dv: DataView): Uint8Array {
  const off = airhandHeaderLen(dv);
  return off === 0 ? new Uint8Array(0) : pkt.subarray(off);
}

export function parseAirhandVideoHeader(dv: DataView): AirhandVideoHeader | null {
  if (airhandPacketKind(dv) !== AIRHAND_KIND_VIDEO) return null;
  const codec = CODEC_TABLE[dv.getUint8(2)];
  if (!codec) return null;
  return {
    seq: dv.getUint32(4, true),
    stream: dv.getUint8(12),
    keyframe: (dv.getUint8(1) & 1) !== 0,
    codec,
    width: dv.getUint16(8, true),
    height: dv.getUint16(10, true),
    captureUs: Number(dv.getBigUint64(16, true)),
  };
}

export function parseAirhandCursorHeader(dv: DataView): AirhandCursorHeader | null {
  if (airhandPacketKind(dv) !== AIRHAND_KIND_CURSOR) return null;
  const flags = dv.getUint8(1);
  return {
    visible: (flags & 1) !== 0,
    inFrame: (flags & 8) !== 0,
    slot: dv.getUint8(2),
    cached: (flags & 4) !== 0,
    shape:
      (flags & 2) !== 0
        ? {
            width: dv.getUint16(8, true),
            height: dv.getUint16(10, true),
            hotX: dv.getUint16(12, true),
            hotY: dv.getUint16(14, true),
          }
        : null,
  };
}

export function encodeAirhandAck(stream: number, seq: number, captureUs: number): Uint8Array {
  const buf = new Uint8Array(AIRHAND_ACK_LEN);
  const dv = new DataView(buf.buffer);
  dv.setUint8(0, AIRHAND_ACK_MAGIC);
  dv.setUint8(1, stream & 0xff);
  dv.setUint32(2, seq >>> 0, true);
  dv.setBigUint64(6, BigInt(Math.max(0, Math.trunc(captureUs))), true);
  return buf;
}

export function supportsWebCodecs(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { VideoDecoder?: unknown }).VideoDecoder === 'function' &&
    typeof (window as unknown as { EncodedVideoChunk?: unknown }).EncodedVideoChunk === 'function'
  );
}

/**
 * Extract the H.264 codec string (e.g. `avc1.42e01f`) from an Annex-B bitstream's SPS NAL unit.
 * Falls back to Baseline/Constrained Baseline Level 4.1 (`avc1.42e029`) when SPS is not found.
 */
export function extractH264CodecString(annexB: Uint8Array): string {
  for (let i = 0; i + 7 < annexB.length; i++) {
    let nalStart = -1;
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      nalStart = i + 3;
    } else if (
      annexB[i] === 0 &&
      annexB[i + 1] === 0 &&
      annexB[i + 2] === 0 &&
      annexB[i + 3] === 1
    ) {
      nalStart = i + 4;
    }
    if (nalStart > 0 && nalStart + 3 < annexB.length) {
      const nalType = annexB[nalStart] & 0x1f;
      if (nalType === 7) {
        const p = annexB[nalStart + 1].toString(16).padStart(2, '0');
        const c = annexB[nalStart + 2].toString(16).padStart(2, '0');
        const l = annexB[nalStart + 3].toString(16).padStart(2, '0');
        return `avc1.${p}${c}${l}`;
      }
    }
  }
  return 'avc1.42e029';
}
