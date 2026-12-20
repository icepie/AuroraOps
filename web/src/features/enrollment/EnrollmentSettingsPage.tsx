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
  { value: 'richtext', label: '富文本（服务端清洗）' },
  { value: 'integer', label: '整数（范围）' },
  { value: 'decimal', label: '小数（范围）' },
  { value: 'single_select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'region', label: '省/市级联' },
  { value: 'image', label: '图片（单/多张）' },
];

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
        error: err instanceof Error ? err.message : '无法加载受保护图片。',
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
        label: label.trim() || '设备接入令牌',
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
      setNotice(`已签发一次性登记令牌 ${res.token.tokenId}，请妥善复制（仅展示一次）。`);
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
      setNotice('已撤销登记令牌。');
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
      setNotice('已保存登记字段定义并递增模板版本。');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-fields'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
  });

  const revokeDevMut = useMutation({
    mutationFn: (deviceId: number) => revokeEnrolledDevice(token, deviceId, '管理员撤销纳管凭据'),
    onSuccess: () => {
      setNotice('已撤销该设备的纳管绑定凭据。');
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
        subtitle="管理一次性 HTTPS 登记令牌、动态注册字段模板、已登记设备冲突/撤销与审计记录。"
      />
      <PageContent>
        <div className="mb-4 flex flex-wrap gap-2">
          {([
            ['tokens', '一次性登记令牌'],
            ['fields', `注册字段模板（v${fieldsQ.data?.templateVersion ?? 1}）`],
            ['devices', `已登记设备（${devicesQ.data?.list.length ?? 0}）`],
            ['audits', '登记与变更审计'],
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
              一次性登记令牌（仅显示一次，关闭后不可找回）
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
                  placeholder="令牌说明（如：麒麟机房首台测试）"
                />
                <Input
                  value={locationHint}
                  onChange={(e) => setLocationHint(e.target.value)}
                  placeholder="位置文字提示（可选）"
                  aria-label="位置文字提示（可选）"
                />
                <Input
                  value={ttlMinutes}
                  onChange={(e) => setTtlMinutes(e.target.value)}
                  placeholder="有效期（分钟）"
                />
                {(canScopeLocations || allowedLocations.length > 0) && (
                  <fieldset className="grid min-w-0 gap-2 border-0 md:col-span-4" disabled={issueMut.isPending}>
                    <legend className="mb-1 text-xs font-semibold">允许选择的位置（选填）</legend>
                    <p className="text-xs text-muted-foreground">
                      仅开放明确选中的节点，不含子节点。未添加则只能填写位置文字备注，不绑定位置树。
                    </p>
                    {canScopeLocations && (
                      <div className="grid items-end gap-2 sm:grid-cols-2">
                        <Input value={locationSearch} onChange={(event) => setLocationSearch(event.target.value)}
                          aria-label="搜索位置路径" placeholder="搜索位置路径" />
                        <SingleSelect
                          id="enrollment-allowed-location"
                          label="添加允许的位置"
                          placeholder={visibleChoices.length ? '选择位置节点' : choicesQ.isPending ? '正在读取位置…' : '无可选位置'}
                          value={null}
                          options={visibleChoices.map(({ id, label }) => ({ value: id, label }))}
                          onValueChange={chooseLocation}
                          disabled={issueMut.isPending || choicesQ.isError || visibleChoices.length === 0 || allowedLocations.length >= MAX_ALLOWED_LOCATIONS}
                        />
                      </div>
                    )}
                    {choicesQ.isError && canScopeLocations && (
                      <Feedback title="未能读取可授权的位置" retry={() => void choicesQ.refetch()}>
                        请重试。未选择位置时仍可签发不绑定位置的登记码。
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
                    {allowedLocations.length === MAX_ALLOWED_LOCATIONS && <p className="text-xs">已达到 16 个位置上限。</p>}
                    {staleChoice && (
                      <Feedback title="所选位置不再可授权">请重新读取位置或明确移除不可用选项后再提交；不会自动签发不同范围。</Feedback>
                    )}
                  </fieldset>
                )}
                {issueMut.error && (
                  <div className="md:col-span-4">
                    <Feedback title="登记码签发失败">{issueMut.error.message}</Feedback>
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
                  签发一次性令牌
                </Button>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                    <th className="p-3">Token ID</th>
                    <th className="p-3">说明</th>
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
                        ? `已使用 (#${item.usedByDeviceId})`
                        : '可用';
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
                        暂无一次性登记令牌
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
                  placeholder="稳定字段 ID（如 asset_code）"
                />
                <Input
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder="字段显示名（如 资产编号）"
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
                  placeholder='配置 JSON（如 {"minValue":1,"maxValue":42}）'
                />
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fieldRequired}
                    onChange={(e) => setFieldRequired(e.target.checked)}
                  />
                  设为必填字段
                </label>
                <Button
                  kind="primary"
                  disabled={saveFieldMut.isPending}
                  onClick={() => saveFieldMut.mutate()}
                >
                  保存字段定义
                </Button>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)]">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] text-xs text-[var(--muted)]">
                    <th className="p-3">字段 ID</th>
                    <th className="p-3">名称</th>
                    <th className="p-3">类型</th>
                    <th className="p-3">必填</th>
                    <th className="p-3">启用</th>
                    <th className="p-3">版本</th>
                  </tr>
                </thead>
                <tbody>
                  {(fieldsQ.data?.list ?? []).map((f) => (
                    <tr key={f.fieldKey} className="border-b border-[var(--line)]">
                      <td className="p-3 font-mono text-xs">{f.fieldKey}</td>
                      <td className="p-3">{f.label}</td>
                      <td className="p-3 text-xs">{f.fieldType}</td>
                      <td className="p-3">{f.required ? '是' : '否'}</td>
                      <td className="p-3">{f.enabled ? '启用' : '已停用（保留历史值）'}</td>
                      <td className="p-3 text-xs">v{f.templateVersion ?? 1}</td>
                    </tr>
                  ))}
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
                    设备 #{imagePreview.deviceId} 登记图片（{imagePreview.fileId}，按授权头只读读取）
                  </div>
                  <Button
                    kind="quiet"
                    onClick={() => {
                      if (imagePreview.url) URL.revokeObjectURL(imagePreview.url);
                      setImagePreview(null);
                    }}
                  >
                    关闭预览
                  </Button>
                </div>
                {imagePreview.loading ? (
                  <Feedback tone="info" title="正在按权限读取图片…" />
                ) : imagePreview.error ? (
                  <Feedback tone="warning" title="无法显示图片">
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
                    <th className="p-3">设备 ID / 名称</th>
                    <th className="p-3">安装 UUIDv4（非凭据）</th>
                    <th className="p-3">核心 / GUI</th>
                    <th className="p-3">登记状态</th>
                    <th className="p-3">管理连接</th>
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
                        <td className="p-3">{d.bindingState}</td>
                        <td className="p-3">{d.online ? '在线' : '未连接'}</td>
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
                            <span className="text-xs text-[var(--muted)]">无图片查看权限</span>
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
                  <th className="p-3">动作</th>
                  <th className="p-3">主体</th>
                  <th className="p-3">摘要</th>
                </tr>
              </thead>
              <tbody>
                {(auditsQ.data?.list ?? []).map((a) => (
                  <tr key={a.id} className="border-b border-[var(--line)]">
                    <td className="p-3 text-xs text-[var(--muted)]">{a.createdAt}</td>
                    <td className="p-3 font-mono text-xs">{a.action}</td>
                    <td className="p-3 text-xs">
                      {a.actorType}:{a.actorId}
                    </td>
                    <td className="p-3 text-xs">{a.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PageContent>
    </PageShell>
  );
}
