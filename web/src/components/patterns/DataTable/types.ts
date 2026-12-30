import type { ReactNode } from 'react';
import {
  columnFilteringFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createExpandedRowModel,
  createFilteredRowModel,
  createSortedRowModel,
  filterFns,
  globalFilteringFeature,
  rowExpandingFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  type ColumnDef,
  type Row,
  type RowData,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';

export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  columnVisibilityFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnPinningFeature,
  rowSelectionFeature,
  rowExpandingFeature,
  globalFilteringFeature,
  columnFilteringFeature,
  sortFns,
  filterFns,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  expandedRowModel: createExpandedRowModel(),
});

export type DataTableFeatures = typeof dataTableFeatures;
export type DataTableDensity = 'compact' | 'comfortable' | 'spacious';
/** Tree row export scope when `getSubRows` is provided.
 * - `'expanded'` (default): exports only currently expanded/visible rows on the current page.
 * - `'all'`: exports all loaded tree rows on the current page, including collapsed descendants. */
export type DataTableExportTreeScope = 'expanded' | 'all';

export interface DataTableColumnMeta<TData = unknown> {
  /** Human-readable column label for visibility menu & CSV/Excel header. */
  label?: string;
  align?: 'left' | 'center' | 'right';
  mono?: boolean;
  tabular?: boolean;
  /** Pin column to left or right edge during horizontal scroll. */
  pin?: 'left' | 'right';
  headerClassName?: string;
  cellClassName?: string;
  /** Custom value serializer used when exporting CSV / Excel (.xlsx). */
  exportValue?: (row: TData) => string | number | boolean | Date | null | undefined;
  excludeFromExport?: boolean;
  /** Mobile card layout hints (<768px). */
  mobilePrimary?: boolean;
  mobileBadge?: boolean;
  mobileActions?: boolean;
  mobileHidden?: boolean;
}

export type DataTableColumn<TData extends RowData> = ColumnDef<DataTableFeatures, TData, unknown> & {
  meta?: DataTableColumnMeta<TData>;
};

export interface DataTablePaginationConfig {
  page: number;
  pageCount: number;
  totalCount?: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
}

export interface DataTableEmptyConfig {
  title: string;
  description?: string;
  filtered?: boolean;
  action?: ReactNode;
}

export interface DataTableProps<TData extends RowData> {
  data: TData[];
  columns: DataTableColumn<TData>[];
  /** Unique row ID extractor (strongly recommended for selection/expansion). */
  getRowId?: (row: TData, index: number) => string;
  /** Table accessible label. */
  ariaLabel?: string;
  /** Persist column visibility & density in localStorage under this key. */
  storageKey?: string;
  /** Visual card wrapper (default true). */
  bordered?: boolean;
  /** Initial row density (default 'comfortable'). */
  defaultDensity?: DataTableDensity;
  /** Controlled density override (e.g. synced with external toggle). */
  density?: DataTableDensity;
  onDensityChange?: (next: DataTableDensity) => void;
  /** Sticky header inside scrollable area (default true). */
  stickyHeader?: boolean;
  /** Max body height when stickyHeader scrolling is desired (e.g. '70vh'). */
  maxHeight?: string;
  /** Enable client-side quick search input in built-in toolbar. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Enable column visibility dropdown (default true). */
  enableColumnVisibility?: boolean;
  /** Enable density switcher dropdown (default true). */
  enableDensity?: boolean;
  /** Enable column width drag resizing (default false). */
  enableColumnResizing?: boolean;
  /** Enable row checkbox selection. */
  selectable?: boolean;
  /** Controlled row selection state (keys are row IDs from getRowId). */
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: (next: RowSelectionState) => void;
  /** Bulk action bar renderer shown when >= 1 rows are selected. */
  bulkActions?: (selectedRows: TData[], clearSelection: () => void) => ReactNode;
  /** Enable CSV & Excel (.xlsx) export menu with given filename (without .csv / .xlsx suffix). */
  exportFileName?: string;
  /** Optional worksheet name used for Excel (.xlsx) export (defaults to sanitized ariaLabel or exportFileName). */
  exportSheetName?: string;
  /** Tree row export scope when `getSubRows` is provided (default `'expanded'`). */
  exportTreeScope?: DataTableExportTreeScope;
  /** Tree data children accessor. */
  getSubRows?: (row: TData) => TData[] | undefined;
  /** Expand all tree rows by default (default true when getSubRows provided). */
  defaultExpanded?: boolean;
  /** Custom expandable detail panel beneath a row. */
  renderSubRow?: (row: Row<DataTableFeatures, TData>) => ReactNode;
  /** Manual (server-side) sorting support. */
  manualSorting?: boolean;
  sorting?: SortingState;
  onSortingChange?: (sorting: SortingState) => void;
  /** Left-side custom toolbar controls (filters, search forms, etc.). */
  toolbar?: ReactNode;
  /** Extra right-side toolbar buttons. */
  toolbarActions?: ReactNode;
  /** Hide the built-in toolbar entirely (useful for embedded mini tables). */
  hideToolbar?: boolean;
  /** Refresh callback & spinning state. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Loading / Error / Empty states. */
  loading?: boolean;
  loadingLabel?: string;
  error?: ReactNode;
  empty?: DataTableEmptyConfig;
  /** Bottom pagination bar config. */
  pagination?: DataTablePaginationConfig;
  /** Minimum table width class (default 'min-w-[600px]'). */
  minWidthClassName?: string;
  /** Narrow-screen presentation: 'auto' (cards on <768px, table on >=768px), 'cards', or 'table'. */
  mobileView?: 'auto' | 'cards' | 'table';
  /** Optional external search query for cell highlighting context. */
  highlightQuery?: string;
  className?: string;
}
