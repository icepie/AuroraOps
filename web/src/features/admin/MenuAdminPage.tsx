import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertBanner, appToast, Badge, Button, cn, DialogFooter, Icon, Input, Textarea } from '../../components/ui';
import { DataTable, FilterBar, FormField, IconPicker, SearchField, SingleSelect, type DataTableColumn, type SingleSelectOption } from '../../components/patterns';
import { CatalogIcon, resolveCatalogIcon } from '../../components/icon-library';
import { FilePicker } from '../../components/bb';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import { AdminDialog, areDraftsDifferent, FormActions } from './AdminDialog';
import { Failed, Panel, StateField, Status, Unavailable, useExpired } from './index';
import * as api from './data';
import { menuDraft, menuPayload, readMenuIcon, visibleMenus, type MenuDraft } from './menu-model';

type Target = { value: api.Menu | null; pid?: number; parent?: string; buttonOnly?: boolean };
const types: Record<number, string> = { 1: '目录', 2: '页面', 3: '按钮权限' };

function MenuIcon({ item }: { item: { icon?: string; iconData?: string } }) {
  if (item.iconData && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(item.iconData)) {
    return <img className="ao-menu-icon-preview" src={item.iconData} alt="" width={20} height={20} />;
  }
  if (resolveCatalogIcon(item.icon)) {
    return <CatalogIcon name={item.icon} size={15} className="shrink-0 text-muted-foreground" />;
  }
  return <Icon name="rows" />;
}

