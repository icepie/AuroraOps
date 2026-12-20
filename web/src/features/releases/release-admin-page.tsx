import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  FilePicker,
  Icon,
  Input,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '../../components/ui';
import { FormField, PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  adminReleasesKey,
  architectures,
  artifactError,
  createDraft,
  displayBytes,
  displayDate,
  getAdminReleases,
  platforms,
  publicReleasesKey,
  setReleasePublication,
  updateDraft,
  versionHint,
  type Architecture,
  type ClientRelease,
  type DraftMetadata,
  type Platform,
  type ReleaseAction,
} from './data';
import './releases.css';

export function ReleaseAdminPage() {
  const { isSuper } = useAccess();
  const { session } = useSession();
  if (!isSuper || !session) {
    return (
      <PageShell>
        <PageHeader title="客户端版本" subtitle="上传实际交付包，再发布到公开下载页。上传本身不会公开文件。" />
        <PageContent size="narrow">
          <Feedback title="没有访问权限">只有超级管理员能管理安装包。</Feedback>
        </PageContent>
      </PageShell>
    );
  }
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
    mutationFn: ({ item, action }: { item: ClientRelease; action: ReleaseAction }) =>
      setReleasePublication(token, item.id, action),
    onSuccess: async (item) => {
      setConfirmation(undefined);
      setNotice(
        item.published
          ? `${item.filename} 已发布，可在下载页获取。`
          : `${item.filename} 已下架，原下载地址已停止提供文件。`,
      );
      await refresh();
    },
  });

  const expired = [listing.error, publication.error].some((error) => error instanceof ApiError && error.code === 401);
  useEffect(() => {
    if (expired) invalidate();
  }, [expired, invalidate]);

  function closeForm() {
    setEditor(undefined);
    window.requestAnimationFrame(() => addButton.current?.focus());
  }

  return (
    <PageShell>
      <PageHeader
        title="客户端版本"
        subtitle="上传实际交付包，再发布到公开下载页。上传本身不会公开文件。"
        count={listing.data ? `${listing.data.length} 个版本` : undefined}
        actions={
          <>
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
            >
              <Icon name="out" size={13} />
              打开下载页
            </a>
            <Button
              ref={addButton}
              kind="primary"
              onClick={() => {
                setEditor('new');
                setNotice('');
              }}
              disabled={showForm || !!confirmation || publication.isPending}
            >
              <Icon name="plus" size={14} />
              上传新版本
            </Button>
          </>
        }
      />

      <PageContent size="narrow">
        {notice && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            {notice}
          </AlertBanner>
        )}

        {editor && (
          <DraftEditor
            token={token}
            initial={editor === 'new' ? undefined : editor}
            cancel={closeForm}
            onSaved={async (item) => {
              closeForm();
              setNotice(`${item.filename} ${editor === 'new' ? '已保存为草稿，尚未公开' : '草稿已更新'}。`);
              await refresh();
            }}
          />
        )}

        {listing.isPending ? (
          <Card>
            <PendingRows label="正在加载版本列表" />
          </Card>
        ) : listing.isError ? (
          <Feedback title="无法读取版本列表" retry={() => void listing.refetch()}>
            {listing.error.message}
          </Feedback>
        ) : !listing.data.length ? (
          <Card>
            <Empty title="尚无客户端版本" text="上传一个安装包开始制作草稿。" />
          </Card>
        ) : (
          <ul className="space-y-3" aria-label="安装包版本">
            {listing.data.map((item) => {
              const confirming = confirmation?.item.id === item.id ? confirmation : undefined;
              return (
                <li key={item.id}>
                  <Card>
                    <CardContent className="space-y-3 pt-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="break-all text-sm font-semibold text-foreground">{item.filename}</h2>
                            <Badge dot pill tone={item.published ? 'positive' : 'neutral'}>
                              {item.published ? '已发布' : '草稿'}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground tabular-nums">
                            版本 {item.version} · {platforms[item.platform]} · {architectures[item.arch]} ·{' '}
                            {displayBytes(item.size)}
                          </p>
                          {item.publishedAt && (
                            <p className="text-xs text-subtle-foreground tabular-nums">
                              发布于 <time dateTime={item.publishedAt}>{displayDate(item.publishedAt)}</time>
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {!item.published && (
                            <Button
                              disabled={publication.isPending || !!confirmation || showForm}
                              onClick={() => {
                                setEditor(item);
                                setNotice('');
                              }}
                            >
                              编辑草稿
                            </Button>
                          )}
                          <Button
                            kind={item.published ? 'secondary' : 'primary'}
                            disabled={publication.isPending || !!confirmation || showForm}
                            onClick={() => {
                              publication.reset();
                              setNotice('');
                              setConfirmation({ item, action: item.published ? 'unpublish' : 'publish' });
                            }}
                          >
                            {item.published ? '下架' : '发布'}
                          </Button>
                        </div>
                      </div>

                      {item.notes && (
                        <details className="release-notes">
                          <summary>发布说明</summary>
                          <p>{item.notes}</p>
                        </details>
                      )}
                      <details className="release-notes">
                        <summary>SHA-256 校验值</summary>
                        <code className="font-mono">{item.sha256}</code>
                      </details>

                      {confirming && (
                        <PublishConfirmation
                          target={confirming}
                          busy={publication.isPending}
                          error={publication.error?.message}
                          cancel={() => {
                            publication.reset();
                            setConfirmation(undefined);
                          }}
                          confirm={() => publication.mutate(confirming)}
                        />
                      )}
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </PageContent>
    </PageShell>
  );
}

function PublishConfirmation({
  target,
  busy,
  error,
  cancel,
  confirm,
}: {
  target: { item: ClientRelease; action: ReleaseAction };
  busy: boolean;
  error?: string;
  cancel(): void;
  confirm(): void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelButton.current?.focus();
  }, []);
  const publish = target.action === 'publish';
  return (
    <AlertBanner
      tone={publish ? 'info' : 'warning'}
      title={publish ? '确定发布安装包？' : '确定下架安装包？'}
      aria-label={publish ? '确认发布' : '确认下架'}
      action={
        <>
          <Button ref={cancelButton} disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button kind={publish ? 'primary' : 'destructive'} disabled={busy} onClick={confirm}>
            {busy ? '处理中…' : publish ? '确认发布' : '确认下架'}
          </Button>
        </>
      }
    >
      <p>
        {publish
          ? '发布后，任何能访问下载页的人都可下载该文件和查看发布说明。'
          : '下架后将从下载页移除该文件，旧链接也不能继续下载。你可以重新发布。'}
      </p>
      {error && <p className="mt-1 text-destructive-text">{error}</p>}
    </AlertBanner>
  );
}

export function DraftEditor({
  token,
  initial,
  cancel,
  onSaved,
}: {
  token: string;
  initial?: ClientRelease;
  cancel(): void;
  onSaved(release: ClientRelease): Promise<void>;
}) {
  const { invalidate } = useSession();
  const [version, setVersion] = useState(initial?.version ?? '');
  const [platform, setPlatform] = useState<Platform | ''>(initial?.platform ?? '');
  const [arch, setArch] = useState<Architecture | ''>(initial?.arch ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [file, setFile] = useState<File>();
  const [submitted, setSubmitted] = useState(false);
  const versionInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    versionInput.current?.focus();
  }, []);

  const upload = useMutation({
    mutationFn: (data: DraftMetadata) => {
      if (initial) return updateDraft(token, initial.id, data);
      if (!file) throw new ApiError(0, '请选择安装包。');
      return createDraft(token, { ...data, artifact: file });
    },
    onSuccess: onSaved,
    onError: (error) => {
      if (error instanceof ApiError && error.code === 401) invalidate();
    },
  });

  const fileIssue = file ? artifactError(file) : '';
  const versionError = submitted && !version.trim() ? '请填写版本号。' : '';
  const platformError = submitted && !platform ? '请选择操作系统。' : '';
  const archError = submitted && !arch ? '请选择处理器架构。' : '';
  const missingFileError = !initial && submitted && !file ? '请选择安装包文件。' : '';
  const artifactValidationError = fileIssue || missingFileError;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (!version.trim() || !platform || !arch || (!initial && (!file || fileIssue)) || upload.isPending) return;
    upload.mutate({ version, platform, arch, notes });
  }

  return (
    <Card>
      <CardHeader className="border-b border-border-seam">
        <CardTitle>{initial ? '编辑版本草稿' : '创建版本草稿'}</CardTitle>
      </CardHeader>
      <CardContent className="pt-4">
        <form className="space-y-4" onSubmit={submit}>
          <fieldset className="grid grid-cols-1 gap-4 border-0 p-0 sm:grid-cols-3" disabled={upload.isPending}>
            <legend className="sr-only">安装包信息</legend>
            <FormField label="版本号" htmlFor="release-version" required hint={versionHint} error={versionError || undefined}>
              <Input
                id="release-version"
                ref={versionInput}
                value={version}
                onChange={(event) => setVersion(event.target.value)}
                required
                maxLength={80}
                aria-invalid={Boolean(versionError)}
                placeholder="如 1.2.0"
              />
            </FormField>
            <FormField label="操作系统" htmlFor="release-platform" required error={platformError || undefined}>
              <Select
                name="platform"
                required
                disabled={upload.isPending}
                value={platform || undefined}
                onValueChange={(next) => setPlatform(next as Platform)}
              >
                <SelectTrigger
                  id="release-platform"
                  aria-label="操作系统"
                  aria-invalid={Boolean(platformError) || undefined}
                >
                  <SelectValue placeholder="选择系统">{platform ? platforms[platform] : undefined}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(platforms).map(([value, title]) => (
                    <SelectItem key={value} value={value}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField label="处理器架构" htmlFor="release-arch" required error={archError || undefined}>
              <Select
                name="arch"
                required
                disabled={upload.isPending}
                value={arch || undefined}
                onValueChange={(next) => setArch(next as Architecture)}
              >
                <SelectTrigger
                  id="release-arch"
                  aria-label="处理器架构"
                  aria-invalid={Boolean(archError) || undefined}
                >
                  <SelectValue placeholder="选择架构">{arch ? architectures[arch] : undefined}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(architectures).map(([value, title]) => (
                    <SelectItem key={value} value={value}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>

            {initial ? (
              <p className="text-xs text-muted-foreground sm:col-span-3">
                安装包：<code className="font-mono text-foreground">{initial.filename}</code>（如需替换，请创建新草稿。）
              </p>
            ) : (
              <FormField
                label="安装包文件"
                htmlFor="release-artifact"
                required
                className="sm:col-span-3"
                hint={
                  file
                    ? `${displayBytes(file.size)}。上传后服务端将计算 SHA-256。`
                    : '单个文件上限 256 MiB。'
                }
                error={artifactValidationError || undefined}
              >
                <FilePicker
                  id="release-artifact"
                  name="artifact"
                  required
                  disabled={upload.isPending}
                  file={file ?? null}
                  invalid={Boolean(artifactValidationError)}
                  placeholder="未选择安装包文件"
                  chooseLabel="选择安装包"
                  replaceLabel="更换安装包"
                  resetLabel="清除"
                  onChange={(nextFile) => {
                    setFile(nextFile ?? undefined);
                    if (upload.error) upload.reset();
                  }}
                  onReset={() => {
                    setFile(undefined);
                    if (upload.error) upload.reset();
                  }}
                />
              </FormField>
            )}

            <FormField label="发布说明（选填）" htmlFor="release-notes" className="sm:col-span-3">
              <Textarea
                id="release-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={3}
                maxLength={4000}
              />
            </FormField>
          </fieldset>

          {upload.error && (
            <Feedback title={initial ? '草稿未更新' : '安装包未上传'}>{upload.error.message}</Feedback>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" kind="primary" disabled={upload.isPending || !!fileIssue}>
              {upload.isPending ? '正在保存…' : initial ? '保存草稿' : '上传并保存草稿'}
            </Button>
            <Button disabled={upload.isPending} onClick={cancel}>
              取消
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
