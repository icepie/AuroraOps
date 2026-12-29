import { decodeBinaryDeviceStatusFrame } from './status-binary';
import type { StatusDecodeReply, StatusDecodeRequest } from './status-decoder';

const port = self as unknown as {
  onmessage: ((event: MessageEvent<StatusDecodeRequest>) => void) | null;
  postMessage(message: StatusDecodeReply): void;
};

port.onmessage = ({ data }) => {
  port.postMessage({
    seq: data.seq,
    snapshot: decodeBinaryDeviceStatusFrame(data.raw, new Set(data.ids)),
  });
};
