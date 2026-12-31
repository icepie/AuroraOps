/* GitHub-style Unified & Split Diff view for hardware and peripheral change auditing. */
import { useMemo, type ReactNode } from 'react';
import {
  INVENTORY_CATEGORY_LABELS,
  type InventoryChangeEvent,
  type SnapshotDiffItem,
} from '../../../api/inventory';
import { Icon, cn } from '../../ui';

export type DiffViewMode = 'unified' | 'split';

export interface HardwareDiffEntry {
  id: string;
  changeType: 'added' | 'removed' | 'modified' | 'unchanged';
  category: string;
  label: string;
  beforeValue: string;
  afterValue: string;
  ackStatus?: string;
  ackedBy?: string;
  ackNote?: string;
}

const CATEGORY_STRIP_PREFIXES: Record<string, string[]> = {
  monitor: ['显示器'],
  gpu: ['显卡'],
  nic: ['网络适配器', '网卡'],
  optical_drive: ['光驱 (CD/DVD)', '光驱'],
  printer: ['打印机'],
  usb_storage: ['USB 存储设备', 'USB 存储', 'U盘', '移动存储'],
  usb_device: ['USB 外设', 'USB 设备'],
  disk: ['物理磁盘', '磁盘'],
  cpu: ['处理器', 'CPU'],
  memory_physical: ['物理内存', '内存'],
  memory_os: ['系统内存', '内存'],
  motherboard: ['主板与 BIOS', '主板'],
  os: ['操作系统'],
};

/**
 * Removes duplicated leading category prefixes such as "显示器 Generic Non-PnP Monitor"
 * when the category tag already says "显示器".
 */
export function formatDiffItemLabel(category: string, rawLabel: string): string {
  const trimmed = (rawLabel || '').trim();
  if (!trimmed) return INVENTORY_CATEGORY_LABELS[category] ?? category;
  const catLabel = INVENTORY_CATEGORY_LABELS[category];
  const prefixes = [
    ...(CATEGORY_STRIP_PREFIXES[category] ?? []),
    ...(catLabel ? [catLabel] : []),
  ];
  for (const prefix of prefixes) {
    if (!prefix) continue;
    if (trimmed === prefix) return trimmed;
    if (trimmed.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).replace(/^[\s:：·\-/]+/, '').trim();
      if (rest) return rest;
    }
  }
  return trimmed;
}

function normalizeValue(raw?: string): string {
  const v = (raw ?? '').trim();
  if (!v || v === '-' || v === '—') return '';
  return v;
}

function isRedundantValue(label: string, value: string): boolean {
  if (!value) return true;
  return value.toLocaleLowerCase() === label.toLocaleLowerCase();
}

export function fromChangeEvents(events: InventoryChangeEvent[]): HardwareDiffEntry[] {
  return events.map((ev, index) => ({
    id: String(ev.id || `${ev.snapshotId}-${ev.itemKey}-${ev.changeType}-${index}`),
    changeType:
      ev.changeType === 'added' || ev.changeType === 'removed' || ev.changeType === 'modified'
        ? ev.changeType
        : 'modified',
    category: ev.category,
    label: formatDiffItemLabel(ev.category, ev.fieldLabel || ev.itemKey),
    beforeValue: normalizeValue(ev.beforeValue),
    afterValue: normalizeValue(ev.afterValue),
    ackStatus: ev.ackStatus,
    ackedBy: ev.ackedBy,
    ackNote: ev.ackNote,
  }));
}

export function fromSnapshotDiffItems(items: SnapshotDiffItem[]): HardwareDiffEntry[] {
  return items.map((it, index) => ({
    id: `${it.category}-${it.itemKey}-${index}`,
    changeType:
      it.diffType === 'added' ||
      it.diffType === 'removed' ||
      it.diffType === 'modified' ||
      it.diffType === 'unchanged'
        ? it.diffType
        : 'unchanged',
    category: it.category,
    label: formatDiffItemLabel(it.category, it.displayName || it.itemKey),
    beforeValue: normalizeValue(it.beforeValue),
    afterValue: normalizeValue(it.afterValue),
  }));
}

interface InlineSegment {
  text: string;
  changed: boolean;
}

