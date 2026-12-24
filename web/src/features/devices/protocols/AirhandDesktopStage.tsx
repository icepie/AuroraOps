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
 * Follows Remmina scaling modes: 'fit' (aspect-ratio scale up/down), 'fill' (stretch), 'actual' (1:1).
 */
export function AirhandDesktopStage({
  fullscreen = false,
  ...props
}: AirhandCanvasProps & { fullscreen?: boolean }) {
  const stageClass = props.fit === 'actual'
    ? `relative flex min-h-0 w-full flex-1 overflow-auto bg-black ${fullscreen ? '' : 'rounded-lg'}`
    : `relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-black ${fullscreen ? '' : 'rounded-lg'}`;

  return (
    <div className={stageClass}>
      <AirhandCanvas {...props} />
    </div>
  );
}
