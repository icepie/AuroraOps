/* Adapted from get-bb/bb@feac1ee
 * packages/shared-ui/src/components/ui/select.tsx (MIT, Michael Yong); see ./LICENSE.MIT.
 * AuroraOps uses the Radix Popper branch at every viewport with AuroraOps tokens and
 * upstream anchor-detachment closing (overlay-anchor.ts). */
import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { HugeiconsIcon } from '@hugeicons/react';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import { useCloseWhenAnchorDetaches } from './overlay-anchor';
import { cn } from './utils';

interface SelectOverlayContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SelectOverlayContext = React.createContext<SelectOverlayContextValue>({
  open: false,
  onOpenChange: () => {},
});

export function Select({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange: controlledOnOpenChange,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const isOpenControlled = controlledOpen !== undefined;
  const open = isOpenControlled ? controlledOpen : uncontrolledOpen;
  const onOpenChange = React.useCallback(
    (next: boolean) => {
      if (!isOpenControlled) setUncontrolledOpen(next);
      controlledOnOpenChange?.(next);
    },
    [controlledOnOpenChange, isOpenControlled],
  );
  const overlay = React.useMemo(
    () => ({ open, onOpenChange }),
    [onOpenChange, open],
  );

  return (
    <SelectOverlayContext.Provider value={overlay}>
      <SelectPrimitive.Root
        {...props}
        open={open}
        onOpenChange={onOpenChange}
      >
        {children}
      </SelectPrimitive.Root>
    </SelectOverlayContext.Provider>
  );
}

export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export const SelectTrigger = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => {
  const overlay = React.useContext(SelectOverlayContext);
  const anchorRef = useCloseWhenAnchorDetaches(ref, overlay.open, overlay.onOpenChange);

  return (
    <SelectPrimitive.Trigger
      ref={anchorRef}
      data-slot="select-trigger"
      className={cn(
        'group flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-left text-sm font-normal text-foreground transition-colors duration-150 hover:border-input hover:bg-state-hover hover:duration-0 data-[state=open]:border-ring data-[state=open]:bg-state-hover data-[placeholder]:text-subtle-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:bg-surface-recessed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-surface-recessed data-[disabled]:cursor-not-allowed data-[disabled]:bg-surface-recessed data-[disabled]:opacity-60 [&>span]:truncate max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-base motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={14}
          className="shrink-0 text-subtle-foreground transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
          focusable="false"
        />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
});
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

export const SelectScrollUpButton = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn('flex cursor-default items-center justify-center py-1 text-subtle-foreground', className)}
    {...props}
  >
    <HugeiconsIcon icon={ArrowUp01Icon} size={14} aria-hidden="true" focusable="false" />
  </SelectPrimitive.ScrollUpButton>
));
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName;

export const SelectScrollDownButton = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn('flex cursor-default items-center justify-center py-1 text-subtle-foreground', className)}
    {...props}
  >
    <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" focusable="false" />
  </SelectPrimitive.ScrollDownButton>
));
SelectScrollDownButton.displayName = SelectPrimitive.ScrollDownButton.displayName;

export const SelectContent = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = 'popper', sideOffset = 4, collisionPadding = 8, ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      data-slot="select-content"
      className={cn(
        'relative z-[70] max-h-[min(22rem,var(--radix-select-content-available-height,22rem))] min-w-32 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--bb-shadow-overlay)] outline-none motion-reduce:transition-none motion-reduce:animate-none',
        className,
      )}
      position={position}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      {...props}
    >
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        className={cn(
          'p-1',
          position === 'popper' && 'w-full min-w-[var(--radix-select-trigger-width)]',
        )}
      >
        {children}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
));
SelectContent.displayName = SelectPrimitive.Content.displayName;

export const SelectLabel = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn('px-2 py-1 text-[11px] font-medium text-subtle-foreground', className)}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

export const SelectItem = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(
      'relative flex w-full cursor-default select-none items-center rounded-md py-1.5 pl-2.5 pr-8 text-xs text-foreground outline-none transition-colors duration-100 hover:duration-0 focus:bg-state-hover data-[highlighted]:bg-state-hover data-[highlighted]:text-foreground data-[state=checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-50 max-md:pointer-coarse:min-h-10 max-md:pointer-coarse:text-sm motion-reduce:transition-none',
      className,
    )}
    {...props}
  >
    <span className="absolute right-2 flex size-4 items-center justify-center text-muted-foreground max-md:pointer-coarse:size-5">
      <SelectPrimitive.ItemIndicator>
        <HugeiconsIcon icon={Tick02Icon} size={14} aria-hidden="true" focusable="false" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

export const SelectSeparator = React.forwardRef<
  React.ComponentRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator ref={ref} className={cn('-mx-1 my-1 h-px bg-border-seam', className)} {...props} />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;
