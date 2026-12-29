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

interface DeviceRealtimeContextValue {
  token: string | undefined;
  snapshot: DeviceStatuses | null;
  registerIds: (ids: readonly number[]) => () => void;
}

const DeviceRealtimeContext = createContext<DeviceRealtimeContextValue | null>(null);

/**
 * Shared console-wide device status hub.
 * Maintains a single WebSocket status stream for the union of all visible device IDs
 * across Dashboard, Devices, Desktop/Terminal/Files/Telemetry, Chat, and Agent pages,
 * eliminating duplicate connections and cross-page stale online states.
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
        if (next) setSnapshot(next);
      },
    });
  }, [token, idKey]);

  const value = useMemo<DeviceRealtimeContextValue>(
    () => ({ token, snapshot, registerIds }),
    [token, snapshot, registerIds],
  );

  return <DeviceRealtimeContext.Provider value={value}>{children}</DeviceRealtimeContext.Provider>;
}

export function useSharedDeviceRealtime() {
  return useContext(DeviceRealtimeContext);
}
