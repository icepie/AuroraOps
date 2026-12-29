import { useQuery } from '@tanstack/react-query';
import { getLocationOptions } from '../../../api/operations';
import { useAccess } from '../../../state/access';
import { useSession } from '../../../state/session';
import { useDeviceDepartments } from './DeviceDepartment';

export function useDeviceRailGroups(active = true) {
  const { session } = useSession();
  const { can } = useAccess();
  const token = session?.token ?? '';
  const canLocation = can('/opsLocation/option');
  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    queryFn: ({ signal }) => getLocationOptions(token, signal),
    enabled: Boolean(active && token && canLocation),
    staleTime: 90_000,
  });
  const { allowed: canDepartment, query: departments } = useDeviceDepartments(
    Boolean(active && token),
  );

  return {
    locations: locations.data?.list ?? [],
    departments: departments.data?.list ?? [],
    canLocation,
    canDepartment,
    refresh() {
      if (active && token && canLocation) void locations.refetch();
      if (active && token && canDepartment) void departments.refetch();
    },
  };
}
