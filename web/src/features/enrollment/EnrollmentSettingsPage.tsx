import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ENROLLMENT_IMAGE_ID_PATTERN,
  fetchEnrollmentImageBlob,
  issueEnrollmentToken,
  listEnrolledDevices,
  listEnrollmentAudits,
  listEnrollmentTokens,
  listProfileFields,
  revokeEnrolledDevice,
  revokeEnrollmentToken,
  saveProfileField,
  type ProfileFieldItem,
} from '../../api/enrollment';
import { getLocationOptions } from '../../api/operations';
import { flattenLocationChoices } from '../locations/data';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import { Button, Feedback, Input } from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';

const MAX_ALLOWED_LOCATIONS = 16;

const FIELD_TYPES: Array<{ value: ProfileFieldItem['fieldType']; label: string }> = [
  { value: 'short_text', label: '短文本' },
  { value: 'long_text', label: '长文本' },
  { value: 'richtext', label: '富文本' },
  { value: 'integer', label: '整数' },
  { value: 'decimal', label: '小数' },
  { value: 'single_select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'region', label: '省/市地区' },
  { value: 'image', label: '图片' },
];

const FIELD_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  FIELD_TYPES.map(({ value, label }) => [value, label]),
);

const BINDING_STATE_LABELS: Record<string, string> = {
  enrolled: '已绑定',
  conflict: '标识冲突',
  revoked: '已撤销',
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'token.issue': '签发登记码',
  'token.revoke': '撤销登记码',
  'schema.update': '更新登记字段',
  'image.stage': '上传登记图片',
  'device.enroll': '设备登记',
  'device.conflict': '设备冲突',
  'device.revoke': '撤销设备绑定',
  'device.rebind': '重新绑定设备',
  'profile.client_update': '设备更新资料',
  'profile.admin_update': '管理员更新资料',
};

const ACTOR_TYPE_LABELS: Record<string, string> = {
  admin: '管理员',
  device: '设备',
  token: '登记码',
};

function extractProfileImageIds(profileValues: Record<string, unknown> | undefined): string[] {
  if (!profileValues) return [];
  const ids: string[] = [];
  for (const val of Object.values(profileValues)) {
    if (typeof val === 'string' && ENROLLMENT_IMAGE_ID_PATTERN.test(val)) {
      ids.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && ENROLLMENT_IMAGE_ID_PATTERN.test(item)) {
          ids.push(item);
        }
      }
    }
  }
  return Array.from(new Set(ids));
}

