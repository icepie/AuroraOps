import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { Input } from '../../components/bb/input';
import { Button, Feedback, Icon } from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  brandDefaults, brandingKey, checkImage, maxAssetDimension, saveBranding, useBrandingQuery, validBrandName,
  type AssetKind, type Branding, type BrandingDraft,
} from './branding';

const fieldStyle = 'w-full min-w-0 rounded-md border border-[var(--ao-border)] bg-[var(--ao-paper)] px-3 py-2 text-sm text-[var(--ao-ink)]';
const panelStyle = 'min-w-0 rounded-lg border border-[var(--ao-seam)] bg-[var(--ao-paper)] p-4 sm:p-5';
const helpStyle = 'text-sm leading-relaxed text-[var(--ao-muted)]';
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
  if (!isSuper || !session) return <Feedback title="没有访问权限">只有超级管理员可以设置系统品牌。</Feedback>;
  return <BrandingSettings token={session.token} />;
}

function BrandingSettings({ token }: { token: string }) {
  const state = useBrandingQuery();
  const [saved, setSaved] = useState('');
  return (
    <section className="min-w-0">
      <header className="page-heading">
        <div className="py-2">
          <h1 className="text-lg font-semibold">品牌设置</h1>
          <p className={helpStyle}>设置当前安装的软件名称、标识和浏览器标签页图标。</p>
        </div>
      </header>
      <div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-5">
        {saved && <p role="status" className="flex gap-2 text-sm text-[var(--ao-success)]"><Icon name="check" />{saved}</p>}
        {state.isPending ? <p role="status" className={helpStyle}>正在读取品牌设置…</p> :
          state.isError && !state.data ? <Feedback title="未能读取品牌设置" retry={() => void state.refetch()}>请检查服务连接后重试。</Feedback> :
          state.data && <BrandingEditor key={state.data.version} token={token} saved={state.data} onSave={() => setSaved('品牌设置已保存。')} onEdit={() => setSaved('')} />}
      </div>
    </section>
  );
}

function BrandingEditor({ token, saved, onSave, onEdit }: { token: string; saved: Branding; onSave: () => void; onEdit: () => void }) {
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
    <form onSubmit={submit}>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <fieldset disabled={busy} className={panelStyle}>
          <legend className="sr-only">编辑系统品牌</legend>
          <div className="space-y-5">
            <div className="space-y-2">
              <label className="block text-sm font-semibold" htmlFor="brand-name">软件名称</label>
              <Input id="brand-name" autoComplete="off" required value={name} aria-describedby="brand-name-help" aria-invalid={!nameValid}
                className={fieldStyle} onChange={(event) => { setName(event.target.value); onEdit(); }} />
              <p id="brand-name-help" className={nameValid ? helpStyle : 'text-sm text-[var(--ao-error)]'}>
                {nameValid ? `显示在登录页、后台导航和浏览器标题中。 ${nameLength}/80` : '名称须为 1–80 个字符，不含控制字符。'}
              </p>
            </div>
            {(['logo', 'icon'] as const).map((kind) => {
              const asset = kind === 'logo' ? logo : icon;
              const url = kind === 'logo' ? saved.logoUrl : saved.iconUrl;
              const defaultUrl = kind === 'logo' ? brandDefaults.logoUrl : brandDefaults.iconUrl;
              const error = fileError?.kind === kind ? fileError.message : '';
              return <div className="space-y-2 border-t border-[var(--ao-seam)] pt-4" key={kind}>
                <label className="block text-sm font-semibold" htmlFor={`brand-${kind}`}>{kind === 'logo' ? '软件 Logo' : '标签页图标'}</label>
                <p className={helpStyle} id={`brand-${kind}-help`}>PNG 或 JPEG，不超过 2 MB；宽高最多 {maxAssetDimension[kind]} 像素。</p>
                <Input type="file" id={`brand-${kind}`} className={`${fieldStyle} h-auto min-h-9 file:mr-3 file:text-inherit`}
                  accept="image/png,image/jpeg" aria-invalid={!!error} aria-describedby={`brand-${kind}-help${error ? ` brand-${kind}-error` : ''}`}
                  onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void selectImage(kind, file); }} />
                {error && <p id={`brand-${kind}-error`} className="text-sm text-[var(--ao-error)]" role="alert">{error}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`${helpStyle} min-w-0 break-all`}>
                    {checking === kind ? '正在检查图片…' : asset === 'default' ? '保存后恢复默认图片' : asset ? asset.name : url === defaultUrl ? '当前使用默认图片' : '当前使用自定义图片'}
                  </span>
                  {(asset || error) && <Button onClick={() => updateAsset(kind, undefined)}>撤销此项</Button>}
                  {url !== defaultUrl && asset !== 'default' && <Button onClick={() => updateAsset(kind, 'default')}>恢复此项默认</Button>}
                </div>
              </div>;
            })}
          </div>
        </fieldset>
        <aside className={panelStyle} aria-label="品牌预览">
          <h2 className="text-sm font-semibold">实时预览</h2>
          <p className={`${helpStyle} mt-1`}>保存前仅自己可见。保存后会应用于当前安装。</p>
          <div className="mt-4 flex min-w-0 items-center gap-3 rounded-md border border-[var(--ao-seam)] p-3">
            <img src={logoUrl} alt="" width={40} height={40} className="size-10 shrink-0 object-contain" />
            <div className="min-w-0">
              <strong className="block break-words text-sm">{name.trim() || brandDefaults.name}</strong>
              <span className={helpStyle}>运维控制台</span>
            </div>
          </div>
          <div className="mt-3 flex min-w-0 items-center gap-2 rounded-md bg-[var(--ao-hover)] p-2 text-xs">
            <img src={iconUrl} alt="" width={16} height={16} className="size-4 shrink-0 object-contain" />
            <span className="truncate">{name.trim() || brandDefaults.name} · 运维控制台</span>
          </div>
        </aside>
      </div>
      {save.error && <div className="mt-4"><Feedback title="品牌设置未保存">{save.error.message}</Feedback></div>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="submit" kind="primary" disabled={!dirty || !nameValid || busy || !!fileError}>{save.isPending ? '正在保存…' : '保存设置'}</Button>
        <Button disabled={busy} onClick={defaults}>恢复全部默认</Button>
        <Button disabled={busy || (!dirty && !fileError)} onClick={() => {
          setName(saved.name);
          setLogo(undefined);
          setIcon(undefined);
          setFileError(undefined);
          save.reset();
          onEdit();
        }}>撤销更改</Button>
      </div>
    </form>
  );
}
