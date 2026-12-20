import { useEffect, useMemo, useState } from 'react';
import { startDeviceStatusStream, visibleDeviceIDs, type DeviceStatuses } from './status-stream';

export function useDeviceStatus(token: string | undefined, filterScope: string, ids: readonly number[]) {
  const idKey = visibleDeviceIDs(ids).join(',');
  // The generation identity is opaque: it never embeds the credential or URL.
  // View and authorization changes invalidate the old snapshot on render, even
  // before React executes the previous effect's socket cleanup.
  const scope = useMemo(() => ({}), [token, filterScope, idKey]);
  const [live, setLive] = useState<{ scope: object; snapshot: DeviceStatuses | null } | null>(null);
  useEffect(() => {
    if (!token || !idKey) return;
    return startDeviceStatusStream({
      href: window.location.href,
      token,
      ids: idKey.split(',').map(Number),
      update: (snapshot) => setLive({ scope, snapshot }),
    });
  }, [scope, token, idKey]);
  return live?.scope === scope ? live.snapshot : null;
}
