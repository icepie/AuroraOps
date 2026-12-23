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
    <div className={props.fit === 'actual'
      ? 'relative flex min-h-0 w-full flex-1 overflow-auto rounded-lg bg-black'
      : 'relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-lg bg-black'
    }>
      <AirhandCanvas {...props} />
    </div>
  );
}
