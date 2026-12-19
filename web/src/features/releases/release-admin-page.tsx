import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { Badge, Button, Empty, Feedback } from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  adminReleasesKey, architectures, artifactError, createDraft, displayBytes, displayDate, getAdminReleases,
  platforms, publicReleasesKey, setReleasePublication, updateDraft, versionHint,
  type Architecture, type ClientRelease, type DraftMetadata, type Platform, type ReleaseAction,
} from './data';
import './releases.css';

export function ReleaseAdminPage() {
  const { isSuper } = useAccess();
  const { session } = useSession();
  if (!isSuper || !session) return <Feedback title="没有访问权限">只有超级管理员能管理安装包。</Feedback>;
  return <ReleaseManager token={session.token} />;
}

function ReleaseManager({ token }: { token: string }) {
  const { invalidate } = useSession();
  const query = useQueryClient();
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<{ item: ClientRelease; action: ReleaseAction }>();
  const [editor, setEditor] = useState<ClientRelease | 'new'>();
  const showForm = !!editor;
  const addButton = useRef<HTMLButtonElement>(null);
  const listing = useQuery({ queryKey: adminReleasesKey, queryFn: ({ signal }) => getAdminReleases(token, signal) });
  async function refresh() {
    await Promise.all([
      query.invalidateQueries({ queryKey: adminReleasesKey, exact: true }),
      query.invalidateQueries({ queryKey: publicReleasesKey, exact: true }),
    ]);
  }
  const publication = useMutation({
    mutationFn: ({ item, action }: { item: ClientRelease; action: ReleaseAction }) => setReleasePublication(token, item.id, action),
    onSuccess: async (item) => {
      setConfirmation(undefined);
      setNotice(item.published ? `${item.filename} 已发布，可在下载页获取。` : `${item.filename} 已下架，原下载地址已停止提供文件。`);
      await refresh();
    },
  });
  const expired = [listing.error, publication.error].some((error) => error instanceof ApiError && error.code === 401);
  useEffect(() => { if (expired) invalidate(); }, [expired, invalidate]);

  function closeForm() {
    setEditor(undefined);
    window.requestAnimationFrame(() => addButton.current?.focus());
  }

  return <section className="release-admin">
    <header className="page-heading release-admin-heading">
      <div><h1>客户端版本</h1><p>上传实际交付包，再发布到公开下载页。上传本身不会公开文件。</p></div>
      <div className="release-actions">
        <a href="/" target="_blank" rel="noreferrer" className="button button--secondary button--standard inline-flex items-center">打开下载页</a>
        <Button ref={addButton} kind="primary" onClick={() => { setEditor('new'); setNotice(''); }} disabled={showForm || !!confirmation || publication.isPending}>上传新版本</Button>
      </div>
    </header>
    <div className="release-admin-body">
      {notice && <p role="status" className="release-notice">{notice}</p>}
      {editor && <DraftEditor token={token} initial={editor === 'new' ? undefined : editor} cancel={closeForm} onSaved={async (item) => {
        closeForm();
        setNotice(`${item.filename} ${editor === 'new' ? '已保存为草稿，尚未公开' : '草稿已更新'}。`);
        await refresh();
      }} />}
      {listing.isPending ? <p className="release-status" role="status">正在加载版本列表…</p> : listing.isError ?
        <Feedback title="无法读取版本列表" retry={() => void listing.refetch()}>{listing.error.message}</Feedback> :
        !listing.data.length ? <div className="release-empty"><Empty title="尚无客户端版本" text="上传一个安装包开始制作草稿。" /></div> :
          <ul className="release-admin-list" aria-label="安装包版本">
            {listing.data.map((item) => {
              const confirming = confirmation?.item.id === item.id ? confirmation : undefined;
              return <li key={item.id} className="release-admin-item">
                <article>
                  <div className="release-admin-row">
                    <div className="release-admin-file">
                      <h2>{item.filename}</h2>
                      <p>版本 {item.version} · {platforms[item.platform]} · {architectures[item.arch]} · {displayBytes(item.size)}</p>
                      {item.publishedAt && <p>发布于 <time dateTime={item.publishedAt}>{displayDate(item.publishedAt)}</time></p>}
                    </div>
                    <div className="release-actions">
                      <Badge dot tone={item.published ? 'positive' : 'neutral'}>{item.published ? '已发布' : '草稿'}</Badge>
                      {!item.published && <Button disabled={publication.isPending || !!confirmation || showForm} onClick={() => { setEditor(item); setNotice(''); }}>编辑草稿</Button>}
                      <Button kind={item.published ? 'secondary' : 'primary'} disabled={publication.isPending || !!confirmation || showForm}
                        onClick={() => { publication.reset(); setNotice(''); setConfirmation({ item, action: item.published ? 'unpublish' : 'publish' }); }}>
                        {item.published ? '下架' : '发布'}
                      </Button>
                    </div>
                  </div>
                  {item.notes && <details className="release-notes"><summary>发布说明</summary><p>{item.notes}</p></details>}
                  <details className="release-notes"><summary>SHA-256 校验值</summary><code>{item.sha256}</code></details>
                  {confirming && <PublishConfirmation target={confirming} busy={publication.isPending}
                    error={publication.error?.message} cancel={() => { publication.reset(); setConfirmation(undefined); }} confirm={() => publication.mutate(confirming)} />}
                </article>
              </li>;
            })}
          </ul>}
    </div>
  </section>;
}

