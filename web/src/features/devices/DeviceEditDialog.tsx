import { useMemo, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Choice, DeviceRow, LocationChoice } from '../../api/contracts';
import { saveDevice } from '../../api/operations';
import { AlertBanner, Icon, Input, appToast } from '../../components/ui';
import { FormField, SingleSelect } from '../../components/patterns';
import { flattenLocationChoices, flattenTree as flatten, type Department } from '../../api/org-tree';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import { Failed } from '../../components/patterns/QueryFeedback';

function normalizeMacInput(raw: string): string {
  return raw.trim().toUpperCase();
}

function isValidMacOrEmpty(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  return /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(s) || /^[0-9A-Fa-f]{12}$/.test(s);
}

export function DeviceEditDialog({
  device,
  token,
  groups,
  locations,
  departments,
  cancel,
  done,
}: {
  device: DeviceRow;
  token: string;
  groups?: Choice[] | null;
  locations?: LocationChoice[] | null;
  departments?: Department[] | null;
  cancel(): void;
  done(): void;
}) {
  const initial = useMemo(
    () => ({
      name: device.name ?? '',
      hostname: device.hostname ?? '',
      ip: device.ip ?? '',
      macAddress: device.macAddress ?? '',
      groupId: String(device.groupId ?? 0),
      locationId: String(device.locationId ?? 0),
      departmentId: String(device.departmentId ?? 0),
      deviceType: device.deviceType ?? 'managed_client',
      osName: device.osName ?? '',
      architecture: device.architecture ?? '',
      kernelVersion: device.kernelVersion ?? '',
      clientVersion: device.clientVersion ?? '',
      location: device.location ?? '',
      sort: String(device.sort ?? 10),
      remark: device.remark ?? '',
    }),
    [device],
  );

  const [form, setForm] = useState(initial);
  const [validation, setValidation] = useState('');

  const dirty = areDraftsDifferent(initial, form);

  const groupOptions = useMemo(
    () => [
      { value: '0', label: '未分组' },
      ...(groups ?? []).map((g) => ({ value: String(g.value), label: g.label })),
    ],
    [groups],
  );

  const locationOptions = useMemo(
    () => [
      { value: '0', label: '未分配位置' },
      ...flattenLocationChoices(locations).map(({ item, depth }) => ({
        value: String(item.value),
        label: `${'　'.repeat(depth)}${item.label}`,
      })),
    ],
    [locations],
  );

  const departmentOptions = useMemo(
    () => [
      { value: '0', label: '未分配部门' },
      ...flatten(departments).map(({ item, depth }) => ({
        value: String(item.value),
        label: `${'　'.repeat(depth)}${item.label}`,
      })),
    ],
    [departments],
  );

  const mutation = useMutation({
    mutationFn: () =>
      saveDevice(token, {
        id: device.id,
        name: form.name.trim(),
        hostname: form.hostname.trim(),
        ip: form.ip.trim(),
        macAddress: normalizeMacInput(form.macAddress),
        groupId: Number(form.groupId) || 0,
        locationId: Number(form.locationId) || 0,
        departmentId: Number(form.departmentId) || 0,
        deviceType: form.deviceType.trim(),
        osName: form.osName.trim(),
        architecture: form.architecture.trim(),
        kernelVersion: form.kernelVersion.trim(),
        clientVersion: form.clientVersion.trim(),
        location: form.location.trim(),
        sort: Number(form.sort) || 0,
        remark: form.remark.trim(),
        status: device.status || 1,
      }),
    onSuccess: () => {
      appToast.success(`设备「${form.name.trim()}」信息已保存`);
      done();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存设备信息失败');
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    if (!form.name.trim()) {
      setValidation('设备名称不能为空。');
      return;
    }
    if (!isValidMacOrEmpty(form.macAddress)) {
      setValidation('MAC 地址格式无效，请使用 AA:BB:CC:DD:EE:FF 或留空。');
      return;
    }
    setValidation('');
    mutation.mutate();
  }

  const update = (key: keyof typeof form, value: string) => {
    setValidation('');
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <AdminDialog
      title={`编辑设备信息：${device.name || `#${device.id}`}`}
      caption={`设备 #${device.id} · 支持编辑全部登记与网络唤醒 (WOL) 字段。`}
      onClose={cancel}
      pending={mutation.isPending}
      dirty={dirty}
    >
      <form className="admin-editor" onSubmit={submit}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {mutation.error && <Failed error={mutation.error} />}

        <fieldset className="ao-form-grid grid gap-3 sm:grid-cols-2" disabled={mutation.isPending}>
          <FormField label="设备名称" htmlFor="edit-dev-name" required>
            <Input
              id="edit-dev-name"
              data-dialog-focus
              required
              maxLength={128}
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
            />
          </FormField>

          <FormField label="主机名" htmlFor="edit-dev-hostname">
            <Input
              id="edit-dev-hostname"
              maxLength={128}
              value={form.hostname}
              onChange={(e) => update('hostname', e.target.value)}
            />
          </FormField>

          <FormField label="IP 地址" htmlFor="edit-dev-ip">
            <Input
              id="edit-dev-ip"
              maxLength={64}
              value={form.ip}
              onChange={(e) => update('ip', e.target.value)}
              placeholder="例如 192.168.1.45"
            />
          </FormField>

          <FormField
            label="MAC 地址 (WOL)"
            htmlFor="edit-dev-mac"
            hint="已自动同步主上网卡 MAC，支持手动修改"
          >
            <Input
              id="edit-dev-mac"
              maxLength={64}
              value={form.macAddress}
              onChange={(e) => update('macAddress', e.target.value)}
              placeholder="AA:BB:CC:DD:EE:FF"
            />
          </FormField>

          <SingleSelect
            id="edit-dev-loc"
            label="所属位置"
            value={form.locationId}
            options={locationOptions}
            onValueChange={(v) => update('locationId', String(v))}
          />

          <SingleSelect
            id="edit-dev-dept"
            label="所属部门"
            value={form.departmentId}
            options={departmentOptions}
            onValueChange={(v) => update('departmentId', String(v))}
          />

          <SingleSelect
            id="edit-dev-group"
            label="设备分组"
            value={form.groupId}
            options={groupOptions}
            onValueChange={(v) => update('groupId', String(v))}
          />

          <FormField label="位置标签" htmlFor="edit-dev-location-text">
            <Input
              id="edit-dev-location-text"
              maxLength={128}
              value={form.location}
              onChange={(e) => update('location', e.target.value)}
              placeholder="例如：3楼研发区 A12"
            />
          </FormField>

          <FormField label="操作系统" htmlFor="edit-dev-os">
            <Input
              id="edit-dev-os"
              maxLength={128}
              value={form.osName}
              onChange={(e) => update('osName', e.target.value)}
            />
          </FormField>

          <FormField label="CPU 架构" htmlFor="edit-dev-arch">
            <Input
              id="edit-dev-arch"
              maxLength={64}
              value={form.architecture}
              onChange={(e) => update('architecture', e.target.value)}
            />
          </FormField>

          <FormField label="内核版本" htmlFor="edit-dev-kernel">
            <Input
              id="edit-dev-kernel"
              maxLength={128}
              value={form.kernelVersion}
              onChange={(e) => update('kernelVersion', e.target.value)}
            />
          </FormField>

          <FormField label="客户端版本" htmlFor="edit-dev-ver">
            <Input
              id="edit-dev-ver"
              maxLength={64}
              value={form.clientVersion}
              onChange={(e) => update('clientVersion', e.target.value)}
            />
          </FormField>

          <FormField label="设备类型" htmlFor="edit-dev-type">
            <Input
              id="edit-dev-type"
              maxLength={32}
              value={form.deviceType}
              onChange={(e) => update('deviceType', e.target.value)}
            />
          </FormField>

          <FormField label="排序权重" htmlFor="edit-dev-sort">
            <Input
              id="edit-dev-sort"
              type="number"
              value={form.sort}
              onChange={(e) => update('sort', e.target.value)}
            />
          </FormField>

          <FormField label="备注" htmlFor="edit-dev-remark" className="sm:col-span-2">
            <Input
              id="edit-dev-remark"
              maxLength={255}
              value={form.remark}
              onChange={(e) => update('remark', e.target.value)}
              placeholder="资产归属、用途或运维说明"
            />
          </FormField>
        </fieldset>

        <FormActions
          saving={mutation.isPending}
          cancel={cancel}
          text="保存设备信息"
          disabled={!form.name.trim() || !dirty}
        />
      </form>
    </AdminDialog>
  );
}
