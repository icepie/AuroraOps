/* Portal-rendered floating Popover aligned with get-bb/bb popover semantics.
 * Renders into document.body so parent overflow-hidden sidebars never clip content. */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from './utils';

interface PopoverContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: React.RefObject<HTMLElement | null>;
}

const PopoverContext = React.createContext<PopoverContextValue | null>(null);

function usePopoverContext() {
  const ctx = React.useContext(PopoverContext);
  if (!ctx) throw new Error('Popover components must be rendered within <Popover>');
  return ctx;
}

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}

export function Popover({ open: controlledOpen, defaultOpen = false, onOpenChange, children }: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const value = React.useMemo(() => ({ open, setOpen, triggerRef }), [open, setOpen]);
  return <PopoverContext.Provider value={value}>{children}</PopoverContext.Provider>;
}

export interface PopoverTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

export const PopoverTrigger = React.forwardRef<HTMLButtonElement, PopoverTriggerProps>(
  function PopoverTrigger({ asChild, children, onClick, ...props }, ref) {
    const { open, setOpen, triggerRef } = usePopoverContext();

    const assignRef = React.useCallback(
      (node: HTMLElement | null) => {
        triggerRef.current = node;
        if (typeof ref === 'function') ref(node as HTMLButtonElement | null);
        else if (ref) (ref as React.MutableRefObject<HTMLButtonElement | null>).current = node as HTMLButtonElement | null;
      },
      [ref, triggerRef],
    );

    if (asChild && React.isValidElement<Record<string, unknown>>(children)) {
      const childProps = children.props as {
        onClick?: (e: React.MouseEvent<HTMLElement>) => void;
      };
      return React.cloneElement(children, {
        ...props,
        ref: assignRef,
        'aria-expanded': open,
        'aria-haspopup': 'dialog',
        'data-state': open ? 'open' : 'closed',
        onClick: (e: React.MouseEvent<HTMLElement>) => {
          childProps.onClick?.(e);
          if (!e.defaultPrevented) setOpen(!open);
        },
      });
    }

    return (
      <button
        ref={assignRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-state={open ? 'open' : 'closed'}
        onClick={(e) => {
          onClick?.(e);
          if (!e.defaultPrevented) setOpen(!open);
        }}
        {...props}
      >
        {children}
      </button>
    );
  },
);

export interface PopoverContentProps extends React.HTMLAttributes<HTMLDivElement> {
  side?: 'top' | 'bottom' | 'right' | 'left';
  align?: 'start' | 'end';
  sideOffset?: number;
  collisionPadding?: number;
}

export const PopoverContent = React.forwardRef<HTMLDivElement, PopoverContentProps>(
  function PopoverContent(
    {
      side = 'top',
      align = 'start',
      sideOffset = 8,
      collisionPadding = 12,
      className,
      style,
      children,
      ...props
    },
    ref,
  ) {
    const { open, setOpen, triggerRef } = usePopoverContext();
    const contentRef = React.useRef<HTMLDivElement | null>(null);
    const [coords, setCoords] = React.useState<{ left: number; top?: number; bottom?: number } | null>(null);

    const setMergedRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
      },
      [ref],
    );

    const updatePosition = React.useCallback(() => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const contentWidth = contentRef.current?.offsetWidth ?? 240;
      const contentHeight = contentRef.current?.offsetHeight ?? 200;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;

      if (side === 'right' || side === 'left') {
        let left = side === 'right' ? rect.right + sideOffset : rect.left - contentWidth - sideOffset;
        left = Math.max(collisionPadding, Math.min(left, vw - contentWidth - collisionPadding));
        let top = align === 'end' ? rect.bottom - contentHeight : rect.top;
        top = Math.max(collisionPadding, Math.min(top, vh - contentHeight - collisionPadding));
        setCoords({ left, top });
        return;
      }

      let left = align === 'end' ? rect.right - contentWidth : rect.left;
      left = Math.max(collisionPadding, Math.min(left, vw - contentWidth - collisionPadding));

      if (side === 'top') {
        const bottom = Math.max(collisionPadding, vh - rect.top + sideOffset);
        setCoords({ left, bottom });
      } else {
        const top = Math.max(collisionPadding, rect.bottom + sideOffset);
        setCoords({ left, top });
      }
    }, [align, collisionPadding, side, sideOffset, triggerRef]);

    React.useLayoutEffect(() => {
      if (!open) return;
      updatePosition();
      const onResize = () => updatePosition();
      window.addEventListener('resize', onResize);
      window.addEventListener('scroll', onResize, true);
      return () => {
        window.removeEventListener('resize', onResize);
        window.removeEventListener('scroll', onResize, true);
      };
    }, [open, updatePosition]);

    React.useEffect(() => {
      if (!open) return;
      const onPointerDown = (event: PointerEvent) => {
        const target = event.target as Node | null;
        if (!target) return;
        if (contentRef.current?.contains(target)) return;
        if (triggerRef.current?.contains(target)) return;
        setOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
        }
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown);
      };
    }, [open, setOpen, triggerRef]);

    if (!open || typeof document === 'undefined') return null;

    return createPortal(
      <div
        ref={setMergedRef}
        role="dialog"
        data-slot="popover-content"
        data-state="open"
        style={{
          position: 'fixed',
          left: coords ? coords.left : collisionPadding,
          top: coords?.top,
          bottom: coords?.bottom,
          zIndex: 60,
          ...style,
        }}
        className={cn(
          'rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-[var(--bb-shadow-overlay)] outline-none',
          className,
        )}
        {...props}
      >
        {children}
      </div>,
      document.body,
    );
  },
);
