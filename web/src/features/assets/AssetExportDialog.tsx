import { useState } from 'react';
import { Button, Checkbox, Icon, Input, SegmentedControl, appToast } from '../../components/ui';
import { AdminDialog } from '../admin/AdminDialog';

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

  return (
    <AdminDialog
      title="自定义导出资产台账"
      caption={`共 ${rows.length} 条记录，可勾选导出字段、调整列顺序、自定义表头名称并保存为模板。`}
      wide
      onClose={onClose}
      pending={exporting}
    >
      <div className="admin-editor space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl<'xlsx' | 'csv'>
            ariaLabel="导出格式"
            value={format}
            onChange={setFormat}
            options={[
              { value: 'xlsx', label: 'Excel (.xlsx)' },
              { value: 'csv', label: 'CSV (.csv)' },
            ]}
          />
          <div className="flex items-center gap-1.5">
            <Button
              kind="quiet"
              className="h-7 px-2 text-xs"
              onClick={() => setItems((prev) => prev.map((x) => ({ ...x, enabled: true })))}
            >
              全选
            </Button>
            <Button
              kind="quiet"
              className="h-7 px-2 text-xs"
              onClick={() =>
                setItems(
                  columns.map((c) => ({
                    key: c.key,
                    label: c.defaultLabel,
                    enabled: c.defaultSelected !== false,
                  })),
                )
              }
            >
              恢复默认
            </Button>
          </div>
        </div>

        {/* Saved Templates */}
        <div className="space-y-2 rounded-lg border border-border-seam bg-surface-recessed p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="输入模板名保存当前列配置（如：财务盘点表）"
              className="max-w-xs"
            />
            <Button kind="secondary" disabled={!tplName.trim()} onClick={handleSaveTemplate}>
              保存为模板
            </Button>
          </div>
          {templates.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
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

        {/* Column Config */}
        <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
          {items.map((it, idx) => (
            <div
              key={it.key}
              className="flex items-center gap-2 rounded-md border border-border-seam bg-card px-2.5 py-1.5 text-xs"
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
                className="h-7 flex-1 text-xs"
              />
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  kind="quiet"
                  className="h-6 px-1.5 text-xs"
                  disabled={idx === 0}
                  onClick={() => move(idx, -1)}
                >
                  ↑
                </Button>
                <Button
                  kind="quiet"
                  className="h-6 px-1.5 text-xs"
                  disabled={idx === items.length - 1}
                  onClick={() => move(idx, 1)}
                >
                  ↓
                </Button>
              </div>
            </div>
          ))}
        </div>

        {/* Live Table Preview */}
        {(() => {
          const activeCols = items.filter((i) => i.enabled && byKey.has(i.key));
          const sampleRows = rows.slice(0, 5);
          return (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">
                  导出表格实时预览（前 {sampleRows.length} / {rows.length} 行 · {activeCols.length} 列）
                </span>
                <span className="text-[11px] text-muted-foreground">随列勾选、排序与表头改名实时更新</span>
              </div>
              {activeCols.length === 0 ? (
                <div className="rounded-md border border-border-seam bg-surface-recessed py-4 text-center text-xs text-muted-foreground">
                  请至少勾选一个导出字段以预览表格
                </div>
              ) : (
                <div className="max-h-44 overflow-auto rounded-md border border-border-seam bg-card">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 bg-surface-recessed text-foreground">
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
                        <tr key={rIdx} className="border-b border-border-seam last:border-b-0">
                          {activeCols.map((c) => {
                            const val = byKey.get(c.key)?.getValue(row) ?? '';
                            return (
                              <td
                                key={c.key}
                                className="max-w-[200px] truncate whitespace-nowrap border-r border-border-seam px-2.5 py-1.5 text-muted-foreground last:border-r-0"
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
          );
        })()}

        <div className="flex justify-end gap-2 border-t border-border-seam pt-3">
          <Button kind="secondary" onClick={onClose}>
            取消
          </Button>
          <Button kind="primary" disabled={exporting} onClick={() => void handleExport()}>
            <Icon name="export" size={14} />
            <span>{exporting ? '正在导出…' : `导出 ${format.toUpperCase()}`}</span>
          </Button>
        </div>
      </div>
    </AdminDialog>
  );
}