/**
 * Computes token-level inline diff (splitting on whitespace & middle-dot separators)
 * for highlighting changed parts inside paired modified lines.
 */
export function computeInlineDiff(
  before: string,
  after: string,
): { beforeSegments: InlineSegment[]; afterSegments: InlineSegment[] } {
  if (!before && !after) return { beforeSegments: [], afterSegments: [] };
  if (before === after) {
    return {
      beforeSegments: before ? [{ text: before, changed: false }] : [],
      afterSegments: after ? [{ text: after, changed: false }] : [],
    };
  }
  const tokenize = (s: string) => s.split(/(\s+·\s+|\s+|[,，/])/).filter(Boolean);
  const a = tokenize(before);
  const b = tokenize(after);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const build = (tokens: string[]): InlineSegment[] => {
    const out: InlineSegment[] = [];
    const head = tokens.slice(0, prefix).join('');
    const mid = tokens.slice(prefix, tokens.length - suffix).join('');
    const tail = suffix > 0 ? tokens.slice(tokens.length - suffix).join('') : '';
    if (head) out.push({ text: head, changed: false });
    if (mid) out.push({ text: mid, changed: true });
    if (tail) out.push({ text: tail, changed: false });
    return out;
  };

  return { beforeSegments: build(a), afterSegments: build(b) };
}

/**
 * GitHub-style Diffstat: `+N -M` plus 5 proportional green/red/neutral square blocks.
 */
export function GitHubDiffStat({
  added = 0,
  modified = 0,
  removed = 0,
  className,
}: {
  added?: number;
  modified?: number;
  removed?: number;
  className?: string;
}) {
  const plusWeight = added + modified;
  const minusWeight = removed + modified;
  const totalWeight = plusWeight + minusWeight;

  const blocks = useMemo(() => {
    const count = 5;
    if (totalWeight <= 0) {
      return Array<'neutral'>(count).fill('neutral');
    }
    let green = Math.round((plusWeight / totalWeight) * count);
    let red = Math.round((minusWeight / totalWeight) * count);
    if (plusWeight > 0 && green === 0) green = 1;
    if (minusWeight > 0 && red === 0) red = 1;
    while (green + red > count) {
      if (green >= red && green > 1) green--;
      else if (red > 1) red--;
      else break;
    }
    const neutral = Math.max(0, count - green - red);
    return [
      ...Array<'added'>(green).fill('added'),
      ...Array<'removed'>(red).fill('removed'),
      ...Array<'neutral'>(neutral).fill('neutral'),
    ];
  }, [plusWeight, minusWeight, totalWeight]);

  if (added === 0 && modified === 0 && removed === 0) return null;

  return (
    <span
      data-github-diffstat=""
      className={cn('inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums', className)}
      title={`新增 ${added} · 变更 ${modified} · 移除 ${removed}`}
    >
      {added > 0 && <span className="font-semibold text-success-foreground">+{added}</span>}
      {modified > 0 && <span className="font-semibold text-warning-text">~{modified}</span>}
      {removed > 0 && <span className="font-semibold text-destructive-text">−{removed}</span>}
      <span className="inline-flex items-center gap-[2px]" aria-hidden="true">
        {blocks.map((tone, idx) => (
          <span
            key={idx}
            className={cn(
              'inline-block size-2 rounded-[1.5px]',
              tone === 'added'
                ? 'bg-success'
                : tone === 'removed'
                  ? 'bg-destructive'
                  : 'bg-border',
            )}
          />
        ))}
      </span>
    </span>
  );
}

interface UnifiedRow {
  key: string;
  kind: 'added' | 'removed' | 'context';
  oldLine: number | null;
  newLine: number | null;
  categoryLabel: string;
  label: string;
  segments: InlineSegment[];
  plainValue: string;
  ackMeta?: string;
}

interface SplitRow {
  key: string;
  leftKind: 'removed' | 'context' | 'empty';
  rightKind: 'added' | 'context' | 'empty';
  oldLine: number | null;
  newLine: number | null;
  categoryLabel: string;
  label: string;
  leftSegments: InlineSegment[];
  rightSegments: InlineSegment[];
  leftPlain: string;
  rightPlain: string;
  ackMeta?: string;
}

