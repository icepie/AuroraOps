import { useEffect, useMemo, useState } from 'react';
import {
  useSharedDeviceRealtimeActions,
  useSharedDeviceRealtimeSnapshot,
} from './device-realtime';
import {
  startDeviceStatusStream,
  visibleDeviceIDs,
  type DeviceStatuses,
} from '../lib/device-status/status-stream';

export function useDeviceStatus(
  token: string | undefined,
  filterScope: string,
  ids: readonly number[],
) {
  const actions = useSharedDeviceRealtimeActions();
  const sharedSnapshot = useSharedDeviceRealtimeSnapshot();
  const idKey = visibleDeviceIDs(ids).join(',');
  const useShared = Boolean(actions && token && actions.token === token);

  useEffect(() => {
    if (!useShared || !actions || !idKey) return;
    return actions.registerIds(idKey.split(',').map(Number));
  }, [useShared, actions, idKey]);

  // Standalone fallback for isolated views/unit tests rendered outside DeviceRealtimeProvider.
  const scope = useMemo(() => ({}), [token, filterScope, idKey]);
  const [live, setLive] = useState<{ scope: object; snapshot: DeviceStatuses | null } | null>(null);
  useEffect(() => {
    if (useShared || !token || !idKey) return;
    return startDeviceStatusStream({
      href: window.location.href,
      token,
      ids: idKey.split(',').map(Number),
      update: (snapshot) => setLive({ scope, snapshot }),
    });
  }, [useShared, scope, token, idKey]);

  if (useShared) {
    return sharedSnapshot;
  }
  return live?.scope === scope ? live.snapshot : null;
}
