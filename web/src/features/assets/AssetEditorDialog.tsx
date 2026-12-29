import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  LIFECYCLE_STATUS_OPTIONS,
  MANUAL_ASSET_TYPES,
  saveManualAsset,
  type InventoryManualAsset,
} from '../../api/inventory';
import { getDevices, getLocationOptions } from '../../api/operations';
import { AlertBanner, Icon, Input, appToast } from '../../components/ui';
import { FormField, SingleSelect } from '../../components/patterns';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import { Failed } from '../../components/patterns/QueryFeedback';
import { flattenLocationChoices } from '../../api/org-tree';

export interface AssetEditorDialogProps {
  initial: Partial<InventoryManualAsset>;
  token: string;
  title?: string;
  caption?: string;
  onClose(): void;
  onSaved(): void;
}

export function AssetEditorDialog({
  initial,
  token,
  title,
  caption,
  onClose,
  onSaved,
}: AssetEditorDialogProps) {
  const formId = useId();
  const baseDraft = {
    id: initial.id ?? 0,
    assetCode: initial.assetCode ?? '',
    assetName: initial.assetName ?? '',
    assetType: initial.assetType || 'host',
    lifecycleStatus: initial.lifecycleStatus || 'in_use',
    isPrimary: Boolean(initial.isPrimary),
    observedItemKey: initial.observedItemKey ?? '',
    brand: initial.brand ?? '',
    model: initial.model ?? '',
    serialNo: initial.serialNo ?? '',
    specification: initial.specification ?? '',
    custodian: initial.custodian ?? '',
    supplier: initial.supplier ?? '',
    purchasePrice: initial.purchasePrice ? String(initial.purchasePrice) : '',
    deviceId: initial.deviceId ?? 0,
    locationId: initial.locationId ?? 0,
    departmentId: initial.departmentId ?? 0,
    purchaseDate: initial.purchaseDate?.slice(0, 10) ?? '',
    warrantyExpireAt: initial.warrantyExpireAt?.slice(0, 10) ?? '',
    remark: initial.remark ?? '',
  };
  const [draft, setDraft] = useState(baseDraft);
  const [validation, setValidation] = useState('');

  const devicesQ = useQuery({
    queryKey: ['asset-editor-device-choices'],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 200 }, signal),
    staleTime: 60_000,
  });
  const locQ = useQuery({
    queryKey: ['ops-location-options-asset-editor'],
    queryFn: ({ signal }) => getLocationOptions(token, signal),
    staleTime: 90_000,
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      const price = draft.purchasePrice.trim() ? Number(draft.purchasePrice.trim()) : 0;
      return saveManualAsset(token, {
        id: draft.id,
        assetCode: draft.assetCode.trim(),
        assetName: draft.assetName.trim(),
        assetType: draft.assetType,
        lifecycleStatus: draft.lifecycleStatus,
        isPrimary: draft.isPrimary,
        observedItemKey: draft.observedItemKey,
        brand: draft.brand.trim(),
        model: draft.model.trim(),
        serialNo: draft.serialNo.trim(),
        specification: draft.specification.trim(),
        custodian: draft.custodian.trim(),
        supplier: draft.supplier.trim(),
        purchasePrice: Number.isFinite(price) && price >= 0 ? price : 0,
        deviceId: draft.deviceId,
        locationId: draft.locationId,
        departmentId: draft.departmentId,
        purchaseDate: draft.purchaseDate,
        warrantyExpireAt: draft.warrantyExpireAt,
        remark: draft.remark.trim(),
      });
    },
    onSuccess: () => {
      appToast.success(draft.id ? '资产档案已更新' : '已完成资产登记');
      onSaved();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (saveMutation.isPending) return;
    if (!draft.assetName.trim()) {
      setValidation('资产名称不能为空。');
      return;
    }
    if (draft.purchasePrice.trim() && (Number.isNaN(Number(draft.purchasePrice)) || Number(draft.purchasePrice) < 0)) {
      setValidation('购置金额必须为非负数字。');
      return;
    }
    setValidation('');
    saveMutation.mutate();
  }

  const locChoices = flattenLocationChoices(locQ.data?.list);
  const devChoices = devicesQ.data?.list ?? [];

  return (
    <AdminDialog
      title={title ?? (draft.id ? '编辑资产档案' : '登记资产')}
      caption={caption ?? '维护资产编号、生命周期状态、责任归属、品牌规格及采购维保信息。'}
      wide
      onClose={onClose}
      pending={saveMutation.isPending}
      dirty={areDraftsDifferent(baseDraft, draft)}
    >
      <form className="admin-editor" onSubmit={submit}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {saveMutation.error && <Failed error={saveMutation.error} />}
        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={saveMutation.isPending}>
          <FormField label="资产名称" htmlFor={`${formId}-name`} required>
            <Input
              id={`${formId}-name`}
              data-dialog-focus
              required
              value={draft.assetName}
              onChange={(e) => setDraft({ ...draft, assetName: e.target.value })}
              placeholder="例如：研发部工作站 / 3F 惠普激光打印机"
            />
          </FormField>
          <FormField label="资产编号" htmlFor={`${formId}-code`}>
            <Input
              id={`${formId}-code`}
              value={draft.assetCode}
              onChange={(e) => setDraft({ ...draft, assetCode: e.target.value })}
              placeholder="例如：AST-0001"
            />
          </FormField>
          <SingleSelect
            id={`${formId}-type`}
            label="资产分类"
            value={draft.assetType}
            options={MANUAL_ASSET_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            onValueChange={(v) => setDraft({ ...draft, assetType: v })}
          />
          <SingleSelect
            id={`${formId}-lifecycle`}
            label="生命周期状态"
            value={draft.lifecycleStatus}
            options={LIFECYCLE_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onValueChange={(v) => setDraft({ ...draft, lifecycleStatus: v })}
          />
          <FormField label="责任人 / 使用人" htmlFor={`${formId}-custodian`}>
            <Input
              id={`${formId}-custodian`}
              value={draft.custodian}
              onChange={(e) => setDraft({ ...draft, custodian: e.target.value })}
              placeholder="例如：张三"
            />
          </FormField>
          <SingleSelect
            id={`${formId}-loc`}
            label="所属位置（可选）"
            value={String(draft.locationId)}
            options={[
              { value: '0', label: '未指定' },
              ...locChoices.map(({ item, depth }) => ({
                value: String(item.value),
                label: `${'　'.repeat(depth)}${item.label}`,
              })),
            ]}
            onValueChange={(v) => setDraft({ ...draft, locationId: Number(v) })}
          />
          <FormField label="品牌" htmlFor={`${formId}-brand`}>
            <Input
              id={`${formId}-brand`}
              value={draft.brand}
              onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
              placeholder="例如：长城 / 联想 / HP"
            />
          </FormField>
          <FormField label="型号" htmlFor={`${formId}-model`}>
            <Input
              id={`${formId}-model`}
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              placeholder="例如：世恒 DF712 / LaserJet M403dn"
            />
          </FormField>
          <FormField label="序列号 (SN)" htmlFor={`${formId}-sn`}>
            <Input
              id={`${formId}-sn`}
              value={draft.serialNo}
              onChange={(e) => setDraft({ ...draft, serialNo: e.target.value })}
              placeholder="选填"
            />
          </FormField>
          <SingleSelect
            id={`${formId}-dev`}
            label="关联受管终端（可选）"
            value={String(draft.deviceId)}
            options={[
              { value: '0', label: '独立资产（不绑定单机）' },
              ...devChoices.map((d) => ({ value: String(d.id), label: `${d.name} (#${d.id})` })),
            ]}
            onValueChange={(v) => setDraft({ ...draft, deviceId: Number(v) })}
          />
          <FormField label="供应商" htmlFor={`${formId}-supplier`}>
            <Input
              id={`${formId}-supplier`}
              value={draft.supplier}
              onChange={(e) => setDraft({ ...draft, supplier: e.target.value })}
              placeholder="采购渠道 / 供应商名称"
            />
          </FormField>
          <FormField label="购置金额（元）" htmlFor={`${formId}-price`}>
            <Input
              id={`${formId}-price`}
              type="number"
              min="0"
              step="0.01"
              value={draft.purchasePrice}
              onChange={(e) => setDraft({ ...draft, purchasePrice: e.target.value })}
              placeholder="0.00"
            />
          </FormField>
          <FormField label="购置日期" htmlFor={`${formId}-purchase`}>
            <Input
              id={`${formId}-purchase`}
              type="date"
              value={draft.purchaseDate}
              onChange={(e) => setDraft({ ...draft, purchaseDate: e.target.value })}
            />
          </FormField>
          <FormField label="维保到期日" htmlFor={`${formId}-warranty`}>
            <Input
              id={`${formId}-warranty`}
              type="date"
              value={draft.warrantyExpireAt}
              onChange={(e) => setDraft({ ...draft, warrantyExpireAt: e.target.value })}
            />
          </FormField>
          <FormField label="规格摘要" htmlFor={`${formId}-spec`} className="sm:col-span-2">
            <Input
              id={`${formId}-spec`}
              value={draft.specification}
              onChange={(e) => setDraft({ ...draft, specification: e.target.value })}
              placeholder="CPU / 内存 / 磁盘或外设规格参数"
            />
          </FormField>
          <FormField label="备注" htmlFor={`${formId}-remark`} className="sm:col-span-2">
            <Input
              id={`${formId}-remark`}
              value={draft.remark}
              onChange={(e) => setDraft({ ...draft, remark: e.target.value })}
              placeholder="采购合同号、存放工位或维保说明…"
            />
          </FormField>
        </fieldset>
        <FormActions saving={saveMutation.isPending} cancel={onClose} text={draft.id ? '保存修改' : '确认登记'} />
      </form>
    </AdminDialog>
  );
}
