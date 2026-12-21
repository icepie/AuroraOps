/* RDev recursive split-pane layout tree & draggable divider renderer (ported from rdev/web/ui/lib/split-layout.ts). */
import {
  Fragment,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '../../components/ui';

export interface PaneNode {
  type: 'pane';
  paneId: string;
}

export interface SplitNode {
  type: 'split';
  dir: 'row' | 'col';
  sizes: number[];
  children: LayoutNode[];
}

export type LayoutNode = PaneNode | SplitNode;

export interface SplitLayout {
  root: LayoutNode;
  focusedPaneId: string;
}

export type SplitSide = 'left' | 'right' | 'top' | 'bottom';
export type SplitPath = readonly number[];

export const MAX_TERMINAL_PANES = 8;

const MIN_SIZE = 0.15;
const MAX_SIZE = 0.85;

export function clampSplitPairFraction(fraction: number): number {
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, fraction));
}

export function singlePaneLayout(): SplitLayout {
  return { root: { type: 'pane', paneId: 'p1' }, focusedPaneId: 'p1' };
}

export function listPanes(root: LayoutNode): PaneNode[] {
  if (root.type === 'pane') return [root];
  return root.children.flatMap(listPanes);
}

export function countPanes(root: LayoutNode): number {
  return root.type === 'pane' ? 1 : root.children.reduce((n, c) => n + countPanes(c), 0);
}

export function findPane(root: LayoutNode, paneId: string): PaneNode | null {
  if (root.type === 'pane') return root.paneId === paneId ? root : null;
  for (const c of root.children) {
    const hit = findPane(c, paneId);
    if (hit) return hit;
  }
  return null;
}

function replacePaneNode(node: LayoutNode, paneId: string, replacement: LayoutNode): LayoutNode {
  if (node.type === 'pane') return node.paneId === paneId ? replacement : node;
  return { ...node, children: node.children.map((c) => replacePaneNode(c, paneId, replacement)) };
}

function nextPaneId(root: LayoutNode): string {
  let max = 0;
  for (const p of listPanes(root)) {
    const m = /^p(\d+)$/.exec(p.paneId);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return 'p' + (max + 1);
}

function insertPane(root: LayoutNode, targetPaneId: string, side: SplitSide, pane: PaneNode): LayoutNode {
  const dir: SplitNode['dir'] = side === 'left' || side === 'right' ? 'row' : 'col';
  const first = side === 'left' || side === 'top';
  const target = findPane(root, targetPaneId);
  if (!target) return root;
  const wrapped: SplitNode = {
    type: 'split',
    dir,
    sizes: [0.5, 0.5],
    children: first ? [pane, target] : [target, pane],
  };
  return replacePaneNode(root, targetPaneId, wrapped);
}

export function splitPane(layout: SplitLayout, targetPaneId: string, side: SplitSide): { layout: SplitLayout; newPaneId: string | null } {
  if (countPanes(layout.root) >= MAX_TERMINAL_PANES) return { layout, newPaneId: null };
  if (!findPane(layout.root, targetPaneId)) return { layout, newPaneId: null };
  const pane: PaneNode = { type: 'pane', paneId: nextPaneId(layout.root) };
  return {
    layout: { root: insertPane(layout.root, targetPaneId, side, pane), focusedPaneId: pane.paneId },
    newPaneId: pane.paneId,
  };
}

function detachPane(node: LayoutNode, paneId: string): { node: LayoutNode | null; detached: PaneNode | null } {
  if (node.type === 'pane') {
    return node.paneId === paneId ? { node: null, detached: node } : { node, detached: null };
  }
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  let detached: PaneNode | null = null;
  node.children.forEach((c, i) => {
    const r = detachPane(c, paneId);
    if (r.detached) detached = r.detached;
    if (r.node) {
      children.push(r.node);
      sizes.push(node.sizes[i] ?? 1 / node.children.length);
    }
  });
  if (children.length === 0) return { node: null, detached };
  if (children.length === 1) return { node: children[0], detached };
  const rest = sizes.reduce((a, b) => a + b, 0);
  const norm = rest > 0 ? sizes.map((s) => s / rest) : sizes.map(() => 1 / sizes.length);
  return { node: { ...node, children, sizes: norm }, detached };
}

export function removePane(layout: SplitLayout, paneId: string): SplitLayout {
  const { node, detached } = detachPane(layout.root, paneId);
  if (!detached || !node) return layout;
  const panes = listPanes(node);
  const focusedPaneId =
    layout.focusedPaneId === paneId ? (panes[0]?.paneId ?? paneId) : layout.focusedPaneId;
  return { root: node, focusedPaneId };
}

function normalizeSizes(sizes: readonly number[], childCount: number): number[] {
  if (sizes.length !== childCount || sizes.some((s) => !(s > 0))) {
    return Array.from({ length: childCount }, () => 1 / childCount);
  }
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) return sizes.map((s) => s / sum);
  return [...sizes];
}

