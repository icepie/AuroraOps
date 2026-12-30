/* Responsive mobile card layout (<768px) for DataTable (aligned with star_share_react / nicecode). */
import type { ReactNode } from 'react';
import type { Cell, Row, RowData } from '@tanstack/react-table';
import { Checkbox, Empty, cn } from '../../ui';
import type { DataTableColumnMeta, DataTableEmptyConfig, DataTableFeatures } from './types';

export interface DataTableMobileCardsProps<TData extends RowData> {
  rows: Row<DataTableFeatures, TData>[];
  renderCell: (cell: Cell<DataTableFeatures, TData, unknown>) => ReactNode;
  selectable?: boolean;
  empty?: DataTableEmptyConfig;
  hasFilter?: boolean;
  onClearFilter?: () => void;
}

export function DataTableMobileCards<TData extends RowData>({
  rows,
  renderCell,
  selectable = false,
  empty,
  hasFilter = false,
  onClearFilter,
}: DataTableMobileCardsProps<TData>) {
  if (rows.length === 0) {
    return (
      <div className="p-2">
        <Empty
          title={empty?.title ?? (hasFilter ? '没有匹配的记录' : '暂无数据')}
          text={empty?.description}
          filtered={empty?.filtered ?? hasFilter}
          action={
            empty?.action ??
            (hasFilter && onClearFilter ? (
              <button
                type="button"
                onClick={onClearFilter}
                className="button button--quiet button--standard"
              >
                清空搜索
              </button>
            ) : undefined)
          }
        />
      </div>
    );
  }

  return (
    <div className="divide-y divide-border-seam" data-slot="datatable-mobile-cards">
      {rows.map((row) => {
        const selected = row.getIsSelected();
        const cells = row.getVisibleCells().filter((cell) => {
          if (cell.column.id === '__select__' || cell.column.id === '__expand__') return false;
          const meta = cell.column.columnDef.meta as DataTableColumnMeta<TData> | undefined;
          return !meta?.mobileHidden;
        });

        const primaryCell =
          cells.find((c) => (c.column.columnDef.meta as DataTableColumnMeta<TData> | undefined)?.mobilePrimary) ??
          cells[0];
        const badgeCell = cells.find(
          (c) =>
            c.id !== primaryCell?.id &&
            (c.column.columnDef.meta as DataTableColumnMeta<TData> | undefined)?.mobileBadge,
        );
        const actionsCell = cells.find((c) => {
          if (c.id === primaryCell?.id || c.id === badgeCell?.id) return false;
          const meta = c.column.columnDef.meta as DataTableColumnMeta<TData> | undefined;
          return (
            meta?.mobileActions ||
            c.column.id === 'actions' ||
            meta?.pin === 'right'
          );
        });
        const detailCells = cells.filter(
          (c) => c.id !== primaryCell?.id && c.id !== badgeCell?.id && c.id !== actionsCell?.id,
        );

        return (
          <div
            key={row.id}
            data-selected={selected ? 'true' : undefined}
            className={cn(
              'space-y-2.5 px-3.5 py-3 transition-colors',
              selected ? 'bg-surface-selected' : 'bg-card',
            )}
          >
            {/* Header row: selection checkbox + primary identity + optional status badge */}
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                {selectable && (
                  <div className="pt-0.5">
                    <Checkbox
                      checked={selected}
                      onCheckedChange={(checked) => row.toggleSelected(checked)}
                      aria-label="选择当前行"
                    />
                  </div>
                )}
                <div className="min-w-0 flex-1 text-[13px] font-medium text-foreground">
                  {primaryCell ? renderCell(primaryCell) : null}
                </div>
              </div>
              {badgeCell && <div className="shrink-0">{renderCell(badgeCell)}</div>}
            </div>

            {/* Detail key-value pairs */}
            {detailCells.length > 0 && (
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                {detailCells.map((cell) => {
                  const meta = cell.column.columnDef.meta as DataTableColumnMeta<TData> | undefined;
                  const label =
                    meta?.label ??
                    (typeof cell.column.columnDef.header === 'string'
                      ? cell.column.columnDef.header
                      : cell.column.id);
                  return (
                    <div key={cell.id} className="min-w-0">
                      <dt className="truncate text-[11px] text-subtle-foreground">{label}</dt>
                      <dd
                        className={cn(
                          'a-mobile-card-val mt-0.5 min-w-0 break-words text-xs text-muted-foreground',
                          meta?.mono && 'font-mono text-[11px]',
                          meta?.tabular && 'tabular-nums',
                        )}
                      >
                        {renderCell(cell)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}

            {/* Footer actions */}
            {actionsCell && (
              <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border-seam pt-2">
                {renderCell(actionsCell)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
