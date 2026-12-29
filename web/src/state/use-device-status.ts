import { useEffect, useMemo, useState } from 'react';
import { useSharedDeviceRealtime } from './device-realtime';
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
  const shared = useSharedDeviceRealtime();
  const idKey = visibleDeviceIDs(ids).join(',');
  const useShared = Boolean(shared && token && shared.token === token);

  useEffect(() => {
    if (!useShared || !shared || !idKey) return;
    return shared.registerIds(idKey.split(',').map(Number));
  }, [useShared, shared, idKey]);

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

  if (useShared && shared) {
    return shared.snapshot;
  }
  return live?.scope === scope ? live.snapshot : null;
}
