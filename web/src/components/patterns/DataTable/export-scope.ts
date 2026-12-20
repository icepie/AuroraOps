/* Shared export row/column resolution & accurate scope labeling for CSV and Excel (.xlsx). */
import type { Column, Row, RowData, Table } from '@tanstack/react-table';
import type { CsvExportColumn } from './csv';
import type {
  DataTableColumnMeta,
  DataTableExportTreeScope,
  DataTableFeatures,
} from './types';

function collectTreeRows<TData extends RowData>(
  roots: Row<DataTableFeatures, TData>[],
): Row<DataTableFeatures, TData>[] {
  const out: Row<DataTableFeatures, TData>[] = [];
  const visit = (row: Row<DataTableFeatures, TData>) => {
    out.push(row);
    if (row.subRows.length > 0) {
      for (const sub of row.subRows) {
        visit(sub);
      }
    }
  };
  for (const root of roots) {
    visit(root);
  }
  return out;
}

/**
 * Resolve the exact rows to export from a DataTable instance.
 *
 * Tree row scope contract when `isTreeMode` (`getSubRows`) is enabled:
 * - `'expanded'` (default): exports only currently expanded/visible rows on the current page
 *   (`table.getRowModel().rows`), matching what is rendered on screen.
 * - `'all'`: exports all loaded tree rows on the current page in depth-first order
 *   (`table.getPreExpandedRowModel().rows` + descendants), including collapsed sub-rows.
 */
export function resolveExportRows<TData extends RowData>(
  table: Table<DataTableFeatures, TData>,
  isTreeMode: boolean,
  exportTreeScope: DataTableExportTreeScope = 'expanded',
): Row<DataTableFeatures, TData>[] {
  if (isTreeMode && exportTreeScope === 'all') {
    return collectTreeRows(table.getPreExpandedRowModel().rows);
  }
  return table.getRowModel().rows;
}

/**
 * Resolve currently visible exportable columns (excluding `meta.excludeFromExport`).
 * Builds an O(1) lookup map from row object to TanStack Row so `getValue` resolves accurately.
 */
export function resolveExportColumns<TData extends RowData>(
  visibleLeafColumns: Column<DataTableFeatures, TData, unknown>[],
  exportRows: Row<DataTableFeatures, TData>[],
): CsvExportColumn<TData>[] {
  const rowByOriginal = new Map<TData, Row<DataTableFeatures, TData>>();
  for (const row of exportRows) {
    if (!rowByOriginal.has(row.original)) {
      rowByOriginal.set(row.original, row);
    }
  }

  return visibleLeafColumns
    .filter((col) => {
      const meta = col.columnDef.meta as DataTableColumnMeta<TData> | undefined;
      return !meta?.excludeFromExport;
    })
    .map((col) => {
      const meta = col.columnDef.meta as DataTableColumnMeta<TData> | undefined;
      const headerLabel =
        meta?.label ??
        (typeof col.columnDef.header === 'string' ? col.columnDef.header : col.id);
      return {
        id: col.id,
        label: headerLabel,
        meta,
        getValue: (original) => {
          const match = rowByOriginal.get(original);
          return match ? match.getValue(col.id) : '';
        },
      };
    });
}

export interface ExportScopeLabelOptions {
  isTreeMode: boolean;
  exportTreeScope: DataTableExportTreeScope;
  rowCount: number;
  columnCount: number;
}

/** Build accurate, user-facing Chinese scope description for the DataTable export menu. */
export function describeExportScope({
  isTreeMode,
  exportTreeScope,
  rowCount,
  columnCount,
}: ExportScopeLabelOptions): {
  triggerLabel: string;
  tooltip: string;
  scopeSummary: string;
} {
  const treePart = isTreeMode
    ? exportTreeScope === 'all'
      ? '全部已加载树形行（含折叠子行）'
      : '当前已展开树形行'
    : null;

  const parts = ['当前页', ...(treePart ? [treePart] : []), '可见列', '已授权数据'];
  const joined = parts.join(' · ');

  return {
    triggerLabel: '导出当前页数据（Excel / CSV）',
    tooltip: `导出${joined}`,
    scopeSummary: `范围：${joined}（共 ${rowCount} 行，${columnCount} 列）`,
  };
}
