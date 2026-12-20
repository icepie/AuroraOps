/* Real OOXML (.xlsx) workbook exporter for DataTable via write-excel-file.
 * Preserves typed numbers/booleans/dates and stores all strings (including formula-looking
 * text such as =SUM(...), +..., -..., @...) as literal shared strings without <f> formulas. */
import type { CellObject, Row } from 'write-excel-file/universal-single-thread';
import type { CsvExportColumn } from './csv';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type XlsxExportColumn<TData> = CsvExportColumn<TData>;

export interface XlsxBuildOptions {
  sheetName?: string;
}

const ILLEGAL_SHEET_NAME_CHARS = /[\[\]\/\\:*?]+/g;

/** Normalize a sheet name to comply with Excel / OOXML constraints (1-31 chars, no []/\:*?, no edge apostrophes). */
export function sanitizeXlsxSheetName(raw?: string): string {
  const cleaned = (raw ?? '')
    .replace(ILLEGAL_SHEET_NAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '');
  const truncated = cleaned.slice(0, 31).trim().replace(/^'+|'+$/g, '');
  return truncated || '数据';
}

/** Normalize an export base filename to end with `.xlsx`. */
export function normalizeXlsxFileName(filename: string): string {
  const trimmed = filename.trim() || 'export';
  if (/\.xlsx$/i.test(trimmed)) return trimmed;
  return `${trimmed.replace(/\.csv$/i, '')}.xlsx`;
}

/** Estimate display width in Excel character units (CJK / full-width glyphs count as 2). */
function estimateTextWidth(text: string): number {
  let maxLine = 0;
  for (const line of text.split(/\r?\n/)) {
    let width = 0;
    for (const ch of line) {
      const code = ch.codePointAt(0) ?? 0;
      width += code > 0x7f ? 2 : 1;
    }
    if (width > maxLine) maxLine = width;
  }
  return maxLine;
}

function toXlsxCell(raw: unknown): CellObject | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) {
      return { type: Number, value: raw };
    }
    return { type: String, value: String(raw) };
  }
  if (typeof raw === 'boolean') {
    return { type: Boolean, value: raw };
  }
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return { type: Date, value: raw, format: 'yyyy-mm-dd hh:mm:ss' };
  }
  // Explicitly store all strings with `type: String` (never 'Formula') so formula-looking
  // values (=SUM(...), +cmd..., -1+1, @SUM(...)) and leading-zero codes remain literal text.
  return { type: String, value: String(raw) };
}

function estimateCellWidth(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (raw instanceof Date) return 19;
  return estimateTextWidth(String(raw));
}

export function buildXlsxSheetData<TData>(
  rows: TData[],
  columns: XlsxExportColumn<TData>[],
): { data: Row[]; columnWidths: number[] } {
  const exportable = columns.filter((col) => !col.meta?.excludeFromExport);
  const columnWidths = exportable.map((col) => estimateTextWidth(col.label));

  const headerRow: Row = exportable.map((col) => ({
    type: String,
    value: col.label,
    fontWeight: 'bold',
  }));

  const bodyRows: Row[] = rows.map((row) =>
    exportable.map((col, colIndex) => {
      const raw = col.meta?.exportValue ? col.meta.exportValue(row) : col.getValue(row);
      const width = estimateCellWidth(raw);
      if (width > columnWidths[colIndex]) {
        columnWidths[colIndex] = width;
      }
      return toXlsxCell(raw);
    }),
  );

  return {
    data: [headerRow, ...bodyRows],
    columnWidths: columnWidths.map((w) => Math.min(50, Math.max(10, w + 3))),
  };
}

export async function buildXlsxArrayBuffer<TData>(
  rows: TData[],
  columns: XlsxExportColumn<TData>[],
  options?: XlsxBuildOptions,
): Promise<ArrayBuffer> {
  const { default: writeXlsxFile } = await import('write-excel-file/universal-single-thread');
  const { data, columnWidths } = buildXlsxSheetData(rows, columns);
  const sheet = sanitizeXlsxSheetName(options?.sheetName);
  return writeXlsxFile(data, {
    sheet,
    stickyRowsCount: 1,
    columns: columnWidths.map((width) => ({ width })),
  }).toArrayBuffer();
}

export async function buildXlsxBlob<TData>(
  rows: TData[],
  columns: XlsxExportColumn<TData>[],
  options?: XlsxBuildOptions,
): Promise<Blob> {
  const buffer = await buildXlsxArrayBuffer(rows, columns, options);
  return new Blob([buffer], { type: XLSX_MIME_TYPE });
}

export function downloadXlsxFile(filename: string, blob: Blob) {
  const safeName = normalizeXlsxFileName(filename);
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
