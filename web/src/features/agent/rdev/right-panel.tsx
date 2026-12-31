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
  /** Per-file refresh version counters keyed by `${deviceId}:${path}`. */
  fileRefreshVersions?: Record<string, number>;
}

/** Agent-configured DockableDevicePanel with remote path browser and file preview slots. */
export function AgentRightPanel({
  onOpenPath,
  onAddToChat,
  fileRefreshVersions,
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
          refreshVersion={fileRefreshVersions?.[`${props.effectiveDeviceId ?? 0}:${path}`] ?? 0}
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
