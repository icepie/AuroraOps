export {
  ArrangementGlyph,
  type DevicePanelTab as AgentRightPanelTab,
  type PanelDock,
} from '../../../components/patterns/workspace/DockableDevicePanel';
import {
  DockableDevicePanel,
  type DockableDevicePanelProps,
} from '../../../components/patterns/workspace/DockableDevicePanel';
import { AgentFilePreview } from './agent-file-preview';
import { RemotePathBrowser } from './remote-path-browser';

export interface AgentRightPanelProps
  extends Omit<DockableDevicePanelProps, 'renderFilePreview' | 'renderPathBrowser'> {
  /** Open a path chosen in the remote directory browser as a file tab. */
  onOpenPath?: (path: string) => void;
  /** Quote text selected in a file preview into the chat composer. */
  onAddToChat?: (text: string) => void;
}

/** Agent-configured DockableDevicePanel with remote path browser and file preview slots. */
export function AgentRightPanel({
  onOpenPath,
  onAddToChat,
  ...props
}: AgentRightPanelProps) {
  return (
    <DockableDevicePanel
      {...props}
      renderFilePreview={(path) => (
        <AgentFilePreview
          key={`${props.effectiveDeviceId ?? 0}:${path}`}
          deviceId={props.effectiveDeviceId}
          path={path}
          online={Boolean(props.deviceRow?.online)}
          onAddToChat={onAddToChat}
        />
      )}
      renderPathBrowser={
        onOpenPath
          ? (close) => (
              <RemotePathBrowser
                deviceId={props.effectiveDeviceId}
                online={Boolean(props.deviceRow?.online)}
                onPickFile={(path) => {
                  close();
                  onOpenPath(path);
                }}
              />
            )
          : undefined
      }
    />
  );
}
