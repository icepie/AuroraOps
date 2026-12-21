/* Binary WebSocket frame decoder and <canvas> painter shared by DesktopWorkspace and ScreenMonitorView. */

export interface DesktopSource {
  id: string;
  name?: string;
  width?: number;
  height?: number;
  primary?: boolean;
}

export interface DesktopFrameMeta {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  boundsX?: number;
  boundsY?: number;
  format: string;
  viewOnly?: boolean;
  inputBackend?: string;
  source?: string;
  sources?: DesktopSource[];
  ts?: number;
}

const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

export function parseDesktopBinaryFrame(
  buf: ArrayBuffer,
): { meta: DesktopFrameMeta | null; jpegBlob: Blob; byteLength: number } | null {
  if (buf.byteLength < 5) return null;
  const view = new DataView(buf);
  const metaLen = view.getUint32(0, false);
  if (4 + metaLen > buf.byteLength) return null;
  let meta: DesktopFrameMeta | null = null;
  if (metaLen > 0 && textDecoder) {
    try {
      const metaBytes = new Uint8Array(buf, 4, metaLen);
      meta = JSON.parse(textDecoder.decode(metaBytes)) as DesktopFrameMeta;
    } catch {
      meta = null;
    }
  }
  const jpegBytes = new Uint8Array(buf, 4 + metaLen);
  if (jpegBytes.byteLength === 0) return null;
  return {
    meta,
    jpegBlob: new Blob([jpegBytes], { type: 'image/jpeg' }),
    byteLength: jpegBytes.byteLength,
  };
}

export async function paintBlobToCanvas(canvas: HTMLCanvasElement, blob: Blob): Promise<boolean> {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      ctx.drawImage(bmp, 0, 0);
      return true;
    } finally {
      bmp.close();
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    }
    ctx.drawImage(img, 0, 0);
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
