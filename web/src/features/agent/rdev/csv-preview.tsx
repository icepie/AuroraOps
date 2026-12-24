/* CSV preview: bounded parser + sticky-header table with row numbers.
 * Adapted from rdev's CsvFilePreview without the virtualizer dependency. */
import { useMemo } from 'react';

export const CSV_PREVIEW_MAX_ROWS = 200;
export const CSV_PREVIEW_MAX_COLUMNS = 64;

export interface CsvPreviewData {
  rows: string[][];
  columnCount: number;
  truncatedRows: boolean;
  truncatedColumns: boolean;
}

/* Minimal RFC 4180-style parser: quoted fields, escaped quotes, CRLF, and
 * embedded newlines. Stops once the row/column caps are hit. */
export function buildCsvPreviewData(content: string): CsvPreviewData {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let truncatedRows = false;
  let truncatedColumns = false;

  const pushField = () => {
    if (row.length < CSV_PREVIEW_MAX_COLUMNS) row.push(field);
    else truncatedColumns = true;
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      pushField();
    } else if (ch === '\n') {
      if (rows.length >= CSV_PREVIEW_MAX_ROWS) {
        truncatedRows = true;
        break;
      }
      pushRow();
    } else if (ch === '\r') {
      /* CRLF: let the following \n finish the row. */
    } else {
      field += ch;
    }
  }
  if (!truncatedRows && (field !== '' || row.length > 0 || inQuotes)) {
    if (rows.length >= CSV_PREVIEW_MAX_ROWS) truncatedRows = true;
    else pushRow();
  }

  const columnCount = Math.max(1, ...rows.map((r) => r.length));
  return { rows, columnCount, truncatedRows, truncatedColumns };
}

export function CsvPreview({ content }: { content: string }) {
  const preview = useMemo(() => buildCsvPreviewData(content), [content]);
  if (preview.rows.length === 0) {
    return <div className="p-4 text-xs text-muted-foreground">空 CSV 文件</div>;
  }
  const header = preview.rows[0];
  const body = preview.rows.slice(1);
  const columns = Array.from({ length: preview.columnCount }, (_, i) => i);
  const notes: string[] = [];
  if (preview.truncatedRows) notes.push(`行数超过 ${CSV_PREVIEW_MAX_ROWS}，仅显示前 ${CSV_PREVIEW_MAX_ROWS} 行`);
  if (preview.truncatedColumns)
    notes.push(`列数超过 ${CSV_PREVIEW_MAX_COLUMNS}，仅显示前 ${CSV_PREVIEW_MAX_COLUMNS} 列`);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {notes.length > 0 && (
        <div className="shrink-0 border-b border-border-seam px-3 py-1.5 text-2xs text-warning-text">
          {notes.join('；')}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <table
          className="min-w-full border-separate border-spacing-0 font-mono text-xs leading-5"
          aria-label="CSV 预览"
        >
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky top-0 left-0 z-20 w-10 min-w-10 border-r border-b border-border bg-surface-recessed-solid px-2 py-1 text-right font-medium text-muted-foreground"
              >
                #
              </th>
              {columns.map((i) => (
                <th
                  key={i}
                  scope="col"
                  title={header[i] ?? ''}
                  className="sticky top-0 z-10 max-w-72 min-w-32 border-r border-b border-border bg-surface-recessed-solid px-2 py-1 text-left font-medium text-foreground"
                >
                  <span className="block truncate">{header[i] || `列 ${i + 1}`}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, rowIndex) => (
              <tr key={rowIndex} className="hover:bg-state-hover">
                <td className="sticky left-0 z-10 border-r border-b border-border-seam bg-surface-recessed-solid px-2 py-1 text-right tabular-nums text-subtle-foreground">
                  {rowIndex + 1}
                </td>
                {columns.map((i) => (
                  <td
                    key={i}
                    title={r[i] ?? ''}
                    className="max-w-72 truncate border-r border-b border-border-seam px-2 py-1 text-foreground"
                  >
                    {r[i] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