function PublishConfirmation({ target, busy, error, cancel, confirm }: {
  target: { item: ClientRelease; action: ReleaseAction }; busy: boolean; error?: string; cancel(): void; confirm(): void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelButton.current?.focus(); }, []);
  const publish = target.action === 'publish';
  return <div className="release-confirm" aria-label={publish ? '确认发布' : '确认下架'}>
    <p><strong>{publish ? '确定发布安装包？' : '确定下架安装包？'}</strong></p>
    <p>{publish ? '发布后，任何能访问下载页的人都可下载该文件和查看发布说明。' : '下架后将从下载页移除该文件，旧链接也不能继续下载。你可以重新发布。'}</p>
    {error && <Feedback title="操作未完成">{error}</Feedback>}
    <div className="release-actions">
      <Button ref={cancelButton} disabled={busy} onClick={cancel}>取消</Button>
      <Button kind="primary" disabled={busy} onClick={confirm}>{busy ? '处理中…' : publish ? '确认发布' : '确认下架'}</Button>
    </div>
  </div>;
}

function DraftEditor({ token, initial, cancel, onSaved }: { token: string; initial?: ClientRelease; cancel(): void; onSaved(release: ClientRelease): Promise<void> }) {
  const { invalidate } = useSession();
  const [version, setVersion] = useState(initial?.version ?? '');
  const [platform, setPlatform] = useState<Platform | ''>(initial?.platform ?? '');
  const [arch, setArch] = useState<Architecture | ''>(initial?.arch ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [file, setFile] = useState<File>();
  const versionInput = useRef<HTMLInputElement>(null);
  useEffect(() => { versionInput.current?.focus(); }, []);
  const upload = useMutation({
    mutationFn: (data: DraftMetadata) => {
      if (initial) return updateDraft(token, initial.id, data);
      if (!file) throw new ApiError(0, '请选择安装包。');
      return createDraft(token, { ...data, artifact: file });
    },
    onSuccess: onSaved,
    onError: (error) => { if (error instanceof ApiError && error.code === 401) invalidate(); },
  });
  const fileIssue = file ? artifactError(file) : '';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!version.trim() || !platform || !arch || (!initial && (!file || fileIssue)) || upload.isPending) return;
    upload.mutate({ version, platform, arch, notes });
  }
  return <form className="release-editor" onSubmit={submit}>
    <h2>{initial ? '编辑版本草稿' : '创建版本草稿'}</h2>
    <fieldset className="release-fields" disabled={upload.isPending}>
      <legend className="sr-only">安装包信息</legend>
      <label>版本号<input ref={versionInput} value={version} onChange={(event) => setVersion(event.target.value)} required maxLength={80} placeholder="如 1.2.0" aria-describedby="release-version-help" /><small id="release-version-help">{versionHint}</small></label>
      <label>操作系统<select value={platform} onChange={(event) => setPlatform(event.currentTarget.value as Platform | '')} required>
        <option value="">选择系统</option>{Object.entries(platforms).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select></label>
      <label>处理器架构<select value={arch} onChange={(event) => setArch(event.currentTarget.value as Architecture | '')} required>
        <option value="">选择架构</option>{Object.entries(architectures).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select></label>
      {initial ? <p className="release-wide release-status">安装包：{initial.filename}（如需替换，请创建新草稿。）</p> : <label className="release-wide">安装包文件
        <input type="file" onChange={(event) => setFile(event.currentTarget.files?.[0])} required aria-invalid={!!fileIssue} aria-describedby="release-file-help" />
        <small id="release-file-help">{fileIssue ? <span className="release-error">{fileIssue}</span> : file ? displayBytes(file.size) + '。上传后服务端将计算 SHA-256。' : '单个文件上限 256 MiB。'}</small>
      </label>}
      <label className="release-wide">发布说明（选填）<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} maxLength={4000} /></label>
    </fieldset>
    {upload.error && <Feedback title={initial ? '草稿未更新' : '安装包未上传'}>{upload.error.message}</Feedback>}
    <div className="release-actions">
      <Button type="submit" kind="primary" disabled={upload.isPending || !!fileIssue}>{upload.isPending ? '正在保存…' : initial ? '保存草稿' : '上传并保存草稿'}</Button>
      <Button disabled={upload.isPending} onClick={cancel}>取消</Button>
    </div>
  </form>;
}
