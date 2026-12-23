import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import {
  AlertBanner,
  appToast,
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
  deleteRelease,
  displayBytes,
  displayDate,
  getAdminReleases,
  platforms,
  publicReleasesKey,
  pushReleaseUpdate,
  setReleasePublication,
  updateDraft,
  versionHint,
  type Architecture,
  type ClientRelease,
  type DraftMetadata,
  type Platform,
  type ReleaseAction,
} from './data';
import { isExpiredMutation, notifyExpiredMutation } from '../settings/mutation-notices';
import './releases.css';

export function ReleaseAdminPage() {
  const { isSuper } = useAccess();
  const { session } = useSession();
  if (!isSuper || !session) {
    return (
      <PageShell>
        <PageHeader title="客户端版本" subtitle="上传安装包生成草稿，确认后再发布到公开下载页。" />
        <PageContent size="narrow">
          <Feedback title="没有访问权限">仅超级管理员可管理客户端版本。如需发布，请联系超级管理员。</Feedback>
        </PageContent>
      </PageShell>
    );
  }
  return <ReleaseManager token={session.token} />;
}

function ReleaseManager({ token }: { token: string }) {
  const { invalidate } = useSession();
  const query = useQueryClient();
  const [confirmation, setConfirmation] = useState<{ item: ClientRelease; action: ReleaseAction | 'delete' }>();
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
    mutationFn: async ({ item, action }: { item: ClientRelease; action: ReleaseAction | 'delete' }) => {
      if (action === 'delete') {
        await deleteRelease(token, item.id);
        return { deleted: true as const, item };
      }
      const updated = await setReleasePublication(token, item.id, action);
      return { deleted: false as const, item: updated };
    },
    onSuccess: async (res) => {
      setConfirmation(undefined);
      if (res.deleted) {
        appToast.success(`${res.item.filename} (${res.item.version}) 已永久删除。`, {
          id: `release-delete-${res.item.id}`,
        });
      } else {
        appToast.success(
          res.item.published
            ? `${res.item.filename} 已发布，公开下载页已可获取。`
            : `${res.item.filename} 已下架，公开下载页和原链接已停止提供下载。`,
          { id: `release-publication-${res.item.id}` },
        );
      }
      await refresh();
    },
    onError: (error) => notifyExpiredMutation(error, invalidate),
  });

  const expired = isExpiredMutation(listing.error);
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
        subtitle="上传安装包生成草稿，确认后再发布到公开下载页。"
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
        {editor && (
          <DraftEditor
            token={token}
            initial={editor === 'new' ? undefined : editor}
            cancel={closeForm}
            onSaved={async (item) => {
              closeForm();
              appToast.success(`${item.filename} ${editor === 'new' ? '已存为草稿。核对无误后点击「发布」即可公开下载' : '草稿已更新'}。`, { id: `release-draft-${item.id}` });
              await refresh();
            }}
          />
        )}

        {listing.isPending ? (
          <Card>
            <PendingRows label="正在加载版本列表" />
          </Card>
        ) : listing.isError ? (
          <Feedback title="无法加载版本列表" retry={() => void listing.refetch()}>
            {listing.error.message}
          </Feedback>
        ) : !listing.data.length ? (
          <Card>
            <Empty title="暂无客户端版本" text="点击右上角「上传新版本」添加安装包草稿，核对后再发布到下载页。" />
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
                              setConfirmation({ item, action: item.published ? 'unpublish' : 'publish' });
                            }}
                          >
                            {item.published ? '下架' : '发布'}
                          </Button>
                          {item.published && (
                            <Button
                              kind="primary"
                              disabled={publication.isPending || !!confirmation || showForm}
                              onClick={async () => {
                                try {
                                  const res = await pushReleaseUpdate(token, item.id);
                                  appToast.success(
                                    res.pushed > 0
                                      ? `已向 ${res.pushed} 台在线匹配设备推送更新`
                                      : `未找到在线匹配设备（跳过 ${res.skipped} 台）`,
                                  );
                                } catch (e) {
                                  appToast.error(e instanceof Error ? e.message : '推送失败');
                                }
                              }}
                            >
                              推送到在线设备
                            </Button>
                          )}
                          <Button
                            kind="quiet"
                            disabled={publication.isPending || !!confirmation || showForm}
                            onClick={() => {
                              publication.reset();
                              setConfirmation({ item, action: 'delete' });
                            }}
                          >
                            删除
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
                          error={isExpiredMutation(publication.error) ? undefined : publication.error?.message}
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
  target: { item: ClientRelease; action: ReleaseAction | 'delete' };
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
  const isDelete = target.action === 'delete';
  return (
    <AlertBanner
      tone={publish ? 'info' : 'warning'}
      title={isDelete ? '确认永久删除该版本？' : publish ? '确认发布该版本？' : '确认下架该版本？'}
      aria-label={isDelete ? '确认删除' : publish ? '确认发布' : '确认下架'}
      action={
        <>
          <Button ref={cancelButton} disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button kind={publish ? 'primary' : 'destructive'} disabled={busy} onClick={confirm}>
            {busy ? '处理中…' : isDelete ? '确认删除' : publish ? '确认发布' : '确认下架'}
          </Button>
        </>
      }
    >
      <p>
        {isDelete
          ? `删除后将移除 ${target.item.filename} (${target.item.version}) 的记录与安装包文件，且不可恢复。`
          : publish
            ? '发布后，访问下载页的用户均可下载该安装包并查看发布说明。'
            : '下架后将从下载页移除，原下载链接随即失效；后续可随时重新发布。'}
      </p>
      {error && <p role="alert" className="mt-1 text-destructive-text">{error}</p>}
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
      notifyExpiredMutation(error, invalidate);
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
        <CardTitle>{initial ? '编辑版本草稿' : '上传新版本草稿'}</CardTitle>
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
                当前文件：<code className="font-mono text-foreground">{initial.filename}</code>（如需更换文件，请取消后点击「上传新版本」新建草稿。）
              </p>
            ) : (
              <FormField
                label="安装包文件"
                htmlFor="release-artifact"
                required
                className="sm:col-span-3"
                hint={
                  file
                    ? `文件大小 ${displayBytes(file.size)}，上传后自动生成校验值。`
                    : '支持单个安装包，不超过 256 MiB。'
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
                  placeholder="请选择要上传的安装包"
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
                placeholder="填写本次更新内容、适用环境或安装注意事项"
                rows={3}
                maxLength={4000}
              />
            </FormField>
          </fieldset>

          {upload.error && !isExpiredMutation(upload.error) && (
            <Feedback title={initial ? '保存失败' : '上传失败'}>{upload.error.message}</Feedback>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" kind="primary" disabled={upload.isPending || !!fileIssue}>
              {upload.isPending ? (initial ? '正在保存…' : '正在上传…') : initial ? '保存草稿' : '上传并存为草稿'}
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
