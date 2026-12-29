import { useQuery } from '@tanstack/react-query';
import {
  flattenTree,
  getDepartmentOptions,
  type Department,
} from '../../../api/org-tree';
import { FilterDropdown } from '../FilterBar';
import { useAccess } from '../../../state/access';
import { useSession } from '../../../state/session';

export function useDeviceDepartments(active = true) {
  const { session } = useSession();
  const { can } = useAccess();
  const allowed = can('/dept/option');
  const query = useQuery({
    queryKey: ['device-department-options', session?.id],
    enabled: Boolean(session && allowed && active),
    queryFn: ({ signal }) => getDepartmentOptions({ token: session!.token, signal }),
    staleTime: 30_000,
  });
  return { allowed, query };
}

export function departmentChoices(tree: Department[] | null | undefined) {
  return flattenTree(tree).map(({ item, depth }) => ({
    label: `${'　'.repeat(depth)}${item.label}`,
    value: String(item.value),
  }));
}

export function DeviceDepartmentFilter({
  value,
  onSelect,
}: {
  value: string;
  onSelect(v: string): void;
}) {
  const { allowed, query } = useDeviceDepartments();
  if (!allowed) return null;
  const choices = departmentChoices(query.data?.list);
  const unavailable = value && !choices.some((item) => item.value === value);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterDropdown
        label="设备部门"
        value={value}
        options={[
          { label: '全部部门', value: '' },
          ...(unavailable ? [{ label: `已选部门 #${value}`, value }] : []),
          ...choices,
        ]}
        onSelect={onSelect}
      />
      {query.isError && (
        <button
          type="button"
          className="text-sm underline"
          onClick={() => void query.refetch()}
        >
          重试部门选项
        </button>
      )}
    </div>
  );
}
