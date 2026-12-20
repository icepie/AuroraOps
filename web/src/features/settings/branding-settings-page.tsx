import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import {
  AlertBanner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Feedback,
  FilePicker,
  Icon,
  Input,
  PendingRows,
} from '../../components/ui';
import { FormField, PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  brandDefaults,
  brandingKey,
  checkImage,
  maxAssetDimension,
  saveBranding,
  useBrandingQuery,
  validBrandName,
  type AssetKind,
  type Branding,
  type BrandingDraft,
} from './branding';

type AssetEdit = File | 'default' | undefined;

function usePreview(asset: AssetEdit, current: string, defaultAsset: string) {
  const [temporary, setTemporary] = useState<{ file: File; url: string }>();
  useEffect(() => {
    if (!asset || asset === 'default') return;
    const url = URL.createObjectURL(asset);
    setTemporary({ file: asset, url });
    return () => URL.revokeObjectURL(url);
  }, [asset]);
  if (asset === 'default') return defaultAsset;
  return asset && temporary?.file === asset ? temporary.url : current;
}

export function BrandingSettingsPage() {
  const { isSuper } = useAccess();
  const { session } = useSession();
  if (!isSuper || !session) {
    return (
      <PageShell>
        <PageHeader title="品牌设置" subtitle="设置当前安装的软件名称、标识和浏览器标签页图标。" />
        <PageContent size="narrow">
          <Feedback title="没有访问权限">只有超级管理员可以设置系统品牌。</Feedback>
        </PageContent>
      </PageShell>
    );
  }
  return <BrandingSettings token={session.token} />;
}

function BrandingSettings({ token }: { token: string }) {
  const state = useBrandingQuery();
  const [saved, setSaved] = useState('');
  return (
    <PageShell>
      <PageHeader title="品牌设置" subtitle="设置当前安装的软件名称、标识和浏览器标签页图标。" />
      <PageContent size="narrow">
        {saved && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            {saved}
          </AlertBanner>
        )}
        {state.isPending ? (
          <Card>
            <PendingRows label="正在读取品牌设置" />
          </Card>
        ) : state.isError && !state.data ? (
          <Feedback title="未能读取品牌设置" retry={() => void state.refetch()}>
            请检查服务连接后重试。
          </Feedback>
        ) : (
          state.data && (
            <BrandingEditor
              key={state.data.version}
              token={token}
              saved={state.data}
              onSave={() => setSaved('品牌设置已保存。')}
              onEdit={() => setSaved('')}
            />
          )
        )}
      </PageContent>
    </PageShell>
  );
}