function updateSplitAtPath(
  node: LayoutNode,
  splitPath: SplitPath,
  pathIndex: number,
  update: (split: SplitNode) => SplitNode | null,
): LayoutNode | null {
  if (pathIndex === splitPath.length) {
    if (node.type !== 'split') return node;
    return update({ ...node, sizes: normalizeSizes(node.sizes, node.children.length) });
  }
  if (node.type !== 'split') return node;
  const childIdx = splitPath[pathIndex];
  if (childIdx < 0 || childIdx >= node.children.length) return node;
  const next = updateSplitAtPath(node.children[childIdx], splitPath, pathIndex + 1, update);
  if (next === null) return node;
  const children = [...node.children];
  children[childIdx] = next;
  return { ...node, children, sizes: normalizeSizes(node.sizes, children.length) };
}

export function resizeSplit(
  layout: SplitLayout,
  splitPath: SplitPath,
  childIndex: number,
  fraction: number,
): SplitLayout {
  const root = updateSplitAtPath(layout.root, splitPath, 0, (split) => {
    if (childIndex < 0 || childIndex + 1 >= split.children.length) return split;
    const a = split.sizes[childIndex];
    const b = split.sizes[childIndex + 1];
    const pair = a + b;
    if (pair <= 0) return split;
    const na = pair * clampSplitPairFraction(fraction);
    const sizes = [...split.sizes];
    sizes[childIndex] = na;
    sizes[childIndex + 1] = pair - na;
    return { ...split, sizes };
  });
  return root ? { ...layout, root } : layout;
}

export function setFocus(layout: SplitLayout, paneId: string): SplitLayout {
  if (!findPane(layout.root, paneId)) return layout;
  return { ...layout, focusedPaneId: paneId };
}

function SplitHandle({
  dir,
  onDrag,
}: {
  dir: 'row' | 'col';
  onDrag: (pairFraction: number) => void;
}) {
  const session = useRef<{ start: number; size: number } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const parent = e.currentTarget.closest('[role="separator"]')?.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    session.current = {
      start: dir === 'row' ? e.clientX : e.clientY,
      size: dir === 'row' ? rect.width : rect.height,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const s = session.current;
    const handle = e.currentTarget.closest('[role="separator"]');
    if (!s || !handle) return;
    const prev = handle.previousElementSibling;
    const next = handle.nextElementSibling;
    if (!prev || !next) return;
    const prevRect = prev.getBoundingClientRect();
    const nextRect = next.getBoundingClientRect();
    const pairPx =
      dir === 'row' ? prevRect.width + nextRect.width : prevRect.height + nextRect.height;
    if (pairPx <= 0 || s.size <= 0) return;
    const base = dir === 'row' ? prevRect.width / pairPx : prevRect.height / pairPx;
    const delta = ((dir === 'row' ? e.clientX : e.clientY) - s.start) / pairPx;
    onDrag(base + delta);
    session.current = { ...s, start: dir === 'row' ? e.clientX : e.clientY };
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLSpanElement>) => {
    session.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <span
      role="separator"
      aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'}
      className={cn(
        'relative z-10 shrink-0 bg-border-seam transition-colors hover:bg-ring/40 active:bg-ring/40',
        dir === 'row' ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'absolute z-10 touch-none bg-transparent',
          dir === 'row'
            ? 'top-0 -left-1.5 h-full w-3 cursor-col-resize'
            : '-top-1.5 left-0 h-3 w-full cursor-row-resize',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
    </span>
  );
}

function NodeView({
  node,
  path,
  renderPane,
  onResize,
}: {
  node: LayoutNode;
  path: SplitPath;
  renderPane: (pane: PaneNode) => ReactNode;
  onResize: (path: SplitPath, childIndex: number, pairFraction: number) => void;
}) {
  if (node.type === 'pane') {
    return (
      <div
        data-pane-id={node.paneId}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {renderPane(node)}
      </div>
    );
  }
  return (
    <div
      className={cn(
        'flex min-h-0 min-w-0 flex-1',
        node.dir === 'row' ? 'flex-row' : 'flex-col',
      )}
    >
      {node.children.map((child, i) => (
        <Fragment key={child.type === 'pane' ? child.paneId : i}>
          {i > 0 && (
            <SplitHandle dir={node.dir} onDrag={(f) => onResize(path, i - 1, f)} />
          )}
          <div
            style={{ flexGrow: node.sizes[i] ?? 1, flexBasis: 0 }}
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            <NodeView
              node={child}
              path={[...path, i]}
              renderPane={renderPane}
              onResize={onResize}
            />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

export function SplitContainer({
  root,
  renderPane,
  onResize,
}: {
  root: LayoutNode;
  renderPane: (pane: PaneNode) => ReactNode;
  onResize: (path: SplitPath, childIndex: number, pairFraction: number) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <NodeView node={root} path={[]} renderPane={renderPane} onResize={onResize} />
    </div>
  );
}
