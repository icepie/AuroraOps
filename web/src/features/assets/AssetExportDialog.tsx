import { useState } from 'react';
import { Button, Checkbox, Icon, Input, SegmentedControl, appToast } from '../../components/ui';
import { AdminDialog } from '../../components/patterns/FormDialog';

export interface ExportColumnDef<T> {
  key: string;
  defaultLabel: string;
  defaultSelected?: boolean;
  getValue: (row: T) => string;
}

interface ExportTemplate {
  name: string;
  columns: Array<{ key: string; label: string; enabled: boolean }>;
  format: 'xlsx' | 'csv';
}

const STORAGE_KEY = 'auroraops.asset.export.templates.v1';

function loadTemplates(): ExportTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTemplates(list: ExportTemplate[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

export function AssetExportDialog<T>({
  rows,
  columns,
  filePrefix = 'auroraops-asset-ledger',
  onClose,
}: {
  rows: T[];
  columns: ExportColumnDef<T>[];
  filePrefix?: string;
  onClose(): void;
}) {
  const [items, setItems] = useState<Array<{ key: string; label: string; enabled: boolean }>>(() =>
    columns.map((c) => ({
      key: c.key,
      label: c.defaultLabel,
      enabled: c.defaultSelected !== false,
    })),
  );
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [templates, setTemplates] = useState<ExportTemplate[]>(loadTemplates);
  const [tplName, setTplName] = useState('');
  const [exporting, setExporting] = useState(false);

  const byKey = new Map(columns.map((c) => [c.key, c]));

  const move = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    setItems((prev) => {
      const next = [...prev];
      const [cur] = next.splice(idx, 1);
      next.splice(target, 0, cur);
      return next;
    });
  };

  const applyTemplate = (tpl: ExportTemplate) => {
    const map = new Map(tpl.columns.map((c) => [c.key, c]));
    const ordered: Array<{ key: string; label: string; enabled: boolean }> = [];
    for (const c of tpl.columns) {
      if (byKey.has(c.key)) ordered.push({ ...c });
    }
    for (const c of columns) {
      if (!map.has(c.key)) ordered.push({ key: c.key, label: c.defaultLabel, enabled: false });
    }
    setItems(ordered);
    setFormat(tpl.format);
    appToast.success(`已应用导出模板「${tpl.name}」`);
  };

  const handleSaveTemplate = () => {
    const clean = tplName.trim();
    if (!clean) return;
    const next = [
      ...templates.filter((t) => t.name !== clean),
      { name: clean, columns: items, format },
    ];
    setTemplates(next);
    saveTemplates(next);
    setTplName('');
    appToast.success(`已保存导出模板「${clean}」`);
  };

  const handleDeleteTemplate = (name: string) => {
    const next = templates.filter((t) => t.name !== name);
    setTemplates(next);
    saveTemplates(next);
  };

  const handleExport = async () => {
    const activeCols = items.filter((i) => i.enabled && byKey.has(i.key));
    if (activeCols.length === 0) {
      appToast.warning('请至少勾选一个导出字段');
      return;
    }
    setExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'csv') {
        const esc = (v: string) => {
          if (/[",\r\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
          return v;
        };
        const header = activeCols.map((c) => esc(c.label)).join(',');
        const body = rows.map((row) =>
          activeCols.map((c) => esc(byKey.get(c.key)?.getValue(row) ?? '')).join(','),
        );
        const csv = '\uFEFF' + [header, ...body].join('\r\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filePrefix}-${stamp}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const { buildXlsxBlob } = await import('../../components/patterns/DataTable/xlsx');
        const blob = await buildXlsxBlob(
          rows,
          activeCols.map((c) => ({
            id: c.key,
            label: c.label,
            getValue: (row: T) => byKey.get(c.key)?.getValue(row) ?? '',
          })),
          { sheetName: '资产台账' },
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filePrefix}-${stamp}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
      }
      appToast.success(`已导出 ${rows.length} 条资产记录（${format.toUpperCase()}）`);
      onClose();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const activeCols = items.filter((i) => i.enabled && byKey.has(i.key));
  const sampleRows = rows.slice(0, 5);

  return (
    <AdminDialog
      title="自定义导出资产台账"
      caption={`共 ${rows.length} 条记录，可勾选导出字段、调整列顺序、自定义表头名称并保存为模板。`}
      wide
      onClose={onClose}
      pending={exporting}
    >
      <div className="min-w-0 max-w-full space-y-3.5 overflow-x-hidden px-5 py-4">
        {/* Top Toolbar: Format + Template Save */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border-seam bg-surface-recessed px-3 py-2.5">
          <SegmentedControl<'xlsx' | 'csv'>
            ariaLabel="导出格式"
            value={format}
            onChange={setFormat}
            options={[
              { value: 'xlsx', label: 'Excel (.xlsx)' },
              { value: 'csv', label: 'CSV (.csv)' },
            ]}
          />
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
            <Input
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="输入模板名保存（如：财务盘点表）"
              className="h-8 max-w-[240px] text-xs"
            />
            <Button
              kind="secondary"
              className="h-8 shrink-0 px-3 text-xs"
              disabled={!tplName.trim()}
              onClick={handleSaveTemplate}
            >
              保存模板
            </Button>
          </div>
          {templates.length > 0 && (
            <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-border-seam pt-2">
              <span className="text-[11px] text-muted-foreground">已存模板：</span>
              {templates.map((tpl) => (
                <span
                  key={tpl.name}
                  className="inline-flex items-center gap-1 rounded-full border border-border-seam bg-card px-2.5 py-0.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="cursor-pointer font-medium text-foreground hover:text-primary"
                  >
                    {tpl.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteTemplate(tpl.name)}
                    className="cursor-pointer text-muted-foreground hover:text-destructive"
                    title="删除模板"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 2-Column Split: Left Field Picker + Right Live Table Preview */}
        <div className="grid min-w-0 grid-cols-1 gap-3.5 md:grid-cols-[260px_minmax(0,1fr)]">
          {/* Left: Column Selector & Order */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border-seam bg-surface-recessed/50">
            <div className="flex items-center justify-between border-b border-border-seam px-3 py-2 text-xs">
              <span className="font-medium text-foreground">
                导出字段 ({activeCols.length}/{items.length})
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.map((x) => ({ ...x, enabled: true })))}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setItems(
                      columns.map((c) => ({
                        key: c.key,
                        label: c.defaultLabel,
                        enabled: c.defaultSelected !== false,
                      })),
                    )
                  }
                  className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  默认
                </button>
              </div>
            </div>
            <div className="h-64 space-y-1 overflow-y-auto p-2">
              {items.map((it, idx) => (
                <div
                  key={it.key}
                  className="flex min-w-0 items-center gap-1.5 rounded-md border border-border-seam bg-card px-2 py-1 text-xs"
                >
                  <Checkbox
                    checked={it.enabled}
                    onCheckedChange={(v) =>
                      setItems((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, enabled: Boolean(v) } : x)),
                      )
                    }
                  />
                  <Input
                    value={it.label}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                      )
                    }
                    className="h-6 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-xs hover:border-border-seam focus:border-ring focus:bg-surface"
                  />
                  <div className="flex shrink-0 items-center">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => move(idx, -1)}
                      aria-label="上移"
                      className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[11px] text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === items.length - 1}
                      onClick={() => move(idx, 1)}
                      aria-label="下移"
                      className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-[11px] text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      ↓
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Live Table Preview */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border-seam bg-card">
            <div className="flex items-center justify-between border-b border-border-seam bg-surface-recessed/50 px-3 py-2 text-xs">
              <span className="font-medium text-foreground">
                实时预览（前 {sampleRows.length} / {rows.length} 行 · {activeCols.length} 列）
              </span>
              <span className="text-[11px] text-muted-foreground">支持左右滚动查看全部列</span>
            </div>
            {activeCols.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
                请至少在左侧勾选一个导出字段以预览表格
              </div>
            ) : (
              <div className="h-64 min-w-0 overflow-auto">
                <table className="w-max min-w-full border-collapse text-left text-[11px]">
                  <thead className="sticky top-0 z-10 bg-surface-recessed-solid text-foreground">
                    <tr>
                      {activeCols.map((c) => (
                        <th
                          key={c.key}
                          className="whitespace-nowrap border-b border-r border-border-seam px-2.5 py-1.5 font-medium last:border-r-0"
                        >
                          {c.label || c.key}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sampleRows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className="border-b border-border-seam last:border-b-0 hover:bg-state-hover/50"
                      >
                        {activeCols.map((c) => {
                          const val = byKey.get(c.key)?.getValue(row) ?? '';
                          return (
                            <td
                              key={c.key}
                              className="max-w-[180px] truncate whitespace-nowrap border-r border-border-seam px-2.5 py-1.5 text-muted-foreground last:border-r-0"
                              title={val}
                            >
                              {val || '—'}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-seam pt-3">
          <span className="text-xs text-muted-foreground">
            将导出 {rows.length} 条记录 · {activeCols.length} 个字段
          </span>
          <div className="flex items-center gap-2">
            <Button kind="secondary" onClick={onClose}>
              取消
            </Button>
            <Button
              kind="primary"
              disabled={exporting || activeCols.length === 0}
              onClick={() => void handleExport()}
            >
              <Icon name="export" size={14} />
              <span>{exporting ? '正在导出…' : `导出 ${format.toUpperCase()}`}</span>
            </Button>
          </div>
        </div>
      </div>
    </AdminDialog>
  );
}