export function MenuAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const query = useQueryClient();
  const allowed = access.can('/menu/list');
  const { editMenu } = api.adminCapabilities(access);
  const canDelete = access.isSuper && access.can('/menu/delete', 'POST');
  const [target, setTarget] = useState<Target | null>(null);
  const [deleting, setDeleting] = useState<api.Menu | null>(null);
  const [notice, setNotice] = useState('');
  const [keyword, setKeyword] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const result = useQuery({
    queryKey: ['admin-menu-list', session?.id], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.menus({ token: session!.token, signal }),
  });
  useExpired(result.error);
  const data = result.data?.list ?? [];
  const rows = useMemo(() => visibleMenus(data, keyword, collapsed), [data, keyword, collapsed]);
  function changed(message: string) {
    setTarget(null); setDeleting(null); setNotice(message); appToast.success(message);
    void query.invalidateQueries({ queryKey: ['admin-menu-list'] });
    void query.invalidateQueries({ queryKey: ['admin-grant-menu-tree'] });
    void query.invalidateQueries({ queryKey: ['workspace-access'] });
  }

  type MenuRowItem = ReturnType<typeof visibleMenus>[number];
  const columns = useMemo<DataTableColumn<MenuRowItem>[]>(() => {
    const base: DataTableColumn<MenuRowItem>[] = [
      {
        id: 'title',
        accessorFn: (r) => r.item.title,
        header: '菜单名称',
        size: 240,
        enableHiding: false,
        enableSorting: false,
        meta: { label: '菜单名称', cellClassName: 'text-foreground' },
        cell: ({ row }) => {
          const { item, depth, hasChildren } = row.original;
          const open = !collapsed.has(item.id) || Boolean(keyword.trim());
          return (
            <span className="ao-menu-name" style={{ paddingInlineStart: Math.min(depth, 6) * 14 }}>
              {hasChildren ? (
                <Button
                  className="ao-menu-disclosure"
                  size="icon"
                  kind="quiet"
                  disabled={Boolean(keyword.trim())}
                  aria-label={`${open ? '折叠' : '展开'}${item.title}`}
                  aria-expanded={open}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })
                  }
                >
                  <Icon name={open ? 'down' : 'next'} size={13} />
                </Button>
              ) : (
                <span className="ao-menu-indent" />
              )}
              <MenuIcon item={item} />
              <span className="font-medium">{item.title}</span>
              {item.builtin && <Badge pill tone="neutral">内置</Badge>}
            </span>
          );
        },
      },
      {
        id: 'type',
        accessorFn: (r) => (r.item.frameSrc ? (r.item.isFrame ? '嵌入页面' : '新窗口') : types[r.item.type] ?? '未知'),
        header: '类型',
        size: 96,
        enableSorting: false,
        meta: { label: '类型' },
      },
      {
        id: 'path',
        accessorFn: (r) => r.item.frameSrc || r.item.path || '',
        header: '路径或地址',
        size: 200,
        enableSorting: false,
        meta: { label: '路径或地址', mono: true, cellClassName: 'admin-long' },
        cell: ({ row }) => <code>{row.original.item.frameSrc || row.original.item.path || '—'}</code>,
      },
      {
        id: 'permissions',
        accessorFn: (r) => r.item.permissions || '',
        header: '权限标识',
        size: 220,
        enableSorting: false,
        meta: { label: '权限标识', mono: true, cellClassName: 'admin-long' },
        cell: ({ row }) => <code>{row.original.item.permissions || '—'}</code>,
      },
      {
        id: 'status',
        accessorFn: (r) => r.item.status,
        header: '状态',
        size: 120,
        enableSorting: false,
        meta: { label: '状态', exportValue: (r) => (r.item.status === 1 ? '启用' : '停用') },
        cell: ({ row }) => (
          <div className="admin-actions">
            <Status status={row.original.item.status} />
            {row.original.item.hidden === 1 && <Badge pill tone="neutral">隐藏</Badge>}
          </div>
        ),
      },
    ];
    if (editMenu || canDelete) {
      base.push({
        id: 'actions',
        header: '操作',
        size: 230,
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const { item, hasChildren } = row.original;
          return (
            <div className="admin-actions justify-end">
              {editMenu && !item.builtin && !item.protected && <Button onClick={() => { setNotice(''); setTarget({ value: item }); }}>编辑</Button>}
              {editMenu && item.type === 1 && <Button onClick={() => { setNotice(''); setTarget({ value: null, pid: item.id, parent: item.title }); }}>新增子项</Button>}
              {editMenu && item.type === 2 && !item.frameSrc && (
                <Button onClick={() => { setNotice(''); setTarget({ value: null, pid: item.id, parent: item.title, buttonOnly: true }); }}>
                  新增按钮权限
                </Button>
              )}
              {canDelete && item.builtin === false && item.protected === false && !hasChildren && (
                <Button kind="destructive" onClick={() => { setNotice(''); setDeleting(item); }}>删除</Button>
              )}
            </div>
          );
        },
      });
    }
    return base;
  }, [canDelete, collapsed, editMenu, keyword]);

  return <Panel title="菜单管理" subtitle="按层级管理菜单、外部入口和按钮权限。"
    actions={editMenu && <Button kind="primary" onClick={() => { setTarget({ value: null, parent: '根目录' }); setNotice(''); }}>新增菜单</Button>}>
    {notice && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>{notice}</AlertBanner>}
    {target && editMenu && session && <MenuEditor key={target.value?.id ?? 'new:' + target.pid} target={target} token={session.token}
      cancel={() => setTarget(null)} done={() => changed('菜单已保存。')} />}
    {deleting && canDelete && session && <MenuDelete value={deleting} token={session.token}
      cancel={() => setDeleting(null)} done={() => changed('菜单已删除。')} />}
    {!allowed ? <Unavailable /> : (
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.item.id)}
        ariaLabel="菜单层级表格"
        storageKey="admin-menus-table"
        enableColumnResizing
        exportFileName="auroraops-menus"
        minWidthClassName="min-w-[820px]"
        loading={result.isPending}
        refreshing={result.isFetching}
        onRefresh={() => void result.refetch()}
        error={result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> : undefined}
        empty={{ title: keyword.trim() ? '没有匹配的菜单' : '暂无菜单', filtered: Boolean(keyword.trim()) }}
        toolbar={
          <FilterBar onSubmit={(e) => e.preventDefault()}>
            <SearchField
              value={keyword}
              onChange={setKeyword}
              onClear={() => setKeyword('')}
              placeholder="名称、路径或权限…"
              ariaLabel="搜索菜单"
            />
            <Button onClick={() => setCollapsed(new Set())} disabled={Boolean(keyword.trim()) || collapsed.size === 0}>
              全部展开
            </Button>
            <Button
              onClick={() => setCollapsed(new Set(api.flatten(data).filter(({ item }) => item.children?.length).map(({ item }) => item.id)))}
              disabled={Boolean(keyword.trim())}
            >
              全部折叠
            </Button>
          </FilterBar>
        }
      />
    )}
  </Panel>;
}

