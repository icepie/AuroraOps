/* Modern reusable DataTable powered by @tanstack/react-table v9 with getbb visual aesthetics.
 * Features: sorting (client/server), column visibility (persisted), density switcher,
 * sticky header & pinned columns, drag column resizing, row selection + bulk bar,
 * native tree/expandable rows, Excel (.xlsx) & UTF-8 CSV export, and unified loading/error/empty/pagination states. */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  useTable,
  type ColumnPinningPosition,
  type ColumnPinningState,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type ExpandedState,
  type RowData,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Icon,
  IconButton,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  PendingRows,
  Tooltip,
  cn,
} from '../../ui';
import { PaginationBar } from '../PaginationBar';
import { SearchField } from '../FilterBar';
import { useWorkspace } from '../../../state/workspace';
import { DataTableMobileCards } from './DataTableMobileCards';
import { buildCsvContent, downloadCsvFile } from './csv';
import {
  describeExportScope,
  resolveExportColumns,
  resolveExportRows,
} from './export-scope';
import { buildXlsxBlob, downloadXlsxFile } from './xlsx';
import {
  dataTableFeatures,
  type DataTableColumn,
  type DataTableColumnMeta,
  type DataTableDensity,
  type DataTableFeatures,
  type DataTableProps,
} from './types';

interface StoredPrefs {
  density?: DataTableDensity;
  visibility?: ColumnVisibilityState;
}

