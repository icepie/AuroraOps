/* RDev-aligned Top 进程 panel with Tree/Flat toggle, search, sortable columns, and on-demand ProcessDetailDialog. */
import { useMemo, useState } from 'react';
import type { HostProcess } from '../../api/telemetry';
import {
  Button,
  Icon,
  Input,
  SegmentedControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '../../components/ui';
import { formatBytes, formatPercent, formatRate } from './monitor-primitives';
import { ProcessDetailDialog } from './ProcessDetailDialog';
import {
  buildProcessTree,
  flattenProcessTree,
  procMatchesQuery,
  resolveProcessIconSrc,
  type ProcessSortKey,
} from './process-tree';

type ProcessViewMode = 'tree' | 'flat';

function processStateClass(state?: string): string {
  switch ((state || '').toLowerCase()) {
    case 'running':
      return 'text-success-foreground';
    case 'disk':
      return 'text-warning-text';
    case 'zombie':
    case 'stopped':
      return 'text-destructive-text';
    default:
      return 'text-muted-foreground';
  }
}

export function ProcessesPanel({
  token,
  deviceId,
  processes,
  icons,
  totalCount,
  restricted,
  loading,
  error,
  online,
  onLoad,
}: {
  token?: string;
  deviceId: number | string;
  processes: HostProcess[] | null;
  icons?: Record<string, string> | null;
  totalCount?: number;
  restricted?: number;
  loading: boolean;
  error: string;
  online: boolean;
  onLoad: () => void;
}) {
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<ProcessViewMode>('tree');
  const [sortBy, setSortBy] = useState<ProcessSortKey>('cpu');
  const [sortDesc, setSortDesc] = useState(true);
  const [expandedPids, setExpandedPids] = useState<Set<number>>(() => new Set());
  const [selectedProcess, setSelectedProcess] = useState<HostProcess | null>(null);

  const toggleSort = (key: ProcessSortKey) => {
    if (sortBy === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortBy(key);
      setSortDesc(true);
    }
  };

  const toggleExpand = (pid: number) => {
    setExpandedPids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const hasProcessGpu = useMemo(
    () => Boolean(processes?.some((p) => (p.gpuPct ?? 0) > 0)),
    [processes],
  );
  const hasProcessThreads = useMemo(
    () => Boolean(processes?.some((p) => (p.threads ?? 0) > 0)),
    [processes],
  );
  const hasProcessDisk = useMemo(
    () => Boolean(processes?.some((p) => (p.diskReadBps ?? 0) + (p.diskWriteBps ?? 0) > 0)),
    [processes],
  );
  const hasProcessState = useMemo(
    () => Boolean(processes?.some((p) => Boolean(p.state))),
    [processes],
  );

  const treeRows = useMemo(() => {
    if (!processes) return null;
    const roots = buildProcessTree(processes, sortBy, sortDesc, query);
    return flattenProcessTree(roots, expandedPids, query.trim().length > 0);
  }, [processes, sortBy, sortDesc, query, expandedPids]);

  const flatProcesses = useMemo(() => {
    if (!processes) return null;
    const q = query.trim().toLowerCase();
    const filtered = q ? processes.filter((p) => procMatchesQuery(p, q)) : processes;
    const dir = sortDesc ? -1 : 1;
    return filtered.slice().sort((a, b) => {
      if (sortBy === 'memory') return (a.memBytes - b.memBytes) * dir;
      if (sortBy === 'gpu') return ((a.gpuPct ?? 0) - (b.gpuPct ?? 0)) * dir;
      if (sortBy === 'disk') {
        return (((a.diskReadBps ?? 0) + (a.diskWriteBps ?? 0)) - ((b.diskReadBps ?? 0) + (b.diskWriteBps ?? 0))) * dir;
      }
      if (sortBy === 'threads') return ((a.threads ?? 0) - (b.threads ?? 0)) * dir;
      if (sortBy === 'pid') return (a.pid - b.pid) * dir;
      return (a.cpuPct - b.cpuPct) * dir;
    });
  }, [processes, query, sortBy, sortDesc]);

  const rowCount = viewMode === 'tree' ? (treeRows?.length ?? 0) : (flatProcesses?.length ?? 0);
  const shownCount = processes?.length ?? 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>进程树与按需详情（点击任意行查看子进程、端口与完整命令）。</span>
          {shownCount > 0 && (
            <span className="inline-flex h-5 items-center rounded border border-border-seam bg-surface-recessed px-1.5 font-mono text-2xs tabular-nums text-foreground">
              {totalCount && totalCount > shownCount ? `${shownCount} / ${totalCount}` : shownCount}
            </span>
          )}
          {restricted && restricted > 0 ? (
            <span className="text-2xs text-muted-foreground/80">
              ({restricted} 受限)
            </span>
          ) : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {processes && processes.length > 0 && (
            <>
              <SegmentedControl<ProcessViewMode>
                value={viewMode}
                onChange={setViewMode}
                ariaLabel="进程展示视图"
                options={[
                  { value: 'tree', label: '树形' },
                  { value: 'flat', label: '平铺' },
                ]}
              />
              <div className="relative min-w-0 flex-1 sm:w-52 sm:flex-none">
                <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="筛选进程名或命令"
                  placeholder="筛选进程名或命令…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </>
          )}
          <Button
            kind="secondary"
            disabled={!online || loading}
            onClick={onLoad}
          >
            <Icon name="refresh" size={14} className={cn(loading && 'animate-spin motion-reduce:animate-none')} />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}

      {!processes ? (
        <div className="py-8 text-center text-xs text-muted-foreground">
          {loading ? '正在采集设备进程列表…' : online ? '点击「刷新」加载实时进程树。' : '设备当前离线，上线后可查看实时进程。'}
        </div>
      ) : rowCount === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground">
          {query.trim() ? '没有匹配的进程。' : '暂无进程数据。'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20 whitespace-nowrap first:pl-0">
                  <button
                    type="button"
                    onClick={() => toggleSort('pid')}
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  >
                    <span>PID</span>
                    {sortBy === 'pid' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                  </button>
                </TableHead>
                <TableHead className="whitespace-nowrap">进程</TableHead>
                {hasProcessState && (
                  <TableHead className="hidden whitespace-nowrap lg:table-cell">状态</TableHead>
                )}
                <TableHead className="hidden whitespace-nowrap sm:table-cell">用户</TableHead>
                {hasProcessThreads && (
                  <TableHead
                    className="hidden whitespace-nowrap text-right md:table-cell"
                    aria-sort={sortBy === 'threads' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort('threads')}
                      className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                    >
                      <span>线程</span>
                      {sortBy === 'threads' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                    </button>
                  </TableHead>
                )}
                <TableHead
                  className="whitespace-nowrap text-right"
                  aria-sort={sortBy === 'cpu' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort('cpu')}
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  >
                    <span>CPU</span>
                    {sortBy === 'cpu' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                  </button>
                </TableHead>
                {hasProcessGpu && (
                  <TableHead
                    className="whitespace-nowrap text-right"
                    aria-sort={sortBy === 'gpu' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort('gpu')}
                      className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                    >
                      <span>GPU</span>
                      {sortBy === 'gpu' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                    </button>
                  </TableHead>
                )}
                {hasProcessDisk && (
                  <TableHead
                    className="hidden whitespace-nowrap text-right xl:table-cell"
                    aria-sort={sortBy === 'disk' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort('disk')}
                      className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                    >
                      <span>磁盘 I/O</span>
                      {sortBy === 'disk' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                    </button>
                  </TableHead>
                )}
                <TableHead
                  className="whitespace-nowrap text-right last:pr-0"
                  aria-sort={sortBy === 'memory' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort('memory')}
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  >
                    <span>内存</span>
                    {sortBy === 'memory' && <Icon name={sortDesc ? 'arrowDown' : 'arrowUp'} size={12} />}
                  </button>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {viewMode === 'tree' && treeRows
                ? treeRows.map(({ node, depth, expanded, hasChildren }) => {
                    const proc = node.proc;
                    const showAgg = hasChildren && !expanded;
                    const displayCpu = showAgg ? node.aggCpuPct : proc.cpuPct;
                    const displayGpu = showAgg ? node.aggGpuPct : (proc.gpuPct ?? 0);
                    const displayMem = showAgg ? node.aggMemBytes : proc.memBytes;
                    const displayMemPct = showAgg ? node.aggMemPct : proc.memPct;
                    const displayThreads = showAgg ? node.aggThreads : (proc.threads ?? 0);
                    const displayDisk = showAgg
                      ? node.aggDiskReadBps + node.aggDiskWriteBps
                      : (proc.diskReadBps ?? 0) + (proc.diskWriteBps ?? 0);
                    const iconSrc = resolveProcessIconSrc(proc, icons);
                    const indentPx = Math.min(depth, 5) * 16;

                    return (
                      <TableRow
                        key={proc.pid}
                        tabIndex={0}
                        onClick={() => setSelectedProcess(proc)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedProcess(proc);
                          }
                        }}
                        className="cursor-pointer transition-colors hover:bg-surface-recessed/70 focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        <TableCell className="font-mono text-xs tabular-nums text-muted-foreground first:pl-0">
                          {proc.pid}
                        </TableCell>
                        <TableCell className="max-w-xl">
                          <div className="flex items-start gap-1.5" style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}>
                            {hasChildren ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleExpand(proc.pid);
                                }}
                                aria-label={expanded ? '折叠子进程' : '展开子进程'}
                                aria-expanded={expanded}
                                className="-ml-1 mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-xs text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                              >
                                <Icon name={expanded ? 'down' : 'right'} size={12} />
                              </button>
                            ) : (
                              <span className="mt-0.5 inline-block size-4 shrink-0" aria-hidden="true" />
                            )}
                            {iconSrc ? (
                              <img
                                src={iconSrc}
                                alt=""
                                className="mt-0.5 size-4 shrink-0 rounded-xs object-contain"
                                loading="lazy"
                              />
                            ) : (
                              <Icon
                                name="terminal"
                                size={14}
                                className="mt-0.5 shrink-0 text-muted-foreground/70"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-foreground">
                                  {proc.appName && !proc.isHelper ? proc.appName : proc.name}
                                </span>
                                {hasChildren && (
                                  <span
                                    className="inline-flex h-4 shrink-0 items-center rounded border border-border-seam bg-surface-recessed px-1 font-mono text-[10px] tabular-nums text-muted-foreground"
                                    title={`${node.descendantCount} 个子进程`}
                                  >
                                    {node.descendantCount}
                                  </span>
                                )}
                                {proc.isHelper && (
                                  <span className="inline-flex h-4 shrink-0 items-center rounded border border-border-seam px-1 text-[10px] text-muted-foreground">
                                    Helper
                                  </span>
                                )}
                              </div>
                              {proc.command && (
                                <div className="truncate font-mono text-2xs text-muted-foreground" title={proc.command}>
                                  {proc.command}
                                </div>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        {hasProcessState && (
                          <TableCell className={cn('hidden text-2xs whitespace-nowrap lg:table-cell', processStateClass(proc.state))}>
                            {proc.state || '—'}
                          </TableCell>
                        )}
                        <TableCell className="hidden text-xs whitespace-nowrap text-muted-foreground sm:table-cell">
                          {proc.user || '—'}
                        </TableCell>
                        {hasProcessThreads && (
                          <TableCell className="hidden text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground md:table-cell">
                            {displayThreads || '—'}
                          </TableCell>
                        )}
                        <TableCell
                          className="text-right font-mono text-xs whitespace-nowrap tabular-nums"
                          title={showAgg ? `自身：${formatPercent(proc.cpuPct)} · 含子进程：${formatPercent(node.aggCpuPct)}` : undefined}
                        >
                          {formatPercent(displayCpu)}
                        </TableCell>
                        {hasProcessGpu && (
                          <TableCell className="text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                            {displayGpu > 0 ? formatPercent(displayGpu) : '—'}
                          </TableCell>
                        )}
                        {hasProcessDisk && (
                          <TableCell className="hidden text-right font-mono text-2xs whitespace-nowrap tabular-nums text-muted-foreground xl:table-cell">
                            {displayDisk > 0 ? formatRate(displayDisk) : '—'}
                          </TableCell>
                        )}
                        <TableCell
                          className="text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground last:pr-0"
                          title={showAgg ? `自身：${formatBytes(proc.memBytes)} · 含子进程：${formatBytes(node.aggMemBytes)}` : undefined}
                        >
                          {formatBytes(displayMem)} ({formatPercent(displayMemPct)})
                        </TableCell>
                      </TableRow>
                    );
                  })
                : flatProcesses?.map((proc) => {
                    const iconSrc = resolveProcessIconSrc(proc, icons);
                    const diskTotal = (proc.diskReadBps ?? 0) + (proc.diskWriteBps ?? 0);
                    return (
                      <TableRow
                        key={proc.pid}
                        tabIndex={0}
                        onClick={() => setSelectedProcess(proc)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedProcess(proc);
                          }
                        }}
                        className="cursor-pointer transition-colors hover:bg-surface-recessed/70 focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        <TableCell className="font-mono text-xs tabular-nums text-muted-foreground first:pl-0">
                          {proc.pid}
                        </TableCell>
                        <TableCell className="max-w-xl">
                          <div className="flex items-start gap-2">
                            {iconSrc ? (
                              <img
                                src={iconSrc}
                                alt=""
                                className="mt-0.5 size-4 shrink-0 rounded-xs object-contain"
                                loading="lazy"
                              />
                            ) : (
                              <Icon
                                name="terminal"
                                size={14}
                                className="mt-0.5 shrink-0 text-muted-foreground/70"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-foreground">{proc.name}</span>
                                {proc.isHelper && (
                                  <span className="inline-flex h-4 shrink-0 items-center rounded border border-border-seam px-1 text-[10px] text-muted-foreground">
                                    Helper
                                  </span>
                                )}
                              </div>
                              {proc.command && (
                                <div className="truncate font-mono text-2xs text-muted-foreground" title={proc.command}>
                                  {proc.command}
                                </div>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        {hasProcessState && (
                          <TableCell className={cn('hidden text-2xs whitespace-nowrap lg:table-cell', processStateClass(proc.state))}>
                            {proc.state || '—'}
                          </TableCell>
                        )}
                        <TableCell className="hidden text-xs whitespace-nowrap text-muted-foreground sm:table-cell">
                          {proc.user || '—'}
                        </TableCell>
                        {hasProcessThreads && (
                          <TableCell className="hidden text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground md:table-cell">
                            {proc.threads || '—'}
                          </TableCell>
                        )}
                        <TableCell className="text-right font-mono text-xs whitespace-nowrap tabular-nums">
                          {formatPercent(proc.cpuPct)}
                        </TableCell>
                        {hasProcessGpu && (
                          <TableCell className="text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                            {(proc.gpuPct ?? 0) > 0 ? formatPercent(proc.gpuPct) : '—'}
                          </TableCell>
                        )}
                        {hasProcessDisk && (
                          <TableCell className="hidden text-right font-mono text-2xs whitespace-nowrap tabular-nums text-muted-foreground xl:table-cell">
                            {diskTotal > 0 ? formatRate(diskTotal) : '—'}
                          </TableCell>
                        )}
                        <TableCell className="text-right font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground last:pr-0">
                          {formatBytes(proc.memBytes)} ({formatPercent(proc.memPct)})
                        </TableCell>
                      </TableRow>
                    );
                  })}
            </TableBody>
          </Table>
        </div>
      )}

      <ProcessDetailDialog
        token={token}
        deviceId={deviceId}
        online={online}
        initialProcess={selectedProcess}
        listIcons={icons}
        onClose={() => setSelectedProcess(null)}
      />
    </div>
  );
}