function BrandingEditor({
  token,
  saved,
  onSave,
  onEdit,
}: {
  token: string;
  saved: Branding;
  onSave: () => void;
  onEdit: () => void;
}) {
  const queryClient = useQueryClient();
  const { invalidate } = useSession();
  const [name, setName] = useState(saved.name);
  const [logo, setLogo] = useState<AssetEdit>();
  const [icon, setIcon] = useState<AssetEdit>();
  const [checking, setChecking] = useState<AssetKind>();
  const [fileError, setFileError] = useState<{ kind: AssetKind; message: string }>();
  const logoUrl = usePreview(logo, saved.logoUrl, brandDefaults.logoUrl);
  const iconUrl = usePreview(icon, saved.iconUrl, brandDefaults.iconUrl);

  const save = useMutation({
    mutationFn: (draft: BrandingDraft) => saveBranding(token, draft),
    onSuccess: async (next) => {
      await queryClient.cancelQueries({ queryKey: brandingKey, exact: true });
      setName(next.name);
      setLogo(undefined);
      setIcon(undefined);
      queryClient.setQueryData(brandingKey, next);
      onSave();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 401) invalidate();
    },
  });

  const nameLength = [...name.trim()].length;
  const nameValid = validBrandName(name);
  const dirty = name.trim() !== saved.name || logo !== undefined || icon !== undefined;
  const busy = !!checking || save.isPending;

  function updateAsset(kind: AssetKind, asset: AssetEdit) {
    if (kind === 'logo') setLogo(asset);
    else setIcon(asset);
    if (fileError?.kind === kind) setFileError(undefined);
    onEdit();
  }

  async function selectImage(kind: AssetKind, file?: File) {
    if (!file || busy) return;
    setChecking(kind);
    onEdit();
    try {
      const issue = await checkImage(file, kind);
      if (issue) setFileError({ kind, message: issue });
      else updateAsset(kind, file);
    } finally {
      setChecking(undefined);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!nameValid || !dirty || busy || fileError) return;
    save.mutate({
      name,
      ...(logo === 'default' ? { resetLogo: true } : logo && { logo }),
      ...(icon === 'default' ? { resetIcon: true } : icon && { icon }),
    });
  }

  function defaults() {
    setName(brandDefaults.name);
    setLogo(saved.logoUrl === brandDefaults.logoUrl ? undefined : 'default');
    setIcon(saved.iconUrl === brandDefaults.iconUrl ? undefined : 'default');
    setFileError(undefined);
    save.reset();
    onEdit();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader className="border-b border-border-seam">
            <div>
              <CardTitle>品牌资料</CardTitle>
              <CardDescription>应用于登录页、侧栏标题与浏览器标签页。</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="pt-4">
            <fieldset disabled={busy} className="space-y-5 border-0 p-0">
              <legend className="sr-only">编辑系统品牌</legend>
              <FormField
                label="软件名称"
                htmlFor="brand-name"
                required
                hint={
                  nameValid
                    ? `显示在登录页、后台导航和浏览器标题中。 ${nameLength}/80`
                    : undefined
                }
                error={!nameValid ? '名称须为 1–80 个字符，不含控制字符。' : undefined}
              >
                <Input
                  id="brand-name"
                  autoComplete="off"
                  required
                  value={name}
                  aria-invalid={!nameValid}
                  onChange={(event) => {
                    setName(event.target.value);
                    onEdit();
                  }}
                />
              </FormField>

              {(['logo', 'icon'] as const).map((kind) => {
                const asset = kind === 'logo' ? logo : icon;
                const url = kind === 'logo' ? saved.logoUrl : saved.iconUrl;
                const defaultUrl = kind === 'logo' ? brandDefaults.logoUrl : brandDefaults.iconUrl;
                const error = fileError?.kind === kind ? fileError.message : '';
                const selectedFile = asset instanceof File ? asset : null;
                const statusText =
                  asset === 'default'
                    ? '保存后恢复默认图片'
                    : selectedFile
                      ? selectedFile.name
                      : url === defaultUrl
                        ? '当前使用默认图片'
                        : '当前使用自定义图片';
                return (
                  <div className="space-y-2 border-t border-border-seam pt-4" key={kind}>
                    <FormField
                      label={kind === 'logo' ? '软件 Logo' : '标签页图标'}
                      htmlFor={`brand-${kind}`}
                      hint={`PNG 或 JPEG，不超过 2 MB；宽高最多 ${maxAssetDimension[kind]} 像素。`}
                      error={error || undefined}
                    >
                      <FilePicker
                        id={`brand-${kind}`}
                        name={kind}
                        accept="image/png,image/jpeg"
                        file={selectedFile}
                        clearInputAfterSelect
                        disabled={busy}
                        busy={checking === kind}
                        busyText="正在检查图片…"
                        invalid={!!error}
                        statusText={statusText}
                        chooseLabel="选择图片"
                        replaceLabel="更换图片"
                        resetLabel="撤销此项"
                        canReset={Boolean(asset || error)}
                        onChange={(nextFile) => {
                          void selectImage(kind, nextFile ?? undefined);
                        }}
                        onReset={() => updateAsset(kind, undefined)}
                        extraActions={
                          url !== defaultUrl && asset !== 'default' ? (
                            <Button disabled={busy} onClick={() => updateAsset(kind, 'default')}>
                              恢复此项默认
                            </Button>
                          ) : undefined
                        }
                      />
                    </FormField>
                  </div>
                );
              })}
            </fieldset>
          </CardContent>
        </Card>

        <Card aria-label="品牌预览">
          <CardHeader className="border-b border-border-seam">
            <div>
              <CardTitle>实时预览</CardTitle>
              <CardDescription>保存前仅自己可见，保存后应用于当前安装。</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 pt-4">
            <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border-seam bg-surface-raised-solid p-3">
              <img src={logoUrl} alt="" width={36} height={36} className="size-9 shrink-0 object-contain" />
              <div className="min-w-0">
                <strong className="block break-words text-sm font-semibold text-foreground">
                  {name.trim() || brandDefaults.name}
                </strong>
                <span className="text-xs text-muted-foreground">运维控制台</span>
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-2 rounded-md border border-border-seam bg-surface-recessed px-2.5 py-2 text-xs text-foreground">
              <img src={iconUrl} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />
              <span className="truncate">{name.trim() || brandDefaults.name} · 运维控制台</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {save.error && <Feedback title="品牌设置未保存">{save.error.message}</Feedback>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" kind="primary" disabled={!dirty || !nameValid || busy || !!fileError}>
          {save.isPending ? '正在保存…' : '保存设置'}
        </Button>
        <Button disabled={busy} onClick={defaults}>
          恢复全部默认
        </Button>
        <Button
          disabled={busy || (!dirty && !fileError)}
          onClick={() => {
            setName(saved.name);
            setLogo(undefined);
            setIcon(undefined);
            setFileError(undefined);
            save.reset();
            onEdit();
          }}
        >
          撤销更改
        </Button>
      </div>
    </form>
  );
}
