import { useId, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { DeviceRow, LocationChoice } from '../../api/contracts';
import { saveDevice, saveDeviceDepartment } from '../../api/operations';
import { AlertBanner, Icon, appToast } from '../../components/ui';
import { SingleSelect } from '../../components/patterns';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import type { Department } from '../admin/data';
import { flatten } from '../admin/data';
import { flattenLocationChoices } from '../locations/data';

export function DeviceAssignDialog({
  device,
  token,
  locations,
  departments,
  canLocation,
  canDepartment,
  cancel,
  done,
}: {
  device: DeviceRow;
  token: string;
  locations: LocationChoice[] | null | undefined;
  departments: Department[] | null | undefined;
  canLocation: boolean;
  canDepartment: boolean;
  cancel(): void;
  done(): void;
}) {
  const formId = useId();
  const initial = {
    locationId: String(device.locationId ?? 0),
    departmentId: String(device.departmentId ?? 0),
  };
  const [draft, setDraft] = useState(initial);
  const [errorText, setErrorText] = useState('');

  const locOptions = [
    { value: '0', label: '未归类位置' },
    ...flattenLocationChoices(locations).map(({ item, depth }) => ({
      value: String(item.value),
      label: `${'　'.repeat(depth)}${item.label}`,
    })),
  ];

  const deptOptions = [
    { value: '0', label: '未分配部门' },
    ...flatten(departments).map(({ item, depth }) => ({
      value: String(item.value),
      label: `${'　'.repeat(depth)}${item.label}`,
    })),
  ];

  const mutation = useMutation({
    mutationFn: async () => {
      const nextLoc = Number(draft.locationId) || 0;
      const nextDept = Number(draft.departmentId) || 0;
      if (canLocation && nextLoc !== (device.locationId ?? 0)) {
        await saveDevice(token, {
          id: device.id,
          name: device.name,
          groupId: device.groupId,
          locationId: nextLoc,
          location: device.location,
          remark: device.remark,
          status: device.status,
          sort: device.sort,
        });
      }
      if (canDepartment && nextDept !== (device.departmentId ?? 0)) {
        await saveDeviceDepartment(token, device.id, nextDept);
      }
    },
    onSuccess: () => {
      appToast.success(`已更新「${device.name || `#${device.id}`}」的位置与部门归属`);
      done();
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '更新设备归属失败';
      setErrorText(msg);
      appToast.error(msg);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (mutation.isPending) return;
    if (!areDraftsDifferent(initial, draft)) {
      cancel();
      return;
    }
    setErrorText('');
    mutation.mutate();
  }

  return (
    <AdminDialog
      title={`分配归属：${device.name || `#${device.id}`}`}
      caption="修改设备的物理位置与所属部门，立即同步至位置/部门筛选树和资产台账。"
      onClose={cancel}
      pending={mutation.isPending}
      dirty={areDraftsDifferent(initial, draft)}
    >
      <form className="admin-editor" onSubmit={submit}>
        {errorText && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {errorText}
          </AlertBanner>
        )}
        <fieldset className="ao-form-grid" disabled={mutation.isPending}>
          {canLocation && (
            <div className="ao-form-full-row">
              <SingleSelect
                id={`${formId}-loc`}
                label="物理位置"
                value={draft.locationId}
                options={locOptions}
                onValueChange={(locationId) => setDraft((prev) => ({ ...prev, locationId }))}
              />
            </div>
          )}
          {canDepartment && (
            <div className="ao-form-full-row">
              <SingleSelect
                id={`${formId}-dept`}
                label="所属部门"
                value={draft.departmentId}
                options={deptOptions}
                onValueChange={(departmentId) => setDraft((prev) => ({ ...prev, departmentId }))}
              />
            </div>
          )}
        </fieldset>
        <FormActions saving={mutation.isPending} cancel={cancel} text="保存归属" />
      </form>
    </AdminDialog>
  );
}
