import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ENROLLMENT_IMAGE_ID_PATTERN,
  fetchEnrollmentImageBlob,
  getAccessPassword,
  listEnrolledDevices,
  listEnrollmentAudits,
  listProfileFields,
  revokeEnrolledDevice,
  saveAccessPassword,
  saveProfileField,
  type EnrolledDeviceItem,
  type EnrollmentAuditItem,
  type ProfileFieldItem,
} from '../../api/enrollment';
import { getLocationOptions } from '../../api/operations';
import { flattenLocationChoices } from '../locations/data';
import {
  DataTable,
  FormField,
  PageContent,
  PageHeader,
  PageShell,
  SingleSelect,
  type DataTableColumn,
} from '../../components/patterns';
import {
  AlertBanner,
  appToast,
  Icon,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Feedback,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';

const MAX_ALLOWED_LOCATIONS = 16;
const MIN_ACCESS_PASSWORD_LENGTH = 6;
const MAX_ACCESS_PASSWORD_LENGTH = 20;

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

const BINDING_STATE_META: Record<
  string,
  { label: string; tone: 'positive' | 'warning' | 'destructive' | 'neutral' }
> = {
  enrolled: { label: '已绑定', tone: 'positive' },
  conflict: { label: '标识冲突', tone: 'warning' },
  revoked: { label: '已撤销', tone: 'neutral' },
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'access_password.update': '更新接入密码',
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
  token: '接入凭据',
};

function generateAccessPassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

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
  const canWriteAccessPassword =
    access.can('/enrollment/access-password', 'POST') || access.can('/enrollment/tokens', 'POST');
  const canScopeLocations =
    canWriteAccessPassword &&
    access.can('/opsLocation/option') &&
    access.can('/opsDevice/edit', 'POST');
  const canWriteFields = access.can('/enrollment/fields/save', 'POST');
  const canViewImages = access.can('/enrollment/images/view');
  const canRevokeDevices = access.can('/enrollment/devices/revoke', 'POST');

  const [tab, setTab] = useState<'access' | 'fields' | 'devices' | 'audits'>('access');
  const [accessEnabled, setAccessEnabled] = useState(true);
  const [accessPassword, setAccessPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [locationHint, setLocationHint] = useState('');
  const [allowedLocations, setAllowedLocations] = useState<{ id: number; label: string }[]>([]);
  const [locationSearch, setLocationSearch] = useState('');
  const [accessDirty, setAccessDirty] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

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
    if (!token || !canViewImages) return;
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

  const accessQ = useQuery({
    queryKey: ['enrollment-access-password'],
    queryFn: ({ signal }) => getAccessPassword(token, signal),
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
    enabled: Boolean(token && tab === 'access' && canScopeLocations),
  });
  const choices = useMemo(
    () =>
      canScopeLocations
        ? flattenLocationChoices(choicesQ.data?.list).map(({ item }) => ({
            id: item.id,
            label: item.path || item.name,
          }))
        : [],
    [canScopeLocations, choicesQ.data?.list],
  );

  useEffect(() => {
    if (!accessQ.data || accessDirty) return;
    setAccessEnabled(accessQ.data.configured ? accessQ.data.enabled : true);
    setLocationHint(accessQ.data.locationHint ?? '');
    if (accessQ.data.allowedLocationIds?.length && choices.length > 0) {
      const byId = new Map(choices.map((c) => [c.id, c]));
      setAllowedLocations(
        accessQ.data.allowedLocationIds
          .map((id) => byId.get(id) ?? { id, label: `位置 #${id}` })
          .slice(0, MAX_ALLOWED_LOCATIONS),
      );
    } else if (!accessQ.data.allowedLocationIds?.length) {
      setAllowedLocations([]);
    }
  }, [accessQ.data, accessDirty, choices]);

  const chosenID = new Set(allowedLocations.map(({ id }) => id));
  const currentChoices = new Set(choices.map(({ id }) => id));
  const staleChoice =
    allowedLocations.length > 0 &&
    (!canScopeLocations ||
      choicesQ.isError ||
      (choices.length > 0 && allowedLocations.some(({ id }) => !currentChoices.has(id))));
  const queryText = locationSearch.trim().toLocaleLowerCase();
  const visibleChoices = choices.filter(
    ({ id, label: itemLabel }) =>
      !chosenID.has(id) && (!queryText || itemLabel.toLocaleLowerCase().includes(queryText)),
  );

  function chooseLocation(id: number) {
    const choice = choices.find((item) => item.id === id);
    if (canScopeLocations && choice) {
      setAccessDirty(true);
      setAllowedLocations((selected) =>
        selected.length < MAX_ALLOWED_LOCATIONS && !selected.some((item) => item.id === id)
          ? [...selected, choice]
          : selected,
      );
    }
  }

  const saveAccessMut = useMutation({
    mutationFn: () =>
      saveAccessPassword(token, {
        enabled: accessEnabled,
        ...(accessPassword ? { password: accessPassword } : {}),
        locationHint: locationHint.trim(),
        allowedLocationIds: allowedLocations.map(({ id }) => id),
      }),
    onSuccess: (res) => {
      setAccessPassword('');
      setAccessDirty(false);
      setPasswordError(null);
      const msg = res.enabled
        ? '设备接入密码已开启，客户端首次注册时需输入接入密码。'
        : '设备接入密码已关闭，新终端可直接免密注册接入。';
      setNotice(msg);
      appToast.success(res.enabled ? '已开启接入密码' : '已切换为免密接入');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-access-password'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存设备接入配置失败');
      if (canScopeLocations && allowedLocations.length > 0) void choicesQ.refetch();
    },
  });

  function handleSaveAccessPassword() {
    setPasswordError(null);
    const configured = Boolean(accessQ.data?.configured);
    if (accessPassword !== '') {
      if (accessPassword !== accessPassword.trim()) {
        setPasswordError('设备接入密码首尾不能包含空白字符。');
        return;
      }
      const len = Array.from(accessPassword).length;
      if (len < MIN_ACCESS_PASSWORD_LENGTH || len > MAX_ACCESS_PASSWORD_LENGTH) {
        setPasswordError(`设备接入密码长度需为 ${MIN_ACCESS_PASSWORD_LENGTH} 至 ${MAX_ACCESS_PASSWORD_LENGTH} 位。`);
        return;
      }
    } else if (accessEnabled && !configured) {
      setPasswordError(`请设置 ${MIN_ACCESS_PASSWORD_LENGTH} 至 ${MAX_ACCESS_PASSWORD_LENGTH} 位设备接入密码。`);
      return;
    }
    if (!staleChoice) {
      saveAccessMut.mutate();
    }
  }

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
      appToast.success('登记字段已保存');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-fields'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存登记字段失败');
    },
  });

  const revokeDevMut = useMutation({
    mutationFn: (deviceId: number) =>
      revokeEnrolledDevice(token, deviceId, '管理员撤销设备绑定'),
    onSuccess: () => {
      setNotice('已撤销设备绑定。如需重新接入，请让终端使用当前接入密码重新注册。');
      appToast.success('已撤销设备绑定');
      void queryClient.invalidateQueries({ queryKey: ['enrollment-devices'] });
      void queryClient.invalidateQueries({ queryKey: ['enrollment-audits'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '撤销设备绑定失败');
    },
  });

  const fieldColumns = useMemo<DataTableColumn<ProfileFieldItem>[]>(
    () => [
      {
        id: 'fieldKey',
        accessorKey: 'fieldKey',
        header: '字段标识',
        enableHiding: false,
        meta: { label: '字段标识', mono: true },
        cell: ({ row }) => (
          <code className="font-mono text-xs text-foreground">{row.original.fieldKey}</code>
        ),
      },
      {
        id: 'label',
        accessorKey: 'label',
        header: '显示名称',
        meta: { label: '显示名称' },
        cell: ({ row }) => (
          <span className="font-medium text-foreground">{row.original.label}</span>
        ),
      },
      {
        id: 'fieldType',
        accessorKey: 'fieldType',
        header: '类型',
        meta: { label: '类型' },
        cell: ({ row }) => (
          <Badge pill tone="neutral">
            {FIELD_TYPE_LABELS[row.original.fieldType] ?? row.original.fieldType}
          </Badge>
        ),
      },
      {
        id: 'required',
        accessorKey: 'required',
        header: '必填',
        meta: { label: '必填' },
        cell: ({ row }) => (
          <Badge pill tone={row.original.required ? 'warning' : 'neutral'}>
            {row.original.required ? '是' : '否'}
          </Badge>
        ),
      },
      {
        id: 'enabled',
        accessorKey: 'enabled',
        header: '状态',
        meta: { label: '状态' },
        cell: ({ row }) => (
          <Badge pill dot tone={row.original.enabled ? 'positive' : 'neutral'}>
            {row.original.enabled ? '已启用' : '已停用'}
          </Badge>
        ),
      },
      {
        id: 'templateVersion',
        accessorFn: (item) => item.templateVersion ?? 1,
        header: '版本',
        meta: { label: '版本', tabular: true },
        cell: ({ row }) => (
          <span className="text-xs tabular-nums text-muted-foreground">
            v{row.original.templateVersion ?? 1}
          </span>
        ),
      },
    ],
    [],
  );

  const deviceColumns = useMemo<DataTableColumn<EnrolledDeviceItem>[]>(
    () => [
      {
        id: 'deviceName',
        accessorFn: (item) => `#${item.deviceId} ${item.deviceName}`,
        header: '设备',
        enableHiding: false,
        meta: { label: '设备' },
        cell: ({ row }) => (
          <span className="font-medium text-foreground">
            #{row.original.deviceId} · {row.original.deviceName}
          </span>
        ),
      },
      {
        id: 'deviceUuid',
        accessorKey: 'deviceUuid',
        header: '安装标识',
        meta: { label: '安装标识', mono: true },
        cell: ({ row }) => (
          <code className="font-mono text-xs text-muted-foreground">
            {row.original.deviceUuid}
          </code>
        ),
      },
      {
        id: 'clientVersion',
        accessorFn: (item) => `${item.clientCore || '-'} / ${item.clientGui || '-'}`,
        header: '客户端版本',
        meta: { label: '客户端版本' },
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            {row.original.clientCore || '-'} / {row.original.clientGui || '-'}
          </span>
        ),
      },
      {
        id: 'bindingState',
        accessorKey: 'bindingState',
        header: '绑定状态',
        meta: { label: '绑定状态' },
        cell: ({ row }) => {
          const meta = BINDING_STATE_META[row.original.bindingState] ?? {
            label: row.original.bindingState,
            tone: 'neutral' as const,
          };
          return (
            <Badge pill tone={meta.tone}>
              {meta.label}
            </Badge>
          );
        },
      },
      {
        id: 'online',
        accessorKey: 'online',
        header: '在线状态',
        meta: { label: '在线状态' },
        cell: ({ row }) => (
          <Badge pill dot tone={row.original.online ? 'positive' : 'neutral'}>
            {row.original.online ? '在线' : '离线'}
          </Badge>
        ),
      },
      {
        id: 'images',
        header: '登记图片',
        enableSorting: false,
        meta: { label: '登记图片', excludeFromExport: true },
        cell: ({ row }) => {
          const d = row.original;
          const imageIds = extractProfileImageIds(d.profileValues);
          if (imageIds.length === 0) {
            return <span className="text-xs text-subtle-foreground">—</span>;
          }
          if (!canViewImages) {
            return <span className="text-xs text-muted-foreground">无查看权限</span>;
          }
          return (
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
          );
        },
      },
      {
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const d = row.original;
          if (d.bindingState === 'revoked' || !canRevokeDevices) {
            return <span className="text-xs text-subtle-foreground">—</span>;
          }
          return (
            <Button
              kind="quiet"
              disabled={revokeDevMut.isPending}
              onClick={() => revokeDevMut.mutate(d.deviceId)}
            >
              撤销绑定
            </Button>
          );
        },
      },
    ],
    [canRevokeDevices, canViewImages, revokeDevMut],
  );

  const auditColumns = useMemo<DataTableColumn<EnrollmentAuditItem>[]>(
    () => [
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: '时间',
        enableHiding: false,
        meta: { label: '时间', tabular: true },
        cell: ({ row }) => (
          <span className="text-xs tabular-nums text-muted-foreground">
            {row.original.createdAt}
          </span>
        ),
      },
      {
        id: 'action',
        accessorKey: 'action',
        header: '操作',
        meta: { label: '操作' },
        cell: ({ row }) => (
          <Badge pill tone="neutral">
            {AUDIT_ACTION_LABELS[row.original.action] ?? row.original.action}
          </Badge>
        ),
      },
      {
        id: 'actor',
        accessorFn: (item) =>
          `${ACTOR_TYPE_LABELS[item.actorType] ?? item.actorType} · ${item.actorId}`,
        header: '操作者',
        meta: { label: '操作者' },
        cell: ({ row }) => (
          <span className="text-xs text-foreground">
            {ACTOR_TYPE_LABELS[row.original.actorType] ?? row.original.actorType} ·{' '}
            {row.original.actorId}
          </span>
        ),
      },
      {
        id: 'summary',
        accessorKey: 'summary',
        header: '详情',
        meta: { label: '详情' },
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">{row.original.summary}</span>
        ),
      },
    ],
    [],
  );

  const accessConfigured = Boolean(accessQ.data?.configured);
  const accessBadge = accessQ.data?.enabled
    ? { label: '密码保护已开启', tone: 'positive' as const }
    : { label: '免密接入', tone: 'info' as const };

  return (
    <PageShell>
      <PageHeader
        title="设备注册信息"
        subtitle="配置设备接入密码与登记字段，管理已登记终端及操作记录。"
      />
      <PageContent>
        <Tabs
          value={tab}
          onValueChange={(next) =>
            setTab(next as 'access' | 'fields' | 'devices' | 'audits')
          }
          variant="segmented"
          className="space-y-4"
        >
          <TabsList aria-label="设备注册功能分区">
            <TabsTrigger value="access">接入密码设置</TabsTrigger>
            <TabsTrigger value="fields">
              登记字段（v{fieldsQ.data?.templateVersion ?? 1}）
            </TabsTrigger>
            <TabsTrigger value="devices">
              已登记设备（{devicesQ.data?.list.length ?? 0}）
            </TabsTrigger>
            <TabsTrigger value="audits">操作记录</TabsTrigger>
          </TabsList>

          {notice && <AlertBanner tone="info">{notice}</AlertBanner>}

          <TabsContent value="access" className="space-y-4">
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
                <div className="space-y-1">
                  <CardTitle>设备接入密码</CardTitle>
                  <CardDescription>
                    开启后，新终端首次连接服务端时需输入 6 至 20 位设备接入密码；关闭后，新终端可直接免密注册接入。
                  </CardDescription>
                </div>
                <Badge pill dot tone={accessBadge.tone}>
                  {accessBadge.label}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4">
                {accessQ.error && (
                  <Feedback title="无法加载接入密码状态" retry={() => void accessQ.refetch()}>
                    请稍后重试。
                  </Feedback>
                )}

                <div className="grid gap-3 md:grid-cols-2">
                  <FormField
                    label="设备接入密码（6–20 位）"
                    htmlFor="enrollment-access-password"
                    required={!accessConfigured}
                    error={passwordError ?? undefined}
                    hint={
                      accessConfigured
                        ? '密码已安全加密保存。留空表示保持当前密码不变，输入新密码保存后立即替换。'
                        : '请输入 6 至 20 位字母、数字或常用符号，首尾不含空格。'
                    }
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        id="enrollment-access-password"
                        type={showPassword ? 'text' : 'password'}
                        minLength={MIN_ACCESS_PASSWORD_LENGTH}
                        maxLength={MAX_ACCESS_PASSWORD_LENGTH}
                        autoComplete="new-password"
                        disabled={!canWriteAccessPassword || saveAccessMut.isPending}
                        value={accessPassword}
                        onChange={(e) => {
                          setAccessDirty(true);
                          setPasswordError(null);
                          setAccessPassword(e.target.value);
                        }}
                        placeholder={
                          accessConfigured
                            ? '留空保持原密码，或输入 6–20 位新密码'
                            : '请输入 6–20 位设备接入密码'
                        }
                      />
                      <Button
                        kind="secondary"
                        size="icon"
                        type="button"
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                        aria-pressed={showPassword}
                        title={showPassword ? '隐藏密码' : '显示密码'}
                        disabled={!canWriteAccessPassword}
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        <Icon name={showPassword ? 'eyeOff' : 'eye'} size={15} />
                      </Button>
                      <Button
                        kind="secondary"
                        type="button"
                        disabled={!canWriteAccessPassword || saveAccessMut.isPending}
                        onClick={() => {
                          const next = generateAccessPassword(12);
                          setAccessDirty(true);
                          setPasswordError(null);
                          setAccessPassword(next);
                          setShowPassword(true);
                        }}
                      >
                        随机生成
                      </Button>
                      {accessPassword && (
                        <Button
                          kind="quiet"
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(accessPassword).then(() => {
                              appToast.success('已复制接入密码');
                            });
                          }}
                        >
                          复制
                        </Button>
                      )}
                    </div>
                  </FormField>

                  <FormField
                    label="位置提示（选填）"
                    htmlFor="enrollment-location-hint"
                    hint="将在客户端登记界面作为填写参考显示。"
                  >
                    <Input
                      id="enrollment-location-hint"
                      disabled={!canWriteAccessPassword || saveAccessMut.isPending}
                      value={locationHint}
                      onChange={(e) => {
                        setAccessDirty(true);
                        setLocationHint(e.target.value);
                      }}
                      placeholder="如：华东机房 A 区"
                      aria-label="位置提示（选填）"
                    />
                  </FormField>
                </div>

                <label
                  htmlFor="enrollment-access-enabled"
                  className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
                >
                  <Checkbox
                    id="enrollment-access-enabled"
                    checked={accessEnabled}
                    disabled={!canWriteAccessPassword || saveAccessMut.isPending}
                    onCheckedChange={(checked) => {
                      setAccessDirty(true);
                      setAccessEnabled(checked);
                    }}
                  />
                  <span>启用设备接入密码（开启后新终端须凭密码注册，关闭则允许免密直接注册）</span>
                </label>

                {(canScopeLocations || allowedLocations.length > 0) && (
                  <fieldset
                    className="grid min-w-0 gap-3 border-0 border-t border-border-seam pt-4"
                    disabled={!canWriteAccessPassword || saveAccessMut.isPending}
                  >
                    <div className="space-y-1">
                      <legend className="text-xs font-medium text-foreground">
                        限定可选位置（选填）
                      </legend>
                      <p className="text-xs text-muted-foreground">
                        仅允许新接入终端选择已添加的位置，不含下级位置。留空时，终端仅填写文字位置备注。
                      </p>
                    </div>
                    {canScopeLocations && (
                      <div className="grid items-end gap-3 sm:grid-cols-2">
                        <FormField label="搜索位置" htmlFor="enrollment-location-search">
                          <Input
                            id="enrollment-location-search"
                            value={locationSearch}
                            onChange={(event) => setLocationSearch(event.target.value)}
                            aria-label="搜索位置"
                            placeholder="按位置名称或路径筛选"
                          />
                        </FormField>
                        <SingleSelect
                          id="enrollment-allowed-location"
                          label="添加位置"
                          placeholder={
                            visibleChoices.length
                              ? '选择位置'
                              : choicesQ.isPending
                                ? '正在加载位置…'
                                : '暂无可选位置'
                          }
                          value={null}
                          options={visibleChoices.map(({ id, label: optLabel }) => ({
                            value: id,
                            label: optLabel,
                          }))}
                          onValueChange={chooseLocation}
                          disabled={
                            saveAccessMut.isPending ||
                            choicesQ.isError ||
                            visibleChoices.length === 0 ||
                            allowedLocations.length >= MAX_ALLOWED_LOCATIONS
                          }
                        />
                      </div>
                    )}
                    {choicesQ.isError && canScopeLocations && (
                      <Feedback title="无法加载可选位置" retry={() => void choicesQ.refetch()}>
                        请点击重试；若无需限定位置，可直接保存接入密码。
                      </Feedback>
                    )}
                    {!!allowedLocations.length && (
                      <ul aria-label="已选登记位置" className="flex flex-wrap gap-2">
                        {allowedLocations.map(({ id, label: chipLabel }) => (
                          <li key={id}>
                            <Button
                              kind="secondary"
                              aria-label={`移除允许的位置：${chipLabel}`}
                              onClick={() => {
                                setAccessDirty(true);
                                setAllowedLocations((selected) =>
                                  selected.filter((item) => item.id !== id),
                                );
                              }}
                            >
                              {chipLabel} ×
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {allowedLocations.length === MAX_ALLOWED_LOCATIONS && (
                      <p className="text-xs text-muted-foreground">
                        最多可选 16 个位置，如需替换请先移除已有项。
                      </p>
                    )}
                    {staleChoice && (
                      <Feedback title="部分已选位置已失效">
                        请刷新位置列表或移除失效项后再保存。
                      </Feedback>
                    )}
                  </fieldset>
                )}

                {saveAccessMut.error && (
                  <Feedback title="保存失败">{saveAccessMut.error.message}</Feedback>
                )}
              </CardContent>
              <CardFooter className="flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {accessQ.data?.updatedAt
                    ? `最近更新：${accessQ.data.updatedByUsername || '管理员'} · ${accessQ.data.updatedAt}`
                    : '尚未配置设备接入密码'}
                </span>
                {canWriteAccessPassword && (
                  <Button
                    kind="primary"
                    disabled={
                      saveAccessMut.isPending ||
                      staleChoice ||
                      (allowedLocations.length > 0 && choicesQ.isFetching)
                    }
                    onClick={handleSaveAccessPassword}
                  >
                    {saveAccessMut.isPending ? '正在保存…' : '保存接入密码'}
                  </Button>
                )}
              </CardFooter>
            </Card>
          </TabsContent>

          <TabsContent value="fields" className="space-y-4">
            <div className="grid gap-4 xl:grid-cols-12">
              {canWriteFields && (
                <Card className="xl:col-span-7">
                  <CardHeader>
                    <div>
                      <CardTitle>新增登记字段</CardTitle>
                      <CardDescription>
                        定义设备接入时需要填写的自定义资料字段与校验规则。
                      </CardDescription>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid gap-3 md:grid-cols-3">
                      <FormField label="字段标识" htmlFor="enrollment-field-key" required>
                        <Input
                          id="enrollment-field-key"
                          value={fieldKey}
                          onChange={(e) => setFieldKey(e.target.value)}
                          placeholder="如：asset_code"
                        />
                      </FormField>
                      <FormField label="显示名称" htmlFor="enrollment-field-label" required>
                        <Input
                          id="enrollment-field-label"
                          value={fieldLabel}
                          onChange={(e) => setFieldLabel(e.target.value)}
                          placeholder="如：资产编号"
                        />
                      </FormField>
                      <SingleSelect
                        id="enrollment-field-type"
                        label="字段类型"
                        value={fieldType}
                        options={FIELD_TYPES}
                        onValueChange={setFieldType}
                      />
                    </div>

                    <div className="grid items-end gap-3 md:grid-cols-3">
                      <FormField
                        label="高级规则（选填）"
                        htmlFor="enrollment-field-config"
                        hint='单选/多选可用 {"options":["选项A","选项B"]}，数值可用 {"minValue":1,"maxValue":42}'
                        className="md:col-span-2"
                      >
                        <Input
                          id="enrollment-field-config"
                          value={fieldConfigJson}
                          onChange={(e) => setFieldConfigJson(e.target.value)}
                          placeholder='如：{"options": ["财务部", "研发部"]}'
                        />
                      </FormField>
                      <label
                        htmlFor="enrollment-field-required"
                        className="inline-flex h-8 cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
                      >
                        <Checkbox
                          id="enrollment-field-required"
                          checked={fieldRequired}
                          onCheckedChange={setFieldRequired}
                        />
                        <span>登记时必填</span>
                      </label>
                    </div>

                    {saveFieldMut.error && (
                      <Feedback title="保存字段失败">{saveFieldMut.error.message}</Feedback>
                    )}
                  </CardContent>
                  <CardFooter className="justify-end">
                    <Button
                      kind="primary"
                      disabled={saveFieldMut.isPending}
                      onClick={() => saveFieldMut.mutate()}
                    >
                      {saveFieldMut.isPending ? '正在保存…' : '保存字段'}
                    </Button>
                  </CardFooter>
                </Card>
              )}

              {/* Live Client Enrollment Form Preview */}
              <Card className={canWriteFields ? 'xl:col-span-5' : 'xl:col-span-12'}>
                <CardHeader className="border-b border-border-seam">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle>客户端登记表单预览</CardTitle>
                    <Badge pill tone="info">实时预览</Badge>
                  </div>
                  <CardDescription>
                    模拟客户端首次接入时终端用户看到的登记表单（含正在编辑的草稿字段）。
                  </CardDescription>
                </CardHeader>
                <CardContent className="max-h-[420px] space-y-3 overflow-y-auto pt-4">
                  {(() => {
                    const enabledFields = (fieldsQ.data?.list ?? []).filter((f) => f.enabled);
                    const hasDraft = Boolean(fieldLabel.trim() || fieldKey.trim());
                    let draftOpts: string[] = [];
                    try {
                      const parsed = JSON.parse(fieldConfigJson || '{}') as { options?: unknown };
                      if (Array.isArray(parsed.options)) {
                        draftOpts = parsed.options.map((x) => String(x)).filter(Boolean);
                      }
                    } catch {
                      draftOpts = [];
                    }
                    const previewList: Array<{
                      key: string;
                      label: string;
                      fieldType: ProfileFieldItem['fieldType'];
                      required: boolean;
                      options: string[];
                      isDraft?: boolean;
                    }> = enabledFields.map((f) => {
                      let opts: string[] = [];
                      try {
                        const parsed = JSON.parse(f.configJson || '{}') as { options?: unknown };
                        if (Array.isArray(parsed.options)) opts = parsed.options.map(String);
                      } catch {
                        opts = [];
                      }
                      return {
                        key: f.fieldKey,
                        label: f.label || f.fieldKey,
                        fieldType: f.fieldType,
                        required: f.required,
                        options: opts,
                      };
                    });
                    if (hasDraft) {
                      const draftKey = fieldKey.trim() || '__draft__';
                      const existIdx = previewList.findIndex((x) => x.key === draftKey);
                      const draftItem = {
                        key: draftKey,
                        label: fieldLabel.trim() || fieldKey.trim() || '未命名字段',
                        fieldType,
                        required: fieldRequired,
                        options: draftOpts,
                        isDraft: true,
                      };
                      if (existIdx >= 0) {
                        previewList[existIdx] = draftItem;
                      } else {
                        previewList.push(draftItem);
                      }
                    }
                    if (previewList.length === 0) {
                      return (
                        <p className="py-8 text-center text-xs text-muted-foreground">
                          暂无已启用登记字段，在左侧填写字段后可在此实时预览效果。
                        </p>
                      );
                    }
                    return previewList.map((item) => (
                      <div
                        key={item.key}
                        className={`space-y-1.5 rounded-lg border p-2.5 text-xs ${
                          item.isDraft
                            ? 'border-primary/60 bg-primary/[0.04]'
                            : 'border-border-seam bg-surface-recessed/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            {item.label}
                            {item.required && <span className="ml-0.5 text-destructive">*</span>}
                          </span>
                          <span className="flex items-center gap-1">
                            {item.isDraft && <Badge pill tone="info">草稿</Badge>}
                            <Badge pill tone="neutral">
                              {FIELD_TYPE_LABELS[item.fieldType] ?? item.fieldType}
                            </Badge>
                          </span>
                        </div>
                        {item.fieldType === 'long_text' || item.fieldType === 'richtext' ? (
                          <div className="h-14 rounded-md border border-border-seam bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
                            请输入{item.label}…
                          </div>
                        ) : item.fieldType === 'single_select' ? (
                          <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2.5 text-[11px] text-muted-foreground">
                            <span>{item.options[0] ? `请选择（如：${item.options.slice(0, 3).join(' / ')}）` : '请选择…'}</span>
                            <span>▾</span>
                          </div>
                        ) : item.fieldType === 'multi_select' ? (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {(item.options.length > 0 ? item.options : ['选项 1', '选项 2']).map((opt) => (
                              <span
                                key={opt}
                                className="inline-flex items-center gap-1 rounded border border-border-seam bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
                              >
                                <span className="size-2.5 rounded-xs border border-border-strong" />
                                {opt}
                              </span>
                            ))}
                          </div>
                        ) : item.fieldType === 'region' ? (
                          <div className="grid grid-cols-2 gap-2">
                            <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2 text-[11px] text-muted-foreground">
                              <span>选择省份</span>
                              <span>▾</span>
                            </div>
                            <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2 text-[11px] text-muted-foreground">
                              <span>选择城市</span>
                              <span>▾</span>
                            </div>
                          </div>
                        ) : item.fieldType === 'image' ? (
                          <div className="flex h-16 items-center justify-center rounded-md border border-dashed border-border-strong bg-background text-[11px] text-muted-foreground">
                            点击或拖拽上传图片
                          </div>
                        ) : (
                          <div className="flex h-8 items-center rounded-md border border-border-seam bg-background px-2.5 text-[11px] text-muted-foreground">
                            {item.fieldType === 'integer' || item.fieldType === 'decimal'
                              ? '请输入数值…'
                              : `请输入${item.label}…`}
                          </div>
                        )}
                      </div>
                    ));
                  })()}
                </CardContent>
              </Card>
            </div>

            <DataTable
              data={fieldsQ.data?.list ?? []}
              columns={fieldColumns}
              getRowId={(item) => item.fieldKey}
              loading={fieldsQ.isPending}
              error={
                fieldsQ.error ? (
                  <Feedback title="无法加载登记字段列表" retry={() => void fieldsQ.refetch()}>
                    请稍后重试。
                  </Feedback>
                ) : null
              }
              onRefresh={() => void fieldsQ.refetch()}
              refreshing={fieldsQ.isFetching}
              storageKey="enrollment-fields"
              ariaLabel="登记字段列表"
              empty={{
                title: '暂无登记字段',
                description: canWriteFields
                  ? '填写上方表单可新增设备登记时需填写的项目。'
                  : '当前未配置自定义登记字段。',
              }}
            />
          </TabsContent>

          <TabsContent value="devices" className="space-y-4">
            {imagePreview && (
              <Card>
                <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-xs">
                    设备 #{imagePreview.deviceId} 登记图片
                  </CardTitle>
                  <Button
                    kind="quiet"
                    onClick={() => {
                      if (imagePreview.url) URL.revokeObjectURL(imagePreview.url);
                      setImagePreview(null);
                    }}
                  >
                    关闭
                  </Button>
                </CardHeader>
                <CardContent className="pt-0">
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
                      className="max-h-72 rounded-md border border-border-seam object-contain"
                    />
                  ) : null}
                </CardContent>
              </Card>
            )}

            <DataTable
              data={devicesQ.data?.list ?? []}
              columns={deviceColumns}
              getRowId={(item) => String(item.deviceId)}
              loading={devicesQ.isPending}
              error={
                devicesQ.error ? (
                  <Feedback title="无法加载已登记设备" retry={() => void devicesQ.refetch()}>
                    请稍后重试。
                  </Feedback>
                ) : null
              }
              onRefresh={() => void devicesQ.refetch()}
              refreshing={devicesQ.isFetching}
              storageKey="enrollment-devices"
              ariaLabel="已登记设备列表"
              empty={{
                title: '暂无已登记设备',
                description: '请先配置设备接入密码，再在客户端完成注册接入。',
              }}
            />
          </TabsContent>

          <TabsContent value="audits" className="space-y-4">
            <DataTable
              data={auditsQ.data?.list ?? []}
              columns={auditColumns}
              getRowId={(item) => String(item.id)}
              loading={auditsQ.isPending}
              error={
                auditsQ.error ? (
                  <Feedback title="无法加载操作记录" retry={() => void auditsQ.refetch()}>
                    请稍后重试。
                  </Feedback>
                ) : null
              }
              onRefresh={() => void auditsQ.refetch()}
              refreshing={auditsQ.isFetching}
              storageKey="enrollment-audits"
              ariaLabel="登记操作记录列表"
              empty={{
                title: '暂无操作记录',
                description: '更新接入密码、修改字段或设备接入后将自动记录。',
              }}
            />
          </TabsContent>
        </Tabs>
      </PageContent>
    </PageShell>
  );
}