function buildAckText(entry: HardwareDiffEntry): string | undefined {
  if (entry.ackStatus !== 'acked') return undefined;
  return `已由 ${entry.ackedBy || '管理员'} 核查${entry.ackNote ? `：${entry.ackNote}` : ''}`;
}

function renderSegments(segments: InlineSegment[], plain: string, tone: 'added' | 'removed' | 'context') {
  if (segments.length === 0) {
    return plain ? <span>{plain}</span> : null;
  }
  return (
    <>
      {segments.map((seg, i) =>
        seg.changed ? (
          <mark
            key={i}
            className={cn(
              'rounded-[2px] px-0.5 text-inherit',
              tone === 'added'
                ? 'bg-success/30 font-semibold'
                : tone === 'removed'
                  ? 'bg-destructive/30 font-semibold'
                  : 'bg-transparent',
            )}
          >
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function HardwareDiffView({
  entries,
  mode = 'unified',
  hunkSummary,
  className,
}: {
  entries: HardwareDiffEntry[];
  mode?: DiffViewMode;
  hunkSummary?: string;
  className?: string;
}) {
  const { unifiedRows, splitRows, oldCount, newCount } = useMemo(() => {
    const unified: UnifiedRow[] = [];
    const split: SplitRow[] = [];
    let oldLine = 1;
    let newLine = 1;

    for (const entry of entries) {
      const catLabel = INVENTORY_CATEGORY_LABELS[entry.category] ?? entry.category;
      const ackMeta = buildAckText(entry);

      if (entry.changeType === 'added') {
        const val = isRedundantValue(entry.label, entry.afterValue) ? '' : entry.afterValue;
        const n = newLine++;
        unified.push({
          key: `${entry.id}-add`,
          kind: 'added',
          oldLine: null,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          segments: [],
          plainValue: val,
          ackMeta,
        });
        split.push({
          key: `${entry.id}-split`,
          leftKind: 'empty',
          rightKind: 'added',
          oldLine: null,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          leftSegments: [],
          rightSegments: [],
          leftPlain: '',
          rightPlain: val,
          ackMeta,
        });
      } else if (entry.changeType === 'removed') {
        const val = isRedundantValue(entry.label, entry.beforeValue) ? '' : entry.beforeValue;
        const o = oldLine++;
        unified.push({
          key: `${entry.id}-del`,
          kind: 'removed',
          oldLine: o,
          newLine: null,
          categoryLabel: catLabel,
          label: entry.label,
          segments: [],
          plainValue: val,
          ackMeta,
        });
        split.push({
          key: `${entry.id}-split`,
          leftKind: 'removed',
          rightKind: 'empty',
          oldLine: o,
          newLine: null,
          categoryLabel: catLabel,
          label: entry.label,
          leftSegments: [],
          rightSegments: [],
          leftPlain: val,
          rightPlain: '',
          ackMeta,
        });
      } else if (entry.changeType === 'modified') {
        const beforeText = entry.beforeValue || '—';
        const afterText = entry.afterValue || '—';
        const { beforeSegments, afterSegments } = computeInlineDiff(beforeText, afterText);
        const o = oldLine++;
        const n = newLine++;
        unified.push({
          key: `${entry.id}-mod-del`,
          kind: 'removed',
          oldLine: o,
          newLine: null,
          categoryLabel: catLabel,
          label: entry.label,
          segments: beforeSegments,
          plainValue: beforeText,
        });
        unified.push({
          key: `${entry.id}-mod-add`,
          kind: 'added',
          oldLine: null,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          segments: afterSegments,
          plainValue: afterText,
          ackMeta,
        });
        split.push({
          key: `${entry.id}-split`,
          leftKind: 'removed',
          rightKind: 'added',
          oldLine: o,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          leftSegments: beforeSegments,
          rightSegments: afterSegments,
          leftPlain: beforeText,
          rightPlain: afterText,
          ackMeta,
        });
      } else {
        const val = isRedundantValue(entry.label, entry.afterValue || entry.beforeValue)
          ? ''
          : entry.afterValue || entry.beforeValue;
        const o = oldLine++;
        const n = newLine++;
        unified.push({
          key: `${entry.id}-ctx`,
          kind: 'context',
          oldLine: o,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          segments: [],
          plainValue: val,
        });
        split.push({
          key: `${entry.id}-split`,
          leftKind: 'context',
          rightKind: 'context',
          oldLine: o,
          newLine: n,
          categoryLabel: catLabel,
          label: entry.label,
          leftSegments: [],
          rightSegments: [],
          leftPlain: val,
          rightPlain: val,
        });
      }
    }

    return {
      unifiedRows: unified,
      splitRows: split,
      oldCount: oldLine - 1,
      newCount: newLine - 1,
    };
  }, [entries]);

  if (entries.length === 0) return null;

  return (
    <div
      data-hardware-diff={mode}
      className={cn(
        'overflow-x-auto bg-card font-mono text-xs leading-5',
        className,
      )}
    >
      {hunkSummary && (
        <div className="flex items-center gap-2 border-b border-border-seam bg-surface-recessed px-3 py-1 text-[11px] text-muted-foreground">
          <span className="shrink-0 select-none font-semibold text-primary">
            @@ -{oldCount > 0 ? `1,${oldCount}` : '0,0'} +{newCount > 0 ? `1,${newCount}` : '0,0'} @@
          </span>
          <span className="truncate font-sans text-foreground/85">{hunkSummary}</span>
        </div>
      )}

      {mode === 'unified' ? (
        <table className="w-full border-collapse text-left">
          <tbody>
            {unifiedRows.map((row) => {
              const isAdd = row.kind === 'added';
              const isDel = row.kind === 'removed';
              return (
                <tr
                  key={row.key}
                  data-diff-line={row.kind}
                  className={cn(
                    'border-b border-border-seam/45 last:border-b-0',
                    isAdd && 'bg-surface-success/65',
                    isDel && 'bg-surface-destructive/65',
                  )}
                >
                  <td
                    className={cn(
                      'w-9 select-none px-2 py-1 text-right text-[11px] tabular-nums text-subtle-foreground/80',
                      isAdd && 'bg-success/15',
                      isDel && 'bg-destructive/15',
                    )}
                  >
                    {row.oldLine ?? ''}
                  </td>
                  <td
                    className={cn(
                      'w-9 select-none border-r border-border-seam/60 px-2 py-1 text-right text-[11px] tabular-nums text-subtle-foreground/80',
                      isAdd && 'bg-success/15',
                      isDel && 'bg-destructive/15',
                    )}
                  >
                    {row.newLine ?? ''}
                  </td>
                  <td
                    className={cn(
                      'w-6 select-none py-1 text-center font-semibold',
                      isAdd
                        ? 'text-success-foreground'
                        : isDel
                          ? 'text-destructive-text'
                          : 'text-subtle-foreground',
                    )}
                  >
                    {isAdd ? '+' : isDel ? '-' : ' '}
                  </td>
                  <td className="py-1 pr-3 pl-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="shrink-0 rounded bg-background/55 px-1.5 py-0 font-sans text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border-seam/70">
                        {row.categoryLabel}
                      </span>
                      <span
                        className={cn(
                          'font-medium',
                          isAdd
                            ? 'text-success-foreground'
                            : isDel
                              ? 'text-destructive-text'
                              : 'text-foreground',
                        )}
                      >
                        {row.label}
                      </span>
                      {(row.segments.length > 0 || row.plainValue) && (
                        <>
                          <span aria-hidden="true" className="text-subtle-foreground">
                            ·
                          </span>
                          <span
                            className={cn(
                              'break-all',
                              isAdd
                                ? 'text-foreground'
                                : isDel
                                  ? 'text-foreground/85'
                                  : 'text-muted-foreground',
                            )}
                          >
                            {renderSegments(row.segments, row.plainValue, row.kind)}
                          </span>
                        </>
                      )}
                      {row.ackMeta && (
                        <span className="ml-auto inline-flex items-center gap-1 font-sans text-[11px] text-muted-foreground">
                          <Icon name="check" size={11} className="text-success-foreground" />
                          <span>{row.ackMeta}</span>
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <table className="w-full min-w-[780px] table-fixed border-collapse text-left">
          <colgroup>
            <col className="w-9" />
            <col className="w-6" />
            <col className="w-[calc(50%-3.75rem)]" />
            <col className="w-9" />
            <col className="w-6" />
            <col className="w-[calc(50%-3.75rem)]" />
          </colgroup>
          <tbody>
            {splitRows.map((row) => {
              const leftDel = row.leftKind === 'removed';
              const leftEmpty = row.leftKind === 'empty';
              const rightAdd = row.rightKind === 'added';
              const rightEmpty = row.rightKind === 'empty';
              return (
                <tr
                  key={row.key}
                  data-diff-split-row=""
                  className="border-b border-border-seam/45 last:border-b-0"
                >
                  {/* Left: Before */}
                  <td
                    className={cn(
                      'select-none border-r border-border-seam/50 px-2 py-1 text-right text-[11px] tabular-nums text-subtle-foreground/80',
                      leftDel && 'bg-destructive/15',
                      leftEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {row.oldLine ?? ''}
                  </td>
                  <td
                    className={cn(
                      'select-none py-1 text-center font-semibold',
                      leftDel && 'bg-surface-destructive/65 text-destructive-text',
                      leftEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {leftDel ? '-' : ''}
                  </td>
                  <td
                    className={cn(
                      'border-r border-border-seam py-1 pr-2.5 pl-1 align-top',
                      leftDel && 'bg-surface-destructive/65',
                      leftEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {!leftEmpty && (
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <span className="shrink-0 rounded bg-background/55 px-1.5 py-0 font-sans text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border-seam/70">
                          {row.categoryLabel}
                        </span>
                        <span
                          className={cn(
                            'font-medium',
                            leftDel ? 'text-destructive-text' : 'text-foreground',
                          )}
                        >
                          {row.label}
                        </span>
                        {(row.leftSegments.length > 0 || row.leftPlain) && (
                          <span className="break-all text-foreground/85">
                            · {renderSegments(row.leftSegments, row.leftPlain, leftDel ? 'removed' : 'context')}
                          </span>
                        )}
                      </div>
                    )}
                  </td>

                  {/* Right: After */}
                  <td
                    className={cn(
                      'select-none border-r border-border-seam/50 px-2 py-1 text-right text-[11px] tabular-nums text-subtle-foreground/80',
                      rightAdd && 'bg-success/15',
                      rightEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {row.newLine ?? ''}
                  </td>
                  <td
                    className={cn(
                      'select-none py-1 text-center font-semibold',
                      rightAdd && 'bg-surface-success/65 text-success-foreground',
                      rightEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {rightAdd ? '+' : ''}
                  </td>
                  <td
                    className={cn(
                      'py-1 pr-2.5 pl-1 align-top',
                      rightAdd && 'bg-surface-success/65',
                      rightEmpty && 'bg-surface-recessed/50',
                    )}
                  >
                    {!rightEmpty && (
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <span className="shrink-0 rounded bg-background/55 px-1.5 py-0 font-sans text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border-seam/70">
                          {row.categoryLabel}
                        </span>
                        <span
                          className={cn(
                            'font-medium',
                            rightAdd ? 'text-success-foreground' : 'text-foreground',
                          )}
                        >
                          {row.label}
                        </span>
                        {(row.rightSegments.length > 0 || row.rightPlain) && (
                          <span className="break-all text-foreground">
                            · {renderSegments(row.rightSegments, row.rightPlain, rightAdd ? 'added' : 'context')}
                          </span>
                        )}
                        {row.ackMeta && (
                          <span className="ml-auto inline-flex items-center gap-1 font-sans text-[11px] text-muted-foreground">
                            <Icon name="check" size={11} className="text-success-foreground" />
                            <span>{row.ackMeta}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * GitHub PR file-card container wrapping a diff batch header and collapsible body.
 */
export function HardwareDiffCard({
  headerLeft,
  headerRight,
  collapsed,
  onToggleCollapse,
  children,
  className,
}: {
  headerLeft: ReactNode;
  headerRight?: ReactNode;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-hardware-diff-card=""
      className={cn(
        'overflow-hidden rounded-lg border border-border-seam bg-card',
        className,
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 bg-surface-recessed/70 px-3 py-2',
          !collapsed && 'border-b border-border-seam',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开差异详情' : '折叠差异详情'}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              <Icon name={collapsed ? 'next' : 'down'} size={13} />
            </button>
          )}
          {headerLeft}
        </div>
        {headerRight && (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">{headerRight}</div>
        )}
      </div>
      {!collapsed && children}
    </div>
  );
}
