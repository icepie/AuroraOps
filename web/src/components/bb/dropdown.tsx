/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/dropdown-menu.tsx (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { cn } from './utils';

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;
export const DropdownMenuLabel = DropdownMenuPrimitive.Label;
export const DropdownMenuSeparator = DropdownMenuPrimitive.Separator;
export const DropdownMenuIndicator = DropdownMenuPrimitive.ItemIndicator;

type DropdownContentProps = React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>;
export const DropdownMenuContent = React.forwardRef<HTMLDivElement, DropdownContentProps>(
  ({ className, sideOffset = 5, collisionPadding = 8, ...props }, ref) => (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'menu-popup z-50 min-w-36 rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-[var(--bb-shadow-overlay)] outline-none',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  ),
);
DropdownMenuContent.displayName = 'DropdownMenuContent';

type DropdownMenuItemProps = React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
};
const neutralState = 'text-foreground focus:bg-state-hover';
const destructiveState = 'text-destructive-text focus:bg-surface-destructive focus:text-destructive-text';

export const DropdownMenuItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.Item>,
  DropdownMenuItemProps
>(({ className, inset, variant = 'default', ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(
      'menu-row relative flex min-h-7 cursor-default select-none items-center gap-2 rounded-md px-2 py-1 outline-none transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-3.5 [&>[data-icon-root]]:shrink-0',
      'max-md:pointer-coarse:min-h-10',
      variant === 'destructive' ? destructiveState : neutralState,
      inset && 'pl-7',
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = 'DropdownMenuItem';

export const DropdownMenuRadioItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      'menu-row menu-radio-row relative flex min-h-7 cursor-default select-none items-center gap-1.5 rounded-md px-2 py-1 outline-none transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
      'max-md:pointer-coarse:min-h-10',
      neutralState,
      className,
    )}
    {...props}
  />
));
DropdownMenuRadioItem.displayName = 'DropdownMenuRadioItem';
