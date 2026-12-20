/* UTF-8 BOM CSV exporter for DataTable — opens cleanly in Excel on Windows & macOS. */
import type { DataTableColumnMeta } from './types';

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export interface CsvExportColumn<TData> {
  id: string;
  label: string;
  getValue: (row: TData) => unknown;
  meta?: DataTableColumnMeta<TData>;
}

export function buildCsvContent<TData>(
  rows: TData[],
  columns: CsvExportColumn<TData>[],
): string {
  const exportable = columns.filter((col) => !col.meta?.excludeFromExport);
  const headerLine = exportable.map((col) => escapeCsvCell(col.label)).join(',');
  const lines = rows.map((row) =>
    exportable
      .map((col) => {
        const raw = col.meta?.exportValue ? col.meta.exportValue(row) : col.getValue(row);
        return escapeCsvCell(raw);
      })
      .join(','),
  );
  return `\uFEFF${[headerLine, ...lines].join('\r\n')}`;
}

export function downloadCsvFile(filename: string, csvContent: string) {
  const trimmed = filename.trim() || 'export';
  const safeName = /\.csv$/i.test(trimmed)
    ? trimmed
    : `${trimmed.replace(/\.xlsx$/i, '')}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
