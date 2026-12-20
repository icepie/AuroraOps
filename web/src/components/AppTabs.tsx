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
  type RefObject,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BBButton,
  Icon,
  MenuContent,
  MenuItem,
  MenuRoot,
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

export function AppTabs() {
  const navigate = useNavigate();
  const tabs = useWorkspaceTabs((s) => s.tabs);
  const activeKey = useWorkspaceTabs((s) => s.activeKey);
  const closeTab = useWorkspaceTabs((s) => s.closeTab);
  const closeOthers = useWorkspaceTabs((s) => s.closeOthers);
  const closeRight = useWorkspaceTabs((s) => s.closeRight);

  const stripRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const leftScrollButtonRef = useRef<HTMLButtonElement>(null);
  const rightScrollButtonRef = useRef<HTMLButtonElement>(null);

  const [overflow, setOverflow] = useState<TabStripOverflowState>(INITIAL_OVERFLOW_STATE);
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

  if (tabs.length === 0) return null;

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
                      data-tab-pill=""
                      data-state={active ? 'active' : 'inactive'}
                      data-pinned={tab.pinned ? 'true' : undefined}
                      className={cn(
                        `group/tab-pill relative inline-flex h-7 shrink-0 items-center rounded-md text-xs ${LIST_HOVER_TRANSITION} max-md:pointer-coarse:h-9 max-md:pointer-coarse:text-sm`,
                        active
                          ? 'bg-state-active font-medium text-foreground'
                          : 'bg-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground',
                      )}
                    >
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
              onSelect={() => {
                const next = closeTab(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭当前标签
            </MenuItem>
            <MenuItem
              onSelect={() => {
                const next = closeOthers(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭其他标签
            </MenuItem>
            <MenuItem
              onSelect={() => {
                const next = closeRight(activeKey);
                if (next) navigate(next);
              }}
            >
              关闭右侧标签
            </MenuItem>
          </MenuContent>
        </MenuRoot>
      </div>
    </div>
  );
}