export function EnrollmentSettingsPage() {
  const { session } = useSession();
  const access = useAccess();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();
  const canWriteTokens = access.can('/enrollment/tokens', 'POST');
  const canScopeLocations = canWriteTokens && access.can('/opsLocation/option') && access.can('/opsDevice/edit', 'POST');

  const [tab, setTab] = useState<'tokens' | 'fields' | 'devices' | 'audits'>('tokens');
  const [label, setLabel] = useState('');
  const [locationHint, setLocationHint] = useState('');
  const [allowedLocations, setAllowedLocations] = useState<{ id: number; label: string }[]>([]);
  const [locationSearch, setLocationSearch] = useState('');
  const [ttlMinutes, setTtlMinutes] = useState('30');
  const [issuedPlaintext, setIssuedPlaintext] = useState<string | null>(null);

  const [fieldKey, setFieldKey] = useState('');
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldType, setFieldType] = useState<ProfileFieldItem['fieldType']>('short_text');
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldConfigJson, setFieldConfigJson] = useState('{}');
  const [notice, setNotice] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<{
    deviceId: number;
    fileId: string;
    url: string | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    const activeUrl = imagePreview?.url;
    return () => {
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [imagePreview?.url]);

  async function openScopedImage(deviceId: number, fileId: string) {
    if (!token || !access.can('/enrollment/images/view')) return;
    setImagePreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return { deviceId, fileId, url: null, loading: true, error: null };
    });
    try {
      const blob = await fetchEnrollmentImageBlob(token, deviceId, fileId);
      const url = URL.createObjectURL(blob);
      setImagePreview({ deviceId, fileId, url, loading: false, error: null });
    } catch (err) {
      setImagePreview({
        deviceId,
        fileId,
        url: null,
        loading: false,
        error: err instanceof Error ? err.message : '无法加载图片，请稍后重试。',
      });
    }
  }

  const tokensQ = useQuery({
    queryKey: ['enrollment-tokens'],
    queryFn: ({ signal }) => listEnrollmentTokens(token, signal),
    enabled: Boolean(token),
  });
  const fieldsQ = useQuery({
    queryKey: ['enrollment-fields'],
    queryFn: ({ signal }) => listProfileFields(token, signal),
    enabled: Boolean(token),
  });
  const devicesQ = useQuery({
    queryKey: ['enrollment-devices'],
    queryFn: ({ signal }) => listEnrolledDevices(token, signal),
    enabled: Boolean(token),
  });
  const auditsQ = useQuery({
    queryKey: ['enrollment-audits'],
    queryFn: ({ signal }) => listEnrollmentAudits(token, signal),
    enabled: Boolean(token),
  });

  const choicesQ = useQuery({
    queryKey: ['enrollment-location-options', session?.id],
    queryFn: ({ signal }) => getLocationOptions(token, signal),
    enabled: Boolean(token && tab === 'tokens' && canScopeLocations),
  });
  const choices = canScopeLocations
    ? flattenLocationChoices(choicesQ.data?.list).map(({ item }) => ({ id: item.id, label: item.path || item.name }))
    : [];
  const chosenID = new Set(allowedLocations.map(({ id }) => id));
  const currentChoices = new Set(choices.map(({ id }) => id));
  const staleChoice = allowedLocations.length > 0 &&
    (!canScopeLocations || choicesQ.isError || allowedLocations.some(({ id }) => !currentChoices.has(id)));
  const queryText = locationSearch.trim().toLocaleLowerCase();
  const visibleChoices = choices.filter(({ id, label }) =>
    !chosenID.has(id) && (!queryText || label.toLocaleLowerCase().includes(queryText)));
  function chooseLocation(id: number) {
    const choice = choices.find((item) => item.id === id);
    if (canScopeLocations && choice) {
      setAllowedLocations((selected) => selected.length < MAX_ALLOWED_LOCATIONS &&
        !selected.some((item) => item.id === id) ? [...selected, choice] : selected);
    }
  }

  const issueMut = useMutation({
    mutationFn: () =>
      issueEnrollmentToken(token, {
        label: label.trim() || '设备登记码',
        locationHint: locationHint.trim(),
        ttlMinutes: Math.max(5, Number(ttlMinutes) || 30),
        ...(allowedLocations.length > 0 ? { allowedLocationIds: allowedLocations.map(({ id }) => id) } : {}),
      }),
    onSuccess: (res) => {
      setIssuedPlaintext(res.enrollmentToken);
      setLabel('');
      setLocationHint('');
      setAllowedLocations([]);
      setLocationSearch('');
      setNotice(`登记码 ${res.token.tokenId} 已签发。请立即复制下方内容并交给待接入设备，关闭页面后无法再次查看。`);
      void queryClient.invalidateQueries({ queryKey: ['enrollment-tokens'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
    onError: () => {
      if (canScopeLocations && allowedLocations.length > 0) void choicesQ.refetch();
    },
  });

  const revokeTokMut = useMutation({
    mutationFn: (tokenId: string) => revokeEnrollmentToken(token, tokenId, '管理员撤销'),
    onSuccess: () => {
      setNotice('登记码已撤销，无法再用于设备登记。');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-tokens'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
  });

  const saveFieldMut = useMutation({
    mutationFn: () =>
      saveProfileField(token, {
        fieldKey: fieldKey.trim(),
        label: fieldLabel.trim(),
        fieldType,
        required: fieldRequired,
        enabled: true,
        sort: ((fieldsQ.data?.list.length ?? 0) + 1) * 10,
        configJson: fieldConfigJson.trim() || '{}',
      }),
    onSuccess: () => {
      setFieldKey('');
      setFieldLabel('');
      setNotice('登记字段已保存，新接入设备将按更新后的模板填写。');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-fields'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
  });

  const revokeDevMut = useMutation({
    mutationFn: (deviceId: number) => revokeEnrolledDevice(token, deviceId, '管理员撤销设备绑定'),
    onSuccess: () => {
      setNotice('已撤销设备绑定。如需重新接入，请签发新的登记码。');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-devices'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
  });

  const canWriteFields = access.can('/enrollment/fields/save', 'POST');
  const canViewImages = access.can('/enrollment/images/view');

  return (
    <PageShell>
      <PageHeader
        title="设备注册信息"
        subtitle="签发设备登记码，配置登记字段，查看已登记设备与操作记录。"
      />
      <PageContent>
        <div className="mb-4 flex flex-wrap gap-2">
          {([
            ['tokens', '登记码签发'],
            ['fields', `登记字段（v${fieldsQ.data?.templateVersion ?? 1}）`],
            ['devices', `已登记设备（${devicesQ.data?.list.length ?? 0}）`],
            ['audits', '操作记录'],
          ] as const).map(([key, text]) => (
            <Button
              key={key}
              kind={tab === key ? 'primary' : 'secondary'}
              onClick={() => setTab(key)}
            >
              {text}
            </Button>
          ))}
        </div>

        {notice && (
          <div className="mb-4">
            <Feedback tone="info" title={notice} />
          </div>
        )}

        {issuedPlaintext && (
          <div className="mb-4 rounded-lg border border-[var(--accent)] bg-[var(--surface)] p-4">
            <div className="text-xs font-semibold text-[var(--ink)]">
              登记码已生成（仅显示一次，请立即复制并在客户端输入）
            </div>
            <code className="mt-1 block break-all rounded bg-[var(--bg)] p-2 text-xs">
              {issuedPlaintext}
            </code>
          </div>
        )}

        {tab === 'tokens' && (
          <div className="space-y-4">
            {canWriteTokens && (
              <div className="grid gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 md:grid-cols-4">
                <Input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="用途说明（如：华东机房新机接入）"
                />
                <Input
                  value={locationHint}
                  onChange={(e) => setLocationHint(e.target.value)}
                  placeholder="位置提示（选填，如：A区 01 机柜）"
                  aria-label="位置提示（选填）"
                />
                <Input
                  value={ttlMinutes}
                  onChange={(e) => setTtlMinutes(e.target.value)}
                  placeholder="有效期（分钟，默认 30）"
                />
                {(canScopeLocations || allowedLocations.length > 0) && (
                  <fieldset className="grid min-w-0 gap-2 border-0 md:col-span-4" disabled={issueMut.isPending}>
                    <legend className="mb-1 text-xs font-semibold">限定可选位置（选填）</legend>
                    <p className="text-xs text-muted-foreground">
                      仅允许设备选择已添加的位置，不含下级位置。留空时，设备登记仅填写文字备注。
                    </p>
                    {canScopeLocations && (
                      <div className="grid items-end gap-2 sm:grid-cols-2">
                        <Input value={locationSearch} onChange={(event) => setLocationSearch(event.target.value)}
                          aria-label="搜索位置" placeholder="搜索位置" />
                        <SingleSelect
                          id="enrollment-allowed-location"
                          label="添加位置"
                          placeholder={visibleChoices.length ? '选择位置' : choicesQ.isPending ? '正在加载位置…' : '暂无可选位置'}
                          value={null}
                          options={visibleChoices.map(({ id, label }) => ({ value: id, label }))}
                          onValueChange={chooseLocation}
                          disabled={issueMut.isPending || choicesQ.isError || visibleChoices.length === 0 || allowedLocations.length >= MAX_ALLOWED_LOCATIONS}
                        />
                      </div>
                    )}
                    {choicesQ.isError && canScopeLocations && (
                      <Feedback title="无法加载可选位置" retry={() => void choicesQ.refetch()}>
                        请点击重试；若无需限定位置，可直接签发登记码。
                      </Feedback>
                    )}
                    {!!allowedLocations.length && (
                      <ul aria-label="已选登记位置" className="flex flex-wrap gap-2">
                        {allowedLocations.map(({ id, label }) => (
                          <li key={id}>
                            <Button kind="secondary" aria-label={`移除允许的位置：${label}`}
                              onClick={() => setAllowedLocations((selected) => selected.filter((item) => item.id !== id))}>
                              {label} ×
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {allowedLocations.length === MAX_ALLOWED_LOCATIONS && <p className="text-xs">最多可选 16 个位置，如需替换请先移除已有项。</p>}
                    {staleChoice && (
                      <Feedback title="部分已选位置已失效">请刷新位置列表或移除失效项后再签发，系统不会自动更改范围。</Feedback>
                    )}
                  </fieldset>
                )}
                {issueMut.error && (
                  <div className="md:col-span-4">
                    <Feedback title="签发失败">{issueMut.error.message}</Feedback>
                  </div>
                )}
                <Button
                  kind="primary"
                  className="md:col-span-4 md:justify-self-end"
                  disabled={issueMut.isPending || staleChoice || (allowedLocations.length > 0 && choicesQ.isFetching)}
                  onClick={() => {
                    if (!staleChoice) {
                      setIssuedPlaintext(null);
                      issueMut.mutate();
                    }
                  }}
                >
                  {issueMut.isPending ? '正在签发…' : '签发登记码'}
                </Button>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                    <th className="p-3">编号</th>
                    <th className="p-3">用途说明</th>
                    <th className="p-3">签发人</th>
                    <th className="p-3">状态</th>
                    <th className="p-3">过期时间</th>
                    <th className="p-3">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(tokensQ.data?.list ?? []).map((item) => {
                    const state = item.revokedAt
                      ? '已撤销'
                      : item.usedAt
                        ? `已使用（设备 #${item.usedByDeviceId}）`
                        : '未使用';
                    return (
                      <tr key={item.tokenId} className="border-b border-[var(--line)]">
                        <td className="p-3 font-mono text-xs">{item.tokenId}</td>
                        <td className="p-3">{item.label || '-'}</td>
                        <td className="p-3">{item.createdByUsername}</td>
                        <td className="p-3">{state}</td>
                        <td className="p-3 text-xs text-[var(--muted)]">{item.expiresAt}</td>
                        <td className="p-3">
                          {canWriteTokens && !item.usedAt && !item.revokedAt && (
                            <Button
                              kind="secondary"
                              onClick={() => revokeTokMut.mutate(item.tokenId)}
                            >
                              撤销
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(tokensQ.data?.list.length ?? 0) === 0 && (
                    <tr>
                      <td className="p-4 text-center text-xs text-[var(--muted)]" colSpan={6}>
                        {canWriteTokens ? '暂无登记码。填写上方信息即可签发。' : '暂无登记码，请联系有权限的管理员签发。'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'fields' && (
          <div className="space-y-4">
            {canWriteFields && (
              <div className="grid gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 md:grid-cols-3">
                <Input
                  value={fieldKey}
                  onChange={(e) => setFieldKey(e.target.value)}
                  placeholder="字段标识（如 asset_code）"
                />
                <Input
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder="显示名称（如 资产编号）"
                />
                <SingleSelect
                  id="enrollment-field-type"
                  label="字段类型"
                  value={fieldType}
                  options={FIELD_TYPES}
                  onValueChange={setFieldType}
                />
                <Input
                  value={fieldConfigJson}
                  onChange={(e) => setFieldConfigJson(e.target.value)}
                  placeholder='规则设置（选填，如 {"minValue":1,"maxValue":42}）'
                />
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fieldRequired}
                    onChange={(e) => setFieldRequired(e.target.checked)}
                  />
                  登记时必填
                </label>
                <Button
                  kind="primary"
                  disabled={saveFieldMut.isPending}
                  onClick={() => saveFieldMut.mutate()}
                >
                  {saveFieldMut.isPending ? '正在保存…' : '保存字段'}
                </Button>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                    <th className="p-3">字段标识</th>
                    <th className="p-3">显示名称</th>
                    <th className="p-3">类型</th>
                    <th className="p-3">必填</th>
                    <th className="p-3">状态</th>
                    <th className="p-3">版本</th>
                  </tr>
                </thead>
                <tbody>
                  {(fieldsQ.data?.list ?? []).map((f) => (
                    <tr key={f.fieldKey} className="border-b border-[var(--line)]">
                      <td className="p-3 font-mono text-xs">{f.fieldKey}</td>
                      <td className="p-3">{f.label}</td>
                      <td className="p-3 text-xs">{FIELD_TYPE_LABELS[f.fieldType] ?? f.fieldType}</td>
                      <td className="p-3">{f.required ? '是' : '否'}</td>
                      <td className="p-3">{f.enabled ? '已启用' : '已停用（保留历史记录）'}</td>
                      <td className="p-3 text-xs">v{f.templateVersion ?? 1}</td>
                    </tr>
                  ))}
                  {(fieldsQ.data?.list.length ?? 0) === 0 && (
                    <tr>
                      <td className="p-4 text-center text-xs text-[var(--muted)]" colSpan={6}>
                        {canWriteFields ? '暂无登记字段。填写上方表单可新增设备登记时需填写的项目。' : '暂无登记字段。'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'devices' && (
          <div className="space-y-4">
            {imagePreview && (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-[var(--ink)]">
                    设备 #{imagePreview.deviceId} 登记图片
                  </div>
                  <Button
                    kind="quiet"
                    onClick={() => {
                      if (imagePreview.url) URL.revokeObjectURL(imagePreview.url);
                      setImagePreview(null);
                    }}
                  >
                    关闭
                  </Button>
                </div>
                {imagePreview.loading ? (
                  <Feedback tone="info" title="正在加载图片…" />
                ) : imagePreview.error ? (
                  <Feedback tone="warning" title="图片加载失败">
                    {imagePreview.error}
                  </Feedback>
                ) : imagePreview.url ? (
                  <img
                    src={imagePreview.url}
                    alt={`设备 #${imagePreview.deviceId} 登记图片`}
                    className="max-h-72 rounded border border-[var(--line)] object-contain"
                  />
                ) : null}
              </div>
            )}
            <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                    <th className="p-3">设备</th>
                    <th className="p-3">安装标识</th>
                    <th className="p-3">客户端版本</th>
                    <th className="p-3">绑定状态</th>
                    <th className="p-3">在线状态</th>
                    <th className="p-3">登记图片</th>
                    <th className="p-3">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(devicesQ.data?.list ?? []).map((d) => {
                    const imageIds = extractProfileImageIds(d.profileValues);
                    return (
                      <tr key={d.deviceId} className="border-b border-[var(--line)]">
                        <td className="p-3">
                          #{d.deviceId} · {d.deviceName}
                        </td>
                        <td className="p-3 font-mono text-xs">{d.deviceUuid}</td>
                        <td className="p-3 text-xs">
                          {d.clientCore || '-'} / {d.clientGui || '-'}
                        </td>
                        <td className="p-3">{BINDING_STATE_LABELS[d.bindingState] ?? d.bindingState}</td>
                        <td className="p-3">{d.online ? '在线' : '离线'}</td>
                        <td className="p-3">
                          {imageIds.length === 0 ? (
                            <span className="text-xs text-[var(--muted)]">—</span>
                          ) : canViewImages ? (
                            <div className="flex flex-wrap gap-1.5">
                              {imageIds.map((fid, idx) => (
                                <Button
                                  key={fid}
                                  kind="secondary"
                                  onClick={() => void openScopedImage(d.deviceId, fid)}
                                >
                                  查看图片 {idx + 1}
                                </Button>
                              ))}
                            </div>
                          ) : (
                            <span className="text-xs text-[var(--muted)]">无查看权限</span>
                          )}
                        </td>
                        <td className="p-3">
                          {d.bindingState !== 'revoked' && access.can('/enrollment/devices/revoke', 'POST') && (
                            <Button kind="secondary" onClick={() => revokeDevMut.mutate(d.deviceId)}>
                              撤销绑定
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(devicesQ.data?.list.length ?? 0) === 0 && (
                    <tr>
                      <td className="p-4 text-center text-xs text-[var(--muted)]" colSpan={7}>
                        暂无已登记设备。请先签发登记码，再在客户端完成接入。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'audits' && (
          <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                  <th className="p-3">时间</th>
                  <th className="p-3">操作</th>
                  <th className="p-3">操作者</th>
                  <th className="p-3">详情</th>
                </tr>
              </thead>
              <tbody>
                {(auditsQ.data?.list ?? []).map((a) => (
                  <tr key={a.id} className="border-b border-[var(--line)]">
                    <td className="p-3 text-xs text-[var(--muted)]">{a.createdAt}</td>
                    <td className="p-3 font-mono text-xs">{AUDIT_ACTION_LABELS[a.action] ?? a.action}</td>
                    <td className="p-3 text-xs">
                      {ACTOR_TYPE_LABELS[a.actorType] ?? a.actorType} · {a.actorId}
                    </td>
                    <td className="p-3 text-xs">{a.summary}</td>
                  </tr>
                ))}
                {(auditsQ.data?.list.length ?? 0) === 0 && (
                  <tr>
                    <td className="p-4 text-center text-xs text-[var(--muted)]" colSpan={4}>
                      暂无操作记录。签发登记码、修改字段或设备接入后将自动记录。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </PageContent>
    </PageShell>
  );
}
