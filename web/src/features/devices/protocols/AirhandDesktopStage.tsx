import {
  AirhandCanvas,
  type AirhandCanvasProps,
  type AirhandDisplayInfo,
  type AirhandSessionApi,
  type AirhandStats,
} from '../airhand/AirhandCanvas';

export type { AirhandCanvasProps, AirhandDisplayInfo, AirhandSessionApi, AirhandStats };

/**
 * Reusable Airhand (QUIC UDP 4433 / WSS + WebCodecs avcC/AVCC) remote desktop stage.
 */
export function AirhandDesktopStage(props: AirhandCanvasProps) {
  return (
    <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-lg border border-border-seam bg-black">
      <AirhandCanvas {...props} />
    </div>
  );
}
