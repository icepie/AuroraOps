import type { CSSProperties } from 'react';
import {
  AirhandCanvas,
  type AirhandCanvasProps,
  type AirhandDisplayInfo,
  type AirhandSessionApi,
  type AirhandStats,
} from '../airhand/AirhandCanvas';
import type { DesktopZoom } from './DesktopZoomControl';

export type { AirhandCanvasProps, AirhandDisplayInfo, AirhandSessionApi, AirhandStats };

/**
 * Reusable Airhand (QUIC UDP 4433 / WSS + WebCodecs avcC/AVCC) remote desktop stage.
 * Uses layout-aware CSS zoom so scrollbars expand cleanly in both windowed and fullscreen modes.
 */
export function AirhandDesktopStage({
  fullscreen = false,
  zoom = 'fit',
  ...props
}: AirhandCanvasProps & { fullscreen?: boolean; zoom?: DesktopZoom }) {
  const isScaled = typeof zoom === 'number';
  const stageClass = isScaled || props.fit === 'actual'
    ? `relative flex min-h-0 w-full flex-1 overflow-auto bg-black ${fullscreen ? '' : 'rounded-lg'}`
    : `relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-black ${fullscreen ? '' : 'rounded-lg'}`;

  return (
    <div className={stageClass}>
      {isScaled ? (
        <div
          className="m-auto flex shrink-0 items-center justify-center"
          style={{ zoom } as CSSProperties}
        >
          <AirhandCanvas {...props} fit="actual" />
        </div>
      ) : (
        <AirhandCanvas {...props} />
      )}
    </div>
  );
}
