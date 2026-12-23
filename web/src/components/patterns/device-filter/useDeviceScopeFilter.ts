import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getLocationOptions } from '../../../api/operations';
import { departments } from '../../../features/admin/data';
import { useAccess } from '../../../state/access';
import { useSession } from '../../../state/session';
import {
  DEFAULT_DEVICE_FILTER_VALUE,
  ONLINE_FILTER_LABELS,
  PLATFORM_FILTER_LABELS,
  findScopeLabel,
  toDepartmentTree,
  toLocationTree,
  type ActiveFilterChip,
  type DeviceFilterValue,
  type DeviceOnlineFilter,
  type DevicePlatformFilter,
} from './types';

export interface UseDeviceScopeFilterOptions {
  /** Whether data fetching is active (usually tied to page route permission). */
  enabled?: boolean;
  /** Optional sessionStorage key to persist location/department/sidebar state across pages. */
  persistKey?: string;
  /** Initial sidebar open state (default true). */
  defaultTreeOpen?: boolean;
  /** Callback invoked whenever any filter changes (e.g. reset table page to 1). */
  onFilterChange?: () => void;
}

interface PersistedScopeState {
  locationId?: string;
  departmentId?: string;
  treeOpen?: boolean;
}

function readPersistedScope(key?: string): PersistedScopeState | null {
  if (!key || typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`auroraops:scope:${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedScopeState;
  } catch {
    return null;
  }
}

function writePersistedScope(key: string | undefined, state: PersistedScopeState): void {
  if (!key || typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(`auroraops:scope:${key}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

export function useDeviceScopeFilter(options: UseDeviceScopeFilterOptions = {}) {
  const { enabled = true, persistKey, defaultTreeOpen = true, onFilterChange } = options;
  const { session } = useSession();
  const { can } = useAccess();

  const persisted = useMemo(() => readPersistedScope(persistKey), [persistKey]);

  const [value, setValue] = useState<DeviceFilterValue>(() => ({
    ...DEFAULT_DEVICE_FILTER_VALUE,
    locationId: persisted?.locationId ?? '',
    departmentId: persisted?.departmentId ?? '',
  }));
  const [treeOpen, setTreeOpenState] = useState<boolean>(
    typeof persisted?.treeOpen === 'boolean' ? persisted.treeOpen : defaultTreeOpen,
  );

  const canLocation = can('/opsLocation/option');
  const canDepartment = can('/dept/option');

  const locationsQ = useQuery({
    queryKey: ['ops-location-options', session?.id],
    enabled: Boolean(session && enabled && canLocation),
    queryFn: ({ signal }) => getLocationOptions(session!.token, signal),
    staleTime: 90_000,
  });

  const departmentsQ = useQuery({
    queryKey: ['device-department-options', session?.id],
    enabled: Boolean(session && enabled && canDepartment),
    queryFn: ({ signal }) => departments({ token: session!.token, signal }),
    staleTime: 90_000,
  });

  const effectiveLocationId = canLocation && value.locationId ? Number(value.locationId) : 0;
  const effectiveDepartmentId = canDepartment && value.departmentId ? Number(value.departmentId) : 0;

  const locationTree = useMemo(() => toLocationTree(locationsQ.data?.list), [locationsQ.data?.list]);
  const deptTree = useMemo(
    () => toDepartmentTree(departmentsQ.data?.list),
    [departmentsQ.data?.list],
  );

  const activeLocationLabel = useMemo(
    () =>
      effectiveLocationId > 0
        ? findScopeLabel(locationTree, value.locationId) || `#${value.locationId}`
        : '',
    [effectiveLocationId, locationTree, value.locationId],
  );
  const activeDepartmentLabel = useMemo(
    () =>
      effectiveDepartmentId > 0
        ? findScopeLabel(deptTree, value.departmentId) || `#${value.departmentId}`
        : '',
    [effectiveDepartmentId, deptTree, value.departmentId],
  );

  const persistCurrent = useCallback(
    (nextVal: DeviceFilterValue, nextOpen: boolean) => {
      writePersistedScope(persistKey, {
        locationId: nextVal.locationId,
        departmentId: nextVal.departmentId,
        treeOpen: nextOpen,
      });
    },
    [persistKey],
  );

  const patch = useCallback(
    (next: Partial<DeviceFilterValue>) => {
      setValue((prev) => {
        const merged = { ...prev, ...next };
        persistCurrent(merged, treeOpen);
        return merged;
      });
      onFilterChange?.();
    },
    [onFilterChange, persistCurrent, treeOpen],
  );

  const setLocationId = useCallback((id: string) => patch({ locationId: id }), [patch]);
  const setDepartmentId = useCallback((id: string) => patch({ departmentId: id }), [patch]);
  const setOnline = useCallback((online: DeviceOnlineFilter) => patch({ online }), [patch]);
  const setPlatform = useCallback((platform: DevicePlatformFilter) => patch({ platform }), [patch]);
  const setKeyword = useCallback((keyword: string) => patch({ keyword }), [patch]);

  const setTreeOpen = useCallback(
    (open: boolean) => {
      setTreeOpenState(open);
      persistCurrent(value, open);
    },
    [persistCurrent, value],
  );

  const toggleTree = useCallback(() => {
    setTreeOpenState((prev) => {
      const next = !prev;
      persistCurrent(value, next);
      return next;
    });
  }, [persistCurrent, value]);

  const reset = useCallback(() => {
    setValue(DEFAULT_DEVICE_FILTER_VALUE);
    persistCurrent(DEFAULT_DEVICE_FILTER_VALUE, treeOpen);
    onFilterChange?.();
  }, [onFilterChange, persistCurrent, treeOpen]);

  const activeChips = useMemo<ActiveFilterChip[]>(() => {
    const chips: ActiveFilterChip[] = [];
    if (effectiveLocationId > 0) {
      chips.push({
        key: 'location',
        label: `位置: ${activeLocationLabel}`,
        onRemove: () => setLocationId(''),
      });
    }
    if (effectiveDepartmentId > 0) {
      chips.push({
        key: 'department',
        label: `部门: ${activeDepartmentLabel}`,
        onRemove: () => setDepartmentId(''),
      });
    }
    if (value.online !== 'all') {
      chips.push({
        key: 'online',
        label: `状态: ${ONLINE_FILTER_LABELS[value.online]}`,
        onRemove: () => setOnline('all'),
      });
    }
    if (value.platform !== 'all') {
      chips.push({
        key: 'platform',
        label: `系统: ${PLATFORM_FILTER_LABELS[value.platform]}`,
        onRemove: () => setPlatform('all'),
      });
    }
    if (value.keyword.trim()) {
      chips.push({
        key: 'keyword',
        label: `关键字: ${value.keyword.trim()}`,
        onRemove: () => setKeyword(''),
      });
    }
    return chips;
  }, [
    activeDepartmentLabel,
    activeLocationLabel,
    effectiveDepartmentId,
    effectiveLocationId,
    setDepartmentId,
    setKeyword,
    setLocationId,
    setOnline,
    setPlatform,
    value.keyword,
    value.online,
    value.platform,
  ]);

  const sidebarProps = useMemo(
    () => ({
      open: treeOpen,
      onToggleOpen: toggleTree,
      canLocation,
      canDepartment,
      locations: locationsQ.data?.list,
      departments: departmentsQ.data?.list,
      locationId: canLocation ? value.locationId : '',
      departmentId: canDepartment ? value.departmentId : '',
      onSelectLocation: setLocationId,
      onSelectDepartment: setDepartmentId,
    }),
    [
      canDepartment,
      canLocation,
      departmentsQ.data?.list,
      locationsQ.data?.list,
      setDepartmentId,
      setLocationId,
      toggleTree,
      treeOpen,
      value.departmentId,
      value.locationId,
    ],
  );

  return {
    value,
    patch,
    reset,
    setLocationId,
    setDepartmentId,
    setOnline,
    setPlatform,
    setKeyword,
    effectiveLocationId,
    effectiveDepartmentId,
    canLocation,
    canDepartment,
    hasScopeCapability: canLocation || canDepartment,
    hasScopeSelection: effectiveLocationId > 0 || effectiveDepartmentId > 0,
    activeLocationLabel,
    activeDepartmentLabel,
    activeChips,
    hasActiveFilters: activeChips.length > 0,
    treeOpen,
    setTreeOpen,
    toggleTree,
    locationsQuery: locationsQ,
    departmentsQuery: departmentsQ,
    sidebarProps,
  };
}