function readStoredPrefs(storageKey?: string): StoredPrefs {
  if (!storageKey || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`auroraops:table:${storageKey}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredPrefs(storageKey: string | undefined, prefs: StoredPrefs) {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`auroraops:table:${storageKey}`, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const MOBILE_CARDS_QUERY = '(max-width: 767px)';
function subscribeMobileCards(onChange: () => void) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(MOBILE_CARDS_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
function isMobileCardsViewport() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_CARDS_QUERY).matches;
}
function isServerMobileCards() {
  return false;
}

const densityPadding: Record<DataTableDensity, string> = {
  compact: 'py-1.5',
  comfortable: 'py-2.5',
  spacious: 'py-3.5',
};

const densityLabels: Record<DataTableDensity, string> = {
  compact: '紧凑',
  comfortable: '标准',
  spacious: '宽松',
};

function alignClass(align?: 'left' | 'center' | 'right') {
  if (align === 'right') return 'text-right';
  if (align === 'center') return 'text-center';
  return 'text-left';
}

export function DataTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  ariaLabel = '数据表格',
  storageKey,
  bordered = true,
  defaultDensity = 'comfortable',
  density: controlledDensity,
  onDensityChange,
  stickyHeader = true,
  maxHeight,
  searchable = false,
  searchPlaceholder = '快速筛选当前表格…',
  enableColumnVisibility = true,
  enableDensity = true,
  enableColumnResizing = false,
  selectable = false,
  rowSelection: controlledRowSelection,
  onRowSelectionChange,
  bulkActions,
  exportFileName,
  exportSheetName,
  exportTreeScope = 'expanded',
  getSubRows,
  defaultExpanded = true,
  renderSubRow,
  manualSorting = false,
  sorting: controlledSorting,
  onSortingChange,
  toolbar,
  toolbarActions,
  hideToolbar = false,
  onRefresh,
  refreshing = false,
  loading = false,
  loadingLabel = '正在加载数据',
  error,
  empty,
  pagination,
  minWidthClassName = 'min-w-[600px]',
  mobileView = 'auto',
  className,
}: DataTableProps<TData>) {
  const stored = useMemo(() => readStoredPrefs(storageKey), [storageKey]);
  const globalCompact = useWorkspace((s) => s.compactRows);
  const isNarrowViewport = useSyncExternalStore(
    subscribeMobileCards,
    isMobileCardsViewport,
    isServerMobileCards,
  );

  const [internalDensity, setInternalDensity] = useState<DataTableDensity>(
    stored.density ?? defaultDensity,
  );
  const density = controlledDensity ?? (globalCompact ? 'compact' : internalDensity);

  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const [scrollEdge, setScrollEdge] = useState({ left: false, right: false, top: false });

  const updateScrollEdge = useCallback(() => {
    const el = scrollWrapRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    const top = el.scrollTop > 2;
    setScrollEdge((prev) =>
      prev.left === left && prev.right === right && prev.top === top ? prev : { left, right, top },
    );
  }, []);

  useEffect(() => {
    updateScrollEdge();
    const el = scrollWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateScrollEdge);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollEdge, data.length]);

  const [internalSorting, setInternalSorting] = useState<SortingState>([]);
  const sorting = controlledSorting ?? internalSorting;

  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>(
    stored.visibility ?? {},
  );
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [internalRowSelection, setInternalRowSelection] = useState<RowSelectionState>({});
  const rowSelection = controlledRowSelection ?? internalRowSelection;
  const [globalFilter, setGlobalFilter] = useState('');
  const [expanded, setExpanded] = useState<ExpandedState>(
    getSubRows && defaultExpanded ? true : {},
  );
  const [exporting, setExporting] = useState(false);

  // Sync persisted column visibility & density
  useEffect(() => {
    if (!storageKey) return;
    writeStoredPrefs(storageKey, {
      density: internalDensity,
      visibility: columnVisibility,
    });
  }, [storageKey, internalDensity, columnVisibility]);

  // Clear uncontrolled selection when data reference changes drastically
  useEffect(() => {
    if (controlledRowSelection === undefined) {
      setInternalRowSelection({});
    }
  }, [data, controlledRowSelection]);

  const handleDensityChange = (next: DataTableDensity) => {
    if (controlledDensity === undefined) setInternalDensity(next);
    onDensityChange?.(next);
  };

  const hasExpandColumn = Boolean(renderSubRow || getSubRows);

  // Compute declarative column pinning from column meta.pin
  const columnPinning = useMemo<ColumnPinningState>(() => {
    const start: string[] = [];
    const end: string[] = [];
    if (selectable) start.push('__select__');
    if (hasExpandColumn) start.push('__expand__');
    for (const col of columns) {
      const colId =
        col.id ??
        ('accessorKey' in col && typeof col.accessorKey === 'string' ? col.accessorKey : undefined);
      if (!colId) continue;
      if (col.meta?.pin === 'left') start.push(colId);
      else if (col.meta?.pin === 'right') end.push(colId);
    }
    return { start, end };
  }, [columns, selectable, hasExpandColumn]);

  // Prepend selection / expand system columns when enabled
  const resolvedColumns = useMemo<DataTableColumn<TData>[]>(() => {
    const prefix: DataTableColumn<TData>[] = [];
    if (selectable) {
      prefix.push({
        id: '__select__',
        size: 40,
        minSize: 40,
        maxSize: 40,
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        meta: { label: '选择', align: 'center', pin: 'left', excludeFromExport: true },
        header: ({ table }) => (
          <Checkbox
            aria-label="全选当前页"
            checked={table.getIsAllRowsSelected()}
            indeterminate={table.getIsSomeRowsSelected()}
            onCheckedChange={(checked) => table.toggleAllRowsSelected(checked)}
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label={`选择第 ${row.index + 1} 行`}
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            indeterminate={row.getIsSomeSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked)}
          />
        ),
      });
    }
    if (hasExpandColumn) {
      const treeOnly = Boolean(getSubRows && !renderSubRow);
      prefix.push({
        id: '__expand__',
        size: 36,
        minSize: 36,
        maxSize: 36,
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        meta: { label: '展开', align: 'center', pin: 'left', excludeFromExport: true },
        header: () => null,
        cell: ({ row }) =>
          row.getCanExpand() ? (
            <Button
              size="icon"
              kind="quiet"
              className="size-6"
              style={treeOnly && row.depth > 0 ? { marginInlineStart: Math.min(row.depth, 6) * 12 } : undefined}
              aria-label={
                renderSubRow
                  ? row.getIsExpanded()
                    ? '收起详情'
                    : '展开详情'
                  : row.getIsExpanded()
                    ? '收起子行'
                    : '展开子行'
              }
              aria-expanded={row.getIsExpanded()}
              onClick={row.getToggleExpandedHandler()}
            >
              <Icon name={row.getIsExpanded() ? 'down' : 'next'} size={13} />
            </Button>
          ) : null,
      });
    }
    return [...prefix, ...columns];
  }, [columns, selectable, hasExpandColumn, getSubRows, renderSubRow]);

  const table = useTable<DataTableFeatures, TData>({
    features: dataTableFeatures,
    data,
    columns: resolvedColumns,
    getRowId,
    getSubRows,
    getRowCanExpand: renderSubRow ? () => true : undefined,
    manualSorting,
    enableColumnResizing,
    columnResizeMode: 'onChange',
    enableRowSelection: selectable,
    state: {
      sorting,
      columnVisibility,
      columnSizing,
      columnPinning,
      rowSelection,
      globalFilter,
      expanded,
    },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      if (controlledSorting === undefined) setInternalSorting(next);
      onSortingChange?.(next);
    },
    onColumnVisibilityChange: setColumnVisibility,
    onColumnSizingChange: setColumnSizing,
    onRowSelectionChange: (updater) => {
      const next = typeof updater === 'function' ? updater(rowSelection) : updater;
      if (controlledRowSelection === undefined) setInternalRowSelection(next);
      onRowSelectionChange?.(next);
    },
    onGlobalFilterChange: setGlobalFilter,
    onExpandedChange: setExpanded,
  });

  const rows = table.getRowModel().rows;
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const toggleableColumns = table
    .getAllLeafColumns()
    .filter((col) => col.getCanHide());
  const selectedRows = selectable
    ? table.getSelectedRowModel().rows.map((r) => r.original)
    : [];
  const hiddenCount = toggleableColumns.filter((col) => !col.getIsVisible()).length;

  const isTreeMode = Boolean(getSubRows);
  const showUtilityBar =
    !hideToolbar &&
    Boolean(
      toolbar ||
        toolbarActions ||
        searchable ||
        isTreeMode ||
        (enableColumnVisibility && toggleableColumns.length > 0) ||
        enableDensity ||
        exportFileName ||
        onRefresh ||
        selectedRows.length > 0,
    );

  const exportRows = exportFileName ? resolveExportRows(table, isTreeMode, exportTreeScope) : [];
  const exportCols = exportFileName ? resolveExportColumns(visibleLeafColumns, exportRows) : [];
  const exportDisabled = loading || exporting || exportRows.length === 0 || exportCols.length === 0;
  const exportScope = describeExportScope({
    isTreeMode,
    exportTreeScope,
    rowCount: exportRows.length,
    columnCount: exportCols.length,
  });

  function handleExportCsv() {
    if (!exportFileName || exportDisabled) return;
    const csv = buildCsvContent(
      exportRows.map((r) => r.original),
      exportCols,
    );
    downloadCsvFile(exportFileName, csv);
  }

  async function handleExportXlsx() {
    if (!exportFileName || exportDisabled) return;
    setExporting(true);
    try {
      const blob = await buildXlsxBlob(
        exportRows.map((r) => r.original),
        exportCols,
        { sheetName: exportSheetName ?? ariaLabel ?? exportFileName },
      );
      downloadXlsxFile(exportFileName, blob);
    } finally {
      setExporting(false);
    }
  }

  function pinnedCellStyle(pin: ColumnPinningPosition, offset: number): CSSProperties | undefined {
    if (pin === 'start') return { position: 'sticky', left: offset, zIndex: 2 };
    if (pin === 'end') return { position: 'sticky', right: offset, zIndex: 2 };
    return undefined;
  }

  const content = (
    <div className={cn('min-w-0', className)}>
      {showUtilityBar && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam px-4 py-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {selectedRows.length > 0 ? (
              <div
                role="status"
                className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-raised-solid px-2.5 py-1 text-xs"
              >
                <span className="font-medium text-foreground tabular-nums">
                  已选 {selectedRows.length} 项
                </span>
                {bulkActions?.(selectedRows, () => {
                  if (controlledRowSelection === undefined) setInternalRowSelection({});
                  onRowSelectionChange?.({});
                })}
                <Button
                  kind="quiet"
                  className="h-6 px-2 text-xs"
                  onClick={() => {
                    if (controlledRowSelection === undefined) setInternalRowSelection({});
                    onRowSelectionChange?.({});
                  }}
                >
                  清除选择
                </Button>
              </div>
            ) : (
              <>
                {toolbar}
                {searchable && (
                  <SearchField
                    value={globalFilter}
                    onChange={setGlobalFilter}
                    onClear={() => setGlobalFilter('')}
                    placeholder={searchPlaceholder}
                    ariaLabel={searchPlaceholder}
                  />
                )}
              </>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {isTreeMode && (
              <>
                <Button
                  kind="quiet"
                  onClick={() => table.toggleAllRowsExpanded(true)}
                  disabled={table.getIsAllRowsExpanded() || !table.getCanSomeRowsExpand()}
                >
                  全部展开
                </Button>
                <Button
                  kind="quiet"
                  onClick={() => table.toggleAllRowsExpanded(false)}
                  disabled={
                    (!table.getIsSomeRowsExpanded() && !table.getIsAllRowsExpanded()) ||
                    !table.getCanSomeRowsExpand()
                  }
                >
                  全部折叠
                </Button>
              </>
            )}

            {toolbarActions}

            {enableColumnVisibility && toggleableColumns.length > 0 && (
              <MenuRoot>
                <Tooltip label="自定义显示列">
                  <MenuTrigger asChild>
                    <Button kind="quiet" aria-label="列显示设置">
                      <Icon name="columns" size={14} />
                      <span className="hidden sm:inline">列设置</span>
                      {hiddenCount > 0 && (
                        <span className="rounded bg-surface-recessed px-1 text-[10px] text-muted-foreground tabular-nums">
                          -{hiddenCount}
                        </span>
                      )}
                    </Button>
                  </MenuTrigger>
                </Tooltip>
                <MenuContent align="end" className="min-w-44">
                  <MenuLabel className="menu-label">显示列</MenuLabel>
                  {toggleableColumns.map((col) => {
                    const meta = col.columnDef.meta as DataTableColumnMeta<TData> | undefined;
                    const label =
                      meta?.label ??
                      (typeof col.columnDef.header === 'string' ? col.columnDef.header : col.id);
                    const visible = col.getIsVisible();
                    return (
                      <MenuItem
                        key={col.id}
                        onSelect={(event) => {
                          event.preventDefault();
                          col.toggleVisibility(!visible);
                        }}
                      >
                        <span className="menu-check">
                          {visible && <Icon name="check" size={13} />}
                        </span>
                        <span className="truncate">{label}</span>
                      </MenuItem>
                    );
                  })}
                  {hiddenCount > 0 && (
                    <>
                      <MenuSeparator className="menu-seam" />
                      <MenuItem onSelect={() => setColumnVisibility({})}>
                        重置全部列
                      </MenuItem>
                    </>
                  )}
                </MenuContent>
              </MenuRoot>
            )}

            {enableDensity && (
              <MenuRoot>
                <Tooltip label="行高密度">
                  <MenuTrigger asChild>
                    <Button kind="quiet" size="icon" aria-label="切换表格密度">
                      <Icon name="rows" size={14} />
                    </Button>
                  </MenuTrigger>
                </Tooltip>
                <MenuContent align="end">
                  <MenuLabel className="menu-label">行高密度</MenuLabel>
                  <MenuGroup
                    value={density}
                    onValueChange={(value) => {
                      if (value === 'compact' || value === 'comfortable' || value === 'spacious') {
                        handleDensityChange(value);
                      }
                    }}
                  >
                    {(['compact', 'comfortable', 'spacious'] as const).map((key) => (
                      <MenuRadioItem key={key} value={key}>
                        {densityLabels[key]}
                      </MenuRadioItem>
                    ))}
                  </MenuGroup>
                </MenuContent>
              </MenuRoot>
            )}

            {exportFileName && (
              <MenuRoot>
                {exportDisabled ? (
                  <MenuTrigger asChild>
                    <Button
                      kind="quiet"
                      aria-label={exportScope.triggerLabel}
                      disabled
                    >
                      <Icon name="export" size={14} />
                      <span className="hidden sm:inline">{exporting ? '导出中…' : '导出'}</span>
                    </Button>
                  </MenuTrigger>
                ) : (
                  <Tooltip label={exportScope.tooltip}>
                    <MenuTrigger asChild>
                      <Button
                        kind="quiet"
                        aria-label={exportScope.triggerLabel}
                      >
                        <Icon name="export" size={14} />
                        <span className="hidden sm:inline">导出</span>
                      </Button>
                    </MenuTrigger>
                  </Tooltip>
                )}
                <MenuContent align="end" className="min-w-64">
                  <MenuLabel className="menu-label">导出当前页数据</MenuLabel>
                  <p className="px-2 pb-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {exportScope.scopeSummary}
                  </p>
                  <MenuSeparator className="menu-seam" />
                  <MenuItem
                    disabled={exportDisabled}
                    onSelect={() => {
                      void handleExportXlsx();
                    }}
                  >
                    <Icon name="file" size={14} className="shrink-0 text-muted-foreground" />
                    <span>导出 Excel (.xlsx)</span>
                  </MenuItem>
                  <MenuItem
                    disabled={exportDisabled}
                    onSelect={handleExportCsv}
                  >
                    <Icon name="export" size={14} className="shrink-0 text-muted-foreground" />
                    <span>导出 CSV (.csv)</span>
                  </MenuItem>
                </MenuContent>
              </MenuRoot>
            )}

            {onRefresh && (
              <IconButton
                icon="refresh"
                label="刷新数据"
                disabled={refreshing}
                spinning={refreshing}
                onClick={onRefresh}
              />
            )}
          </div>
        </div>
      )}

      {loading ? (
        <PendingRows label={loadingLabel} />
      ) : error ? (
        <div className="p-4">{error}</div>
      ) : !isTreeMode && (mobileView === 'cards' || (mobileView === 'auto' && isNarrowViewport)) ? (
        <DataTableMobileCards
          rows={rows}
          renderCell={(cell) => <table.FlexRender cell={cell} />}
          selectable={selectable}
          empty={empty}
          hasFilter={Boolean(globalFilter.trim())}
          onClearFilter={() => setGlobalFilter('')}
        />
      ) : (
        <div
          ref={scrollWrapRef}
          onScroll={updateScrollEdge}
          tabIndex={0}
          role="region"
          aria-label={`${ariaLabel}（可横向滚动）`}
          style={maxHeight ? { maxHeight } : undefined}
          className={cn(
            'min-w-0 overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
            maxHeight && 'overflow-y-auto',
          )}
        >
          <table
            data-density={density}
            className={cn(
              'w-full border-collapse text-left text-xs text-foreground',
              minWidthClassName,
            )}
          >
            <caption className="sr-only">{ariaLabel}</caption>
            <thead
              className={cn(
                'bg-[var(--a-surface-subtle,var(--surface-raised-solid))] text-muted-foreground',
                stickyHeader && 'sticky top-0 z-10',
                stickyHeader && scrollEdge.top && 'shadow-[var(--a-shadow-sticky-top)]',
              )}
            >
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    const meta = header.column.columnDef.meta as DataTableColumnMeta<TData> | undefined;
                    const canSort = header.column.getCanSort();
                    const sortDir = header.column.getIsSorted();
                    const pin = header.column.getIsPinned();
                    const pinOffset =
                      pin === 'start'
                        ? header.column.getStart('start')
                        : pin === 'end'
                          ? header.column.getAfter('end')
                          : 0;
                    const sizeStyle: CSSProperties = {
                      ...(enableColumnResizing || header.column.columnDef.size
                        ? { width: header.getSize() }
                        : undefined),
                      ...pinnedCellStyle(pin, pinOffset),
                      ...(pin ? { zIndex: 12 } : undefined),
                    };

                    return (
                      <th
                        key={header.id}
                        scope="col"
                        colSpan={header.colSpan}
                        style={sizeStyle}
                        aria-sort={
                          sortDir === 'asc'
                            ? 'ascending'
                            : sortDir === 'desc'
                              ? 'descending'
                              : canSort
                                ? 'none'
                                : undefined
                        }
                        className={cn(
                          'relative h-10 select-none whitespace-nowrap border-b border-border-seam bg-[var(--a-surface-subtle,var(--surface-raised-solid))] px-3 text-xs font-semibold text-muted-foreground first:pl-4 last:pr-4',
                          alignClass(meta?.align),
                          pin === 'end' &&
                            cn(
                              'border-l border-border-seam',
                              scrollEdge.right && 'shadow-[var(--a-shadow-sticky)]',
                            ),
                          pin === 'start' &&
                            cn(
                              'border-r border-border-seam',
                              scrollEdge.left && 'shadow-[var(--a-shadow-sticky-left)]',
                            ),
                          meta?.headerClassName,
                        )}
                      >
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className={cn(
                              'inline-flex cursor-pointer items-center gap-1 rounded px-1 -mx-1 py-0.5 text-xs font-semibold transition-colors hover:bg-state-hover hover:text-foreground',
                              sortDir && 'text-foreground',
                            )}
                          >
                            <table.FlexRender header={header} />
                            <Icon
                              name={
                                sortDir === 'asc'
                                  ? 'arrowUp'
                                  : sortDir === 'desc'
                                    ? 'arrowDown'
                                    : 'sort'
                              }
                              size={12}
                              className={cn(
                                'shrink-0',
                                sortDir ? 'text-foreground' : 'text-subtle-foreground/60',
                              )}
                            />
                          </button>
                        ) : (
                          <table.FlexRender header={header} />
                        )}

                        {enableColumnResizing && header.column.getCanResize() && (
                          <div
                            onMouseDown={header.getResizeHandler()}
                            onTouchStart={header.getResizeHandler()}
                            onDoubleClick={() => header.column.resetSize()}
                            role="separator"
                            aria-orientation="vertical"
                            aria-label="拖拽调整列宽"
                            className={cn(
                              'absolute top-1.5 right-0 bottom-1.5 w-1.5 cursor-col-resize touch-none select-none after:absolute after:inset-y-0 after:right-0.5 after:w-px after:bg-transparent hover:after:bg-ring',
                              header.column.getIsResizing() && 'after:bg-ring',
                            )}
                          />
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="[&_tr:last-child_td]:border-b-0 [&_tr:last-child_th]:border-b-0">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(visibleLeafColumns.length, 1)} className="p-0">
                    <Empty
                      title={empty?.title ?? (globalFilter.trim() ? '没有匹配的记录' : '暂无数据')}
                      text={empty?.description}
                      filtered={empty?.filtered ?? Boolean(globalFilter.trim())}
                      action={
                        empty?.action ??
                        (globalFilter.trim() ? (
                          <Button kind="quiet" onClick={() => setGlobalFilter('')}>
                            清空搜索
                          </Button>
                        ) : undefined)
                      }
                    />
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const selected = row.getIsSelected();
                  return (
                    <Fragment key={row.id}>
                      <tr
                        data-selected={selected ? 'true' : undefined}
                        data-depth={isTreeMode ? row.depth : undefined}
                        className={cn(
                          'group transition-colors duration-100 hover:bg-surface-raised',
                          selected && 'bg-surface-selected hover:bg-surface-selected',
                        )}
                      >
                        {row.getVisibleCells().map((cell) => {
                          const meta = cell.column.columnDef.meta as DataTableColumnMeta<TData> | undefined;
                          const pin = cell.column.getIsPinned();
                          const pinOffset =
                            pin === 'start'
                              ? cell.column.getStart('start')
                              : pin === 'end'
                                ? cell.column.getAfter('end')
                                : 0;
                          const pinBg = pin
                            ? selected
                              ? 'bg-card'
                              : 'bg-card group-hover:bg-surface-raised-solid'
                            : undefined;

                          return (
                            <td
                              key={cell.id}
                              style={pinnedCellStyle(pin, pinOffset)}
                              className={cn(
                                'border-b border-border-seam px-3 align-middle text-muted-foreground first:pl-4 last:pr-4',
                                densityPadding[density],
                                alignClass(meta?.align),
                                meta?.mono && 'font-mono text-xs',
                                meta?.tabular && 'whitespace-nowrap tabular-nums',
                                pinBg,
                                pin === 'end' &&
                                  cn(
                                    'border-l border-border-seam',
                                    scrollEdge.right && 'shadow-[var(--a-shadow-sticky)]',
                                  ),
                                pin === 'start' &&
                                  cn(
                                    'border-r border-border-seam',
                                    scrollEdge.left && 'shadow-[var(--a-shadow-sticky-left)]',
                                  ),
                                meta?.cellClassName,
                              )}
                            >
                              <table.FlexRender cell={cell} />
                            </td>
                          );
                        })}
                      </tr>
                      {renderSubRow && row.getIsExpanded() && (
                        <tr className="bg-surface-raised-solid">
                          <td
                            colSpan={Math.max(visibleLeafColumns.length, 1)}
                            className="border-b border-border-seam px-4 py-3"
                          >
                            {renderSubRow(row)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {pagination && (
        <PaginationBar
          page={pagination.page}
          pageCount={pagination.pageCount}
          totalCount={pagination.totalCount}
          pageSize={pagination.pageSize}
          pageSizeOptions={pagination.pageSizeOptions}
          onPageChange={pagination.onPageChange}
          onPageSizeChange={pagination.onPageSizeChange}
          disabled={loading}
        />
      )}
    </div>
  );

  return bordered ? (
    <Card className="overflow-hidden" aria-busy={refreshing || loading}>
      {content}
    </Card>
  ) : (
    content
  );
}