function Toggle({ label, hint, checked, disabled, onChange }: {
  label: string; hint?: string; checked: boolean; disabled?: boolean; onChange(value: number): void;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="ao-admin-toggle">
      <div className="ao-admin-toggle-copy">
        <span id={labelId} className="ao-admin-toggle-label">{label}</span>
        {hint && <span id={hintId} className="ao-admin-toggle-hint">{hint}</span>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        data-state={checked ? 'checked' : 'unchecked'}
        disabled={disabled}
        className="ao-switch"
        onClick={() => onChange(checked ? 0 : 1)}
      >
        <span aria-hidden="true" className="ao-switch-thumb" />
      </button>
    </div>
  );
}

const FRAME_MODE_OPTIONS: readonly SingleSelectOption<number>[] = [
  { value: 0, label: '新窗口' },
  { value: 1, label: '沙盒嵌入' },
];

export function MenuEditor({ target, token, cancel, done }: { target: Target; token: string; cancel(): void; done(): void }) {
  const { value } = target;
  const formId = useId();
  const original = useRef({ ...menuDraft(value, target.pid), ...(target.buttonOnly ? { type: 3 } : {}) });
  const [draft, setDraft] = useState(original.current);
  const [validation, setValidation] = useState('');
  const [uploading, setUploading] = useState(false);
  const save = useMutation({ mutationFn: (payload: object) => api.writeMenu(token, payload), onSuccess: done });
  useExpired(save.error);
  const current = Boolean(value?.builtin || value?.protected);
  const protectedMenu = value?.protected ?? false;
  const editLink = draft.type === 2 && !current && (!value || Boolean(value.frameSrc));
  function assign<K extends keyof MenuDraft>(field: K, next: MenuDraft[K]) {
    setValidation('');
    setDraft((prev) => ({ ...prev, [field]: next }));
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    setValidation(''); setUploading(true);
    try {
      const dataURL = await readMenuIcon(file);
      setDraft((prev) => ({ ...prev, icon: '', iconData: dataURL }));
    } catch (error) {
      setValidation(error instanceof Error ? error.message : '读取图标失败。');
    } finally {
      setUploading(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || uploading) return;
    const result = menuPayload(value, draft);
    if (!result.value) return setValidation(result.error);
    setValidation('');
    save.mutate(result.value);
  }
  const menuTypeOptions: SingleSelectOption<number>[] = [
    { value: 1, label: '目录' },
    { value: 2, label: value && !value.frameSrc ? '内部页面' : '外部页面' },
    ...(Boolean(draft.pid) || draft.type === 3 ? [{ value: 3, label: '按钮权限' }] : []),
  ];
  const busy = save.isPending || uploading;
  const caption = target.parent
    ? `上级菜单：${target.parent}`
    : value
      ? '调整菜单显示信息、入口配置与启用状态。'
      : '创建菜单目录、外部入口或按钮权限。';
  return <AdminDialog title={value ? `编辑菜单：${value.title}` : '新增菜单'} wide
    caption={caption}
    onClose={cancel} pending={busy} dirty={areDraftsDifferent(original.current, draft)}>
    <form className="admin-editor ao-menu-editor" onSubmit={submit}>
      {validation && (
        <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
          {validation}
        </AlertBanner>
      )}
      {save.error && <Failed error={save.error} />}

      <fieldset className="ao-form-section" disabled={busy}>
        <div className="ao-form-section-head">
          <h3 className="ao-form-section-title">基本信息</h3>
          {current && <Badge pill tone="neutral">内置保护</Badge>}
        </div>
        <div className="ao-form-grid ao-menu-details">
          <FormField label="菜单名称" htmlFor={`${formId}-title`} required>
            <Input
              id={`${formId}-title`}
              value={draft.title}
              required
              maxLength={64}
              placeholder="如：巡检看板"
              onChange={(e) => assign('title', e.target.value)}
            />
          </FormField>
          <SingleSelect
            label="菜单类型"
            value={draft.type}
            options={menuTypeOptions}
            disabled={Boolean(value || target.buttonOnly) || busy}
            hint={value ? '创建后不可变更类型' : undefined}
            onValueChange={(nextType) => assign('type', nextType)}
          />
          <FormField
            label="菜单标识"
            htmlFor={`${formId}-name`}
            required={!current}
            hint={current ? '内置菜单标识不可修改' : '字母开头，支持字母、数字、下划线或短横线'}
          >
            <Input
              id={`${formId}-name`}
              className="font-mono"
              value={draft.name}
              required={!current}
              maxLength={64}
              readOnly={current}
              placeholder="如：ops_board"
              onChange={(e) => assign('name', e.target.value)}
            />
          </FormField>
          {draft.type !== 3 && (
            <FormField
              label="路径"
              htmlFor={`${formId}-path`}
              hint={current ? '内置路由路径不可修改' : '小写英文、数字、横线或下划线'}
            >
              <Input
                id={`${formId}-path`}
                className="font-mono"
                value={draft.path}
                maxLength={200}
                readOnly={current}
                placeholder="release-notes"
                onChange={(e) => assign('path', e.target.value)}
              />
            </FormField>
          )}
          <FormField label="排序" htmlFor={`${formId}-sort`} required hint="数值越小排序越靠前">
            <Input
              id={`${formId}-sort`}
              className="tabular-nums"
              required
              type="number"
              min={0}
              max={999999}
              step={1}
              value={draft.sort}
              onChange={(e) => assign('sort', Number(e.target.value))}
            />
          </FormField>
          <StateField value={draft.status} onChange={(status) => assign('status', status)} disabled={protectedMenu || busy} />
          {editLink && <>
            <FormField
              label="HTTPS 地址"
              htmlFor={`${formId}-frame`}
              required
              className="ao-form-full-row"
              hint="仅支持标准 HTTPS 链接，请勿在地址中包含账号或密码"
            >
              <Input
                id={`${formId}-frame`}
                className="font-mono"
                type="url"
                required
                maxLength={255}
                value={draft.frameSrc}
                onChange={(e) => assign('frameSrc', e.target.value)}
                placeholder="https://example.com"
              />
            </FormField>
            <SingleSelect
              label="打开方式"
              value={draft.isFrame}
              options={FRAME_MODE_OPTIONS}
              disabled={busy}
              hint={draft.isFrame === 1 ? '部分站点禁止嵌入，遇到拦截时改用新窗口。' : '将在浏览器新标签页打开目标地址。'}
              onValueChange={(isFrame) => assign('isFrame', isFrame)}
            />
          </>}
        </div>
      </fieldset>

      <fieldset disabled={busy} className="ao-form-section ao-form-section-card">
        <h3 className="ao-form-section-title">显示与行为</h3>
        <div className="ao-menu-switch-list">
          <Toggle
            label="从导航隐藏"
            hint="隐藏后不在左侧导航栏显示，但仍可通过路由或权限规则访问"
            checked={draft.hidden === 1}
            disabled={protectedMenu}
            onChange={(v) => assign('hidden', v)}
          />
          {draft.type === 1 && (
            <Toggle
              label="总是显示目录"
              hint="即使仅包含单个子项，也保留当前分组目录层级"
              checked={draft.alwaysShow === 1}
              onChange={(v) => assign('alwaysShow', v)}
            />
          )}
        </div>
        <p className="ao-form-section-note">
          {protectedMenu ? '此入口是内置管理入口，不能隐藏或停用。' : '隐藏只影响导航；停用会移除这个条目本身授予的权限。'}
        </p>
      </fieldset>

      {!current && draft.type === 3 && (
        <FormField
          label="接口权限（选填，每行一项）"
          htmlFor={`${formId}-perms`}
          hint="绑定后端接口规则，格式如 GET:/member/list；留空则仅作前端按钮标识。"
        >
          <Textarea
            id={`${formId}-perms`}
            className="font-mono"
            rows={3}
            spellCheck={false}
            value={draft.permissions}
            maxLength={4096}
            disabled={busy}
            onChange={(e) => assign('permissions', e.target.value)}
            placeholder="GET:/member/list"
          />
        </FormField>
      )}

      <fieldset className="ao-form-section ao-form-section-card ao-menu-icon-picker" disabled={busy}>
        <div className="ao-form-section-head">
          <h3 className="ao-form-section-title">菜单图标</h3>
          {(draft.icon || draft.iconData) && (
            <Button
              kind="quiet"
              onClick={() => setDraft((prev) => ({ ...prev, icon: '', iconData: '' }))}
            >
              清除图标
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <IconPicker
            variant="field"
            defaultCategory="all"
            ariaLabel="选择内置菜单图标"
            value={draft.icon}
            fallbackIcon="rows"
            customPreviewUrl={draft.iconData || undefined}
            clearLabel="清除图标"
            disabled={busy}
            className="min-w-44"
            onChange={(key) => setDraft((prev) => ({ ...prev, icon: key, iconData: '' }))}
            onClearAll={() => setDraft((prev) => ({ ...prev, icon: '', iconData: '' }))}
          />
          <div className="min-w-0 flex-1">
            <FilePicker
              ariaLabel="上传菜单图标"
              accept="image/png,image/jpeg"
              placeholder="或上传自定义图标（PNG / JPEG，≤ 128px）"
              statusText={draft.iconData ? '已上传自定义图标' : undefined}
              busy={uploading}
              showReset={false}
              clearInputAfterSelect
              onChange={(file) => { if (file) void upload(file); }}
            />
          </div>
        </div>
      </fieldset>

      <details className="ao-menu-advanced" open={Boolean(draft.remark)}>
        <summary>备注（选填）</summary>
        <FormField label="备注说明" htmlFor={`${formId}-remark`}>
          <Textarea
            id={`${formId}-remark`}
            rows={2}
            value={draft.remark}
            maxLength={255}
            disabled={busy}
            placeholder="补充菜单用途或维护说明（选填）"
            onChange={(e) => assign('remark', e.target.value)}
          />
        </FormField>
      </details>

      <FormActions saving={busy} cancel={cancel} text="保存菜单" />
    </form>
  </AdminDialog>;
}

function MenuDelete({ value, token, cancel, done }: { value: api.Menu; token: string; cancel(): void; done(): void }) {
  const action = useMutation({ mutationFn: () => api.removeMenu(token, value.id), onSuccess: done });
  useExpired(action.error);
  return <AdminDialog title={`删除菜单：${value.title}`} caption="删除后将同步失效关联导航入口。" onClose={cancel} pending={action.isPending}>
    <section className="admin-editor" aria-label="确认删除菜单">
      <div className="ao-confirm-body">
        <p className="ao-confirm-copy">确定要删除菜单「{value.title}」吗？</p>
        <p className="ao-confirm-hint">此操作无法撤回。仍被角色引用或包含子项的菜单无法删除。</p>
      </div>
      {action.error && <Failed error={action.error} />}
      <DialogFooter className="admin-actions ao-dialog-footer">
        <Button data-dialog-focus onClick={cancel} disabled={action.isPending}>取消</Button>
        <Button kind="destructive" className={cn('ao-menu-delete')} onClick={() => action.mutate()} disabled={action.isPending}>
          {action.isPending ? '正在删除…' : '确认删除'}
        </Button>
      </DialogFooter>
    </section>
  </AdminDialog>;
}
