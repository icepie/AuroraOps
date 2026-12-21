/* Workspace tab strip visuals and overflow motion aligned with get-bb/bb@feac1ee
 * (apps/app/src/components/ui/tab-pill.tsx & SecondaryPanelTabStrip.tsx, MIT, Michael Yong).
 * Preserves AuroraOps tab state, navigation, pinning, and close-action semantics. */
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  BBButton,
  Icon,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  OverflowFade,
  cn,
} from './ui';
import { useWorkspaceTabs } from '../state/tabs';

const CHEVRON_SCROLL_STEP_PX = 140;
const EDGE_EPSILON_PX = 1;

const LIST_HOVER_TRANSITION = 'transition-none';
const CONTROL_HOVER_TRANSITION =
  'transition-colors duration-150 hover:duration-0 motion-reduce:transition-none';

const TAB_STRIP_SCROLL_BUTTON_CLASS =
  'h-7 w-5 rounded-md p-0 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9';

const TAB_PILL_AFFORDANCE_BUTTON_BASE_CLASS =
  'group/tab-pill-affordance inline-flex size-5 shrink-0 items-center justify-center rounded-sm focus-visible:outline-none disabled:pointer-events-none max-md:pointer-coarse:size-6';

const TAB_PILL_AFFORDANCE_SURFACE_CLASS =
  'inline-flex size-full items-center justify-center rounded-sm transition-colors duration-150 hover:duration-0 group-hover/tab-pill-affordance:bg-muted-foreground/15 group-focus-visible/tab-pill-affordance:ring-1 group-focus-visible/tab-pill-affordance:ring-ring motion-reduce:transition-none';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface TabStripOverflowState {
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

const INITIAL_OVERFLOW_STATE: TabStripOverflowState = {
  hasOverflow: false,
  canScrollLeft: false,
  canScrollRight: false,
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

interface TabStripScrollButtonProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  direction: 'left' | 'right';
  canScroll: boolean;
  onClick: () => void;
}

function TabStripScrollButton({
  buttonRef,
  direction,
  canScroll,
  onClick,
}: TabStripScrollButtonProps) {
  const label = direction === 'left' ? '向左滚动标签' : '向右滚动标签';
  return (
    <BBButton
      ref={buttonRef}
      type="button"
      variant="ghost"
      size={null}
      tabIndex={canScroll ? 0 : -1}
      aria-hidden={!canScroll}
      aria-label={label}
      data-tab-strip-scroll={direction}
      onClick={onClick}
      className={cn(
        'z-20 shrink-0 bg-sidebar text-muted-foreground/70 shadow-none hover:bg-state-hover hover:text-foreground focus-visible:bg-sidebar focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        canScroll
          ? TAB_STRIP_SCROLL_BUTTON_CLASS
          : 'h-7 w-0 overflow-hidden p-0 max-md:pointer-coarse:h-9',
        'transition-opacity duration-150 motion-reduce:transition-none',
        canScroll ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <Icon
        name={direction === 'left' ? 'left' : 'right'}
        size={14}
        className="size-3.5 max-md:pointer-coarse:size-5"
      />
    </BBButton>
  );
}

interface ContextMenuState {
  tabKey: string;
  x: number;
  y: number;
}

interface DropIndicatorState {
  targetKey: string;
  position: 'before' | 'after';
}

export function AppTabs() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const tabs = useWorkspaceTabs((s) => s.tabs);
  const activeKey = useWorkspaceTabs((s) => s.activeKey);
  const closeTab = useWorkspaceTabs((s) => s.closeTab);
  const closeLeft = useWorkspaceTabs((s) => s.closeLeft);
  const closeOthers = useWorkspaceTabs((s) => s.closeOthers);
  const closeRight = useWorkspaceTabs((s) => s.closeRight);
  const closeAll = useWorkspaceTabs((s) => s.closeAll);
  const reorderTab = useWorkspaceTabs((s) => s.reorderTab);

  const stripRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const leftScrollButtonRef = useRef<HTMLButtonElement>(null);
  const rightScrollButtonRef = useRef<HTMLButtonElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const [overflow, setOverflow] = useState<TabStripOverflowState>(INITIAL_OVERFLOW_STATE);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const maxScrollLeftRef = useRef(0);
  const stripWidthRef = useRef(0);
  const hasOverflowRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);

  const applyEdgeFlags = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const maxScrollLeft = maxScrollLeftRef.current;
    const hasOverflow = hasOverflowRef.current;
    const isScrollable = hasOverflow && maxScrollLeft > EDGE_EPSILON_PX;
    const { scrollLeft } = viewport;
    const canScrollLeft = isScrollable && scrollLeft > EDGE_EPSILON_PX;
    const canScrollRight = isScrollable && scrollLeft < maxScrollLeft - EDGE_EPSILON_PX;
    setOverflow((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { hasOverflow, canScrollLeft, canScrollRight },
    );
  }, []);

  const revealActiveTab = useCallback(() => {
    const activeEl = activeTabRef.current;
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, []);

  const measureCapacity = useCallback(() => {
    const strip = stripRef.current;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (strip === null || viewport === null || content === null) return;
    const stripWidth = strip.clientWidth;
    const hasOverflow = content.scrollWidth > stripWidth + EDGE_EPSILON_PX;
    if (hasOverflow && hasOverflowRef.current && stripWidth < stripWidthRef.current) {
      revealActiveTab();
    }
    stripWidthRef.current = stripWidth;
    hasOverflowRef.current = hasOverflow;
    maxScrollLeftRef.current = hasOverflow
      ? Math.max(0, viewport.scrollWidth - viewport.clientWidth)
      : 0;
    applyEdgeFlags();
  }, [applyEdgeFlags, revealActiveTab]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;

    const handleScroll = () => {
      if (scrollFrameRef.current !== null) return;
      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        applyEdgeFlags();
      });
    };
    viewport.addEventListener('scroll', handleScroll, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        measureCapacity();
      });
      for (const target of [stripRef.current, viewport, contentRef.current]) {
        if (target !== null) observer.observe(target);
      }
    }

    return () => {
      viewport.removeEventListener('scroll', handleScroll);
      observer?.disconnect();
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, [applyEdgeFlags, measureCapacity]);

  useEffect(() => {
    measureCapacity();
  }, [tabs, measureCapacity]);

  useEffect(() => {
    let active = true;
    void document.fonts?.ready?.then(() => {
      if (active) measureCapacity();
    });
    return () => {
      active = false;
    };
  }, [measureCapacity]);

  useIsomorphicLayoutEffect(() => {
    revealActiveTab();
  }, [activeKey, overflow.hasOverflow, revealActiveTab]);

  useIsomorphicLayoutEffect(() => {
    const focusedElement = document.activeElement;
    const activeTabButton =
      activeTabRef.current?.querySelector<HTMLButtonElement>('[role="tab"]') ?? null;
    if (!overflow.canScrollLeft && focusedElement === leftScrollButtonRef.current) {
      (overflow.canScrollRight ? rightScrollButtonRef.current : activeTabButton)?.focus();
      return;
    }
    if (!overflow.canScrollRight && focusedElement === rightScrollButtonRef.current) {
      (overflow.canScrollLeft ? leftScrollButtonRef.current : activeTabButton)?.focus();
    }
  }, [overflow.canScrollLeft, overflow.canScrollRight]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0 || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const maxScrollLeft = maxScrollLeftRef.current;
      if (maxScrollLeft <= EDGE_EPSILON_PX) return;
      const { scrollLeft } = viewport;
      const canScrollInWheelDirection =
        event.deltaY > 0
          ? scrollLeft < maxScrollLeft - EDGE_EPSILON_PX
          : scrollLeft > EDGE_EPSILON_PX;
      if (!canScrollInWheelDirection) return;
      viewport.scrollLeft = Math.min(maxScrollLeft, Math.max(0, scrollLeft + event.deltaY));
      event.preventDefault();
    };
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
    };
  }, []);

  const scrollByStep = useCallback((direction: -1 | 1) => {
    viewportRef.current?.scrollBy({
      left: direction * CHEVRON_SCROLL_STEP_PX,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (event: PointerEvent | MouseEvent) => {
      if (contextMenuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
      }
    };
    const handleDismiss = () => setContextMenu(null);

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [contextMenu]);

  const handleOpenContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, tabKey: string) => {
      event.preventDefault();
      event.stopPropagation();
      const menuWidth = 176;
      const menuHeight = 228;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const x = Math.max(8, Math.min(event.clientX, vw - menuWidth - 8));
      const y = Math.max(8, Math.min(event.clientY, vh - menuHeight - 8));
      setContextMenu({ tabKey, x, y });
    },
    [],
  );

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>, tabKey: string, pinned?: boolean) => {
      if (pinned) {
        event.preventDefault();
        return;
      }
      setContextMenu(null);
      setDraggingKey(tabKey);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', tabKey);
      }
    },
    [],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, targetKey: string, targetPinned?: boolean) => {
      if (targetPinned) return;
      const sourceKey = draggingKey || event.dataTransfer?.getData('text/plain') || '';
      if (!sourceKey || sourceKey === targetKey) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
      }
      const rect = event.currentTarget.getBoundingClientRect();
      const position: 'before' | 'after' =
        event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      setDropIndicator((prev) =>
        prev?.targetKey === targetKey && prev.position === position
          ? prev
          : { targetKey, position },
      );
    },
    [draggingKey],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, targetKey: string, targetPinned?: boolean) => {
      event.preventDefault();
      if (!targetPinned) {
        const sourceKey = draggingKey || event.dataTransfer?.getData('text/plain') || '';
        const position =
          dropIndicator?.targetKey === targetKey ? dropIndicator.position : 'before';
        if (sourceKey && sourceKey !== targetKey) {
          reorderTab(sourceKey, targetKey, position);
        }
      }
      setDraggingKey(null);
      setDropIndicator(null);
    },
    [draggingKey, dropIndicator, reorderTab],
  );

  const handleDragEnd = useCallback(() => {
    setDraggingKey(null);
    setDropIndicator(null);
  }, []);

  const refreshTab = useCallback(
    (tabPath: string) => {
      navigate(tabPath);
      void queryClient.invalidateQueries();
    },
    [navigate, queryClient],
  );

  if (tabs.length === 0) return null;

  const activeIdx = tabs.findIndex((t) => t.key === activeKey);
  const activeTabObj = activeIdx >= 0 ? tabs[activeIdx] : undefined;
  const activeHasLeftClosable =
    activeIdx > 0 && tabs.slice(0, activeIdx).some((t) => !t.pinned);
  const activeHasRightClosable =
    activeIdx >= 0 && tabs.slice(activeIdx + 1).some((t) => !t.pinned);
  const activeHasOtherClosable = tabs.some((t) => !t.pinned && t.key !== activeKey);
  const hasAnyClosable = tabs.some((t) => !t.pinned);

  const ctxIdx = contextMenu ? tabs.findIndex((t) => t.key === contextMenu.tabKey) : -1;
  const ctxTab = ctxIdx >= 0 ? tabs[ctxIdx] : undefined;
  const ctxHasLeftClosable =
    ctxIdx > 0 && tabs.slice(0, ctxIdx).some((t) => !t.pinned);
  const ctxHasRightClosable =
    ctxIdx >= 0 && tabs.slice(ctxIdx + 1).some((t) => !t.pinned);
  const ctxHasOtherClosable = Boolean(
    ctxTab && tabs.some((t) => !t.pinned && t.key !== ctxTab.key),
  );

  return (
    <div
      data-workspace-tabs=""
      data-surface-tone="sidebar"
      className="flex min-w-0 items-center justify-between gap-1.5 border-b border-border-seam bg-sidebar px-4 py-1.5 select-none max-[850px]:px-3"
    >
      <div
        ref={stripRef}
        data-workspace-tab-strip=""
        className="relative flex min-w-0 flex-1 items-center"
      >
        <TabStripScrollButton
          buttonRef={leftScrollButtonRef}
          direction="left"
          canScroll={overflow.canScrollLeft}
          onClick={() => scrollByStep(-1)}
        />
        <div data-workspace-tab-scroll-region="" className="relative min-w-0">
          <OverflowFade
            placement="left"
            tone="sidebar"
            className={cn(
              'z-10 transition-opacity duration-150 motion-reduce:transition-none',
              overflow.canScrollLeft ? 'opacity-100' : 'opacity-0',
            )}
          />
          <OverflowFade
            placement="right"
            tone="sidebar"
            className={cn(
              'z-10 transition-opacity duration-150 motion-reduce:transition-none',
              overflow.canScrollRight ? 'opacity-100' : 'opacity-0',
            )}
          />
          <div
            ref={viewportRef}
            className="no-scrollbar min-w-0 scroll-px-6 overflow-x-auto overflow-y-hidden"
          >
            <div
              ref={contentRef}
              role="tablist"
              aria-label="已打开页面标签"
              data-workspace-tab-content=""
              className="flex w-max items-center gap-1"
            >
              {tabs.map((tab, index) => {
                const active = tab.key === activeKey;
                const isDragging = draggingKey === tab.key;
                const dropBefore =
                  dropIndicator?.targetKey === tab.key && dropIndicator.position === 'before';
                const dropAfter =
                  dropIndicator?.targetKey === tab.key && dropIndicator.position === 'after';
                const showPinnedDivider =
                  index > 0 && Boolean(tabs[index - 1]?.pinned) && !tab.pinned;
                return (
                  <Fragment key={tab.key}>
                    {showPinnedDivider && (
                      <span
                        aria-hidden="true"
                        data-workspace-tab-divider=""
                        className="mx-0.5 h-3.5 w-px shrink-0 bg-border-seam"
                      />
                    )}
                    <div
                      ref={active ? activeTabRef : undefined}
                      role="presentation"
                      draggable={!tab.pinned}
                      data-tab-pill=""
                      data-tab-key={tab.key}
                      data-state={active ? 'active' : 'inactive'}
                      data-pinned={tab.pinned ? 'true' : undefined}
                      data-dragging={isDragging ? 'true' : undefined}
                      onContextMenu={(event) => handleOpenContextMenu(event, tab.key)}
                      onAuxClick={(event) => {
                        if (event.button === 1 && !tab.pinned) {
                          event.preventDefault();
                          const next = closeTab(tab.key);
                          if (next) navigate(next);
                        }
                      }}
                      onDragStart={(event) => handleDragStart(event, tab.key, tab.pinned)}
                      onDragOver={(event) => handleDragOver(event, tab.key, tab.pinned)}
                      onDrop={(event) => handleDrop(event, tab.key, tab.pinned)}
                      onDragEnd={handleDragEnd}
                      className={cn(
                        `group/tab-pill relative inline-flex h-7 shrink-0 items-center rounded-md text-xs ${LIST_HOVER_TRANSITION} max-md:pointer-coarse:h-9 max-md:pointer-coarse:text-sm`,
                        active
                          ? 'bg-state-active font-medium text-foreground'
                          : 'bg-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground',
                        !tab.pinned && 'cursor-grab active:cursor-grabbing',
                        isDragging && 'opacity-45',
                      )}
                    >
                      {dropBefore && (
                        <span
                          aria-hidden="true"
                          data-tab-drop-indicator="before"
                          className="pointer-events-none absolute -left-0.5 top-1 bottom-1 w-0.5 rounded-full bg-foreground"
                        />
                      )}
                      {dropAfter && (
                        <span
                          aria-hidden="true"
                          data-tab-drop-indicator="after"
                          className="pointer-events-none absolute -right-0.5 top-1 bottom-1 w-0.5 rounded-full bg-foreground"
                        />
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={cn(
                          'flex h-full min-w-0 cursor-pointer items-center rounded-md bg-transparent text-left text-inherit focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                          tab.pinned ? 'px-2.5' : 'pl-2.5 pr-1',
                        )}
                        onClick={() => navigate(tab.path)}
                      >
                        <span
                          className="max-w-[160px] truncate max-sm:max-w-[132px]"
                          title={tab.title}
                        >
                          {tab.title}
                        </span>
                      </button>
                      {!tab.pinned && (
                        <button
                          type="button"
                          aria-label={`关闭标签 ${tab.title}`}
                          data-tab-pill-close=""
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = closeTab(tab.key);
                            if (next) navigate(next);
                          }}
                          className={cn(
                            'mr-1 cursor-pointer text-muted-foreground/70 hover:text-foreground',
                            TAB_PILL_AFFORDANCE_BUTTON_BASE_CLASS,
                            'transition-[opacity,color] duration-150 hover:duration-0 motion-reduce:transition-none',
                            active
                              ? 'pointer-events-auto opacity-100'
                              : 'pointer-events-none opacity-0 group-hover/tab-pill:pointer-events-auto group-hover/tab-pill:opacity-100 group-focus-within/tab-pill:pointer-events-auto group-focus-within/tab-pill:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
                          )}
                        >
                          <span className={TAB_PILL_AFFORDANCE_SURFACE_CLASS}>
                            <Icon
                              name="close"
                              size={12}
                              className="size-3 max-md:pointer-coarse:size-4"
                            />
                          </span>
                        </button>
                      )}
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </div>
        <TabStripScrollButton
          buttonRef={rightScrollButtonRef}
          direction="right"
          canScroll={overflow.canScrollRight}
          onClick={() => scrollByStep(1)}
        />
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          data-workspace-tab-actions-divider=""
          className="h-4 w-px shrink-0 bg-border-seam"
        />
        <MenuRoot>
          <MenuTrigger asChild>
            <BBButton
              variant="ghost"
              size={null}
              aria-label="标签操作"
              className={cn(
                'h-7 w-7 shrink-0 rounded-md p-0 text-muted-foreground/70 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active data-[state=open]:text-foreground max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9',
                CONTROL_HOVER_TRANSITION,
              )}
            >
              <Icon name="down" size={13} className="size-3.5 max-md:pointer-coarse:size-4" />
            </BBButton>
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem
              disabled={!activeTabObj}
              onSelect={() => {
                if (activeTabObj) refreshTab(activeTabObj.path);
              }}
            >
              重新加载当前页
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={!activeTabObj || Boolean(activeTabObj.pinned)}
              onSelect={() => {
                const next = closeTab(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭当前标签
            </MenuItem>
            <MenuItem
              disabled={!activeHasLeftClosable}
              onSelect={() => {
                const next = closeLeft(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭左侧标签
            </MenuItem>
            <MenuItem
              disabled={!activeHasRightClosable}
              onSelect={() => {
                const next = closeRight(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭右侧标签
            </MenuItem>
            <MenuItem
              disabled={!activeHasOtherClosable}
              onSelect={() => {
                const next = closeOthers(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭其他标签
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={!hasAnyClosable}
              onSelect={() => {
                navigate(closeAll());
              }}
            >
              关闭全部标签
            </MenuItem>
          </MenuContent>
        </MenuRoot>
      </div>

      {contextMenu &&
        ctxTab &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={contextMenuRef}
            role="menu"
            aria-label={`标签 ${ctxTab.title} 菜单`}
            data-tab-context-menu=""
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-50 min-w-[168px] rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
              onClick={() => {
                setContextMenu(null);
                refreshTab(ctxTab.path);
              }}
            >
              <Icon name="refresh" size={13} className="text-muted-foreground" />
              <span>重新加载</span>
            </button>
            <div className="my-1 h-px bg-border-seam" role="separator" />
            <button
              type="button"
              role="menuitem"
              disabled={Boolean(ctxTab.pinned)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
              onClick={() => {
                setContextMenu(null);
                const next = closeTab(ctxTab.key);
                if (next) navigate(next);
              }}
            >
              <Icon name="close" size={13} className="text-muted-foreground" />
              <span>关闭当前标签</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!ctxHasLeftClosable}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
              onClick={() => {
                setContextMenu(null);
                const next = closeLeft(ctxTab.key);
                if (next) navigate(next);
              }}
            >
              <Icon name="left" size={13} className="text-muted-foreground" />
              <span>关闭左侧标签</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!ctxHasRightClosable}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
              onClick={() => {
                setContextMenu(null);
                const next = closeRight(ctxTab.key);
                if (next) navigate(next);
              }}
            >
              <Icon name="right" size={13} className="text-muted-foreground" />
              <span>关闭右侧标签</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!ctxHasOtherClosable}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
              onClick={() => {
                setContextMenu(null);
                const next = closeOthers(ctxTab.key);
                if (next) navigate(next);
              }}
            >
              <span className="inline-block size-3.5" aria-hidden="true" />
              <span>关闭其他标签</span>
            </button>
            <div className="my-1 h-px bg-border-seam" role="separator" />
            <button
              type="button"
              role="menuitem"
              disabled={!hasAnyClosable}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-destructive-text hover:bg-surface-destructive focus-visible:bg-surface-destructive focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
              onClick={() => {
                setContextMenu(null);
                navigate(closeAll());
              }}
            >
              <span className="inline-block size-3.5" aria-hidden="true" />
              <span>关闭全部标签</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
