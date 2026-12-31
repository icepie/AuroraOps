import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  startDeviceStatusStream,
  visibleDeviceIDs,
  type DeviceStatuses,
} from '../lib/device-status/status-stream';

interface DeviceRealtimeActionsValue {
  token: string | undefined;
  registerIds: (ids: readonly number[]) => () => void;
}

const DeviceRealtimeActionsContext = createContext<DeviceRealtimeActionsValue | null>(null);
const DeviceRealtimeSnapshotContext = createContext<DeviceStatuses | null>(null);

function snapshotsEqual(a: DeviceStatuses | null, b: DeviceStatuses | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.size !== b.size) return false;
  for (const [id, rowA] of a) {
    const rowB = b.get(id);
    if (!rowB || rowA.online !== rowB.online || rowA.lastSeen !== rowB.lastSeen) {
      return false;
    }
  }
  return true;
}

/**
 * Shared console-wide device status hub.
 * Maintains a single WebSocket status stream for the union of all visible device IDs
 * across Dashboard, Devices, Desktop/Terminal/Files/Telemetry, Chat, and Agent pages.
 * Actions (registerIds) are kept in a separate stable context so heartbeat snapshots
 * never tear down subscriptions or trigger redundant re-renders in consumers.
 */
export function DeviceRealtimeProvider({
  token,
  children,
}: {
  token: string | undefined;
  children: ReactNode;
}) {
  const countsRef = useRef<Map<number, number>>(new Map());
  const [idKey, setIdKey] = useState('');
  const [snapshot, setSnapshot] = useState<DeviceStatuses | null>(null);

  const recomputeKey = useCallback(() => {
    const ids = visibleDeviceIDs(Array.from(countsRef.current.keys()));
    const next = ids.join(',');
    setIdKey((prev) => (prev === next ? prev : next));
  }, []);

  const registerIds = useCallback(
    (rawIds: readonly number[]) => {
      const normalized = visibleDeviceIDs(rawIds);
      if (normalized.length === 0) return () => {};
      const map = countsRef.current;
      for (const id of normalized) {
        map.set(id, (map.get(id) ?? 0) + 1);
      }
      recomputeKey();
      return () => {
        for (const id of normalized) {
          const cur = map.get(id) ?? 0;
          if (cur <= 1) map.delete(id);
          else map.set(id, cur - 1);
        }
        recomputeKey();
      };
    },
    [recomputeKey],
  );

  useEffect(() => {
    if (!token || !idKey) {
      if (!token) setSnapshot(null);
      return;
    }
    const ids = idKey.split(',').map(Number);
    return startDeviceStatusStream({
      href: window.location.href,
      token,
      ids,
      update: (next) => {
        if (!next) return;
        setSnapshot((prev) => (snapshotsEqual(prev, next) ? prev : next));
      },
    });
  }, [token, idKey]);

  const actions = useMemo<DeviceRealtimeActionsValue>(
    () => ({ token, registerIds }),
    [token, registerIds],
  );

  return (
    <DeviceRealtimeActionsContext.Provider value={actions}>
      <DeviceRealtimeSnapshotContext.Provider value={snapshot}>
        {children}
      </DeviceRealtimeSnapshotContext.Provider>
    </DeviceRealtimeActionsContext.Provider>
  );
}

export function useSharedDeviceRealtimeActions() {
  return useContext(DeviceRealtimeActionsContext);
}

export function useSharedDeviceRealtimeSnapshot() {
  return useContext(DeviceRealtimeSnapshotContext);
}

export function useSharedDeviceRealtime() {
  const actions = useContext(DeviceRealtimeActionsContext);
  const snapshot = useContext(DeviceRealtimeSnapshotContext);
  if (!actions) return null;
  return { ...actions, snapshot };
}
