/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/dropdown-menu.tsx (MIT, Michael Yong); see LICENSE.MIT.
 * The portal version serves both mouse and touch; keep native Radix focus handling. */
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
      <DropdownMenuPrimitive.Content ref={ref} sideOffset={sideOffset} collisionPadding={collisionPadding}
        className={cn('menu-popup z-50 min-w-28 rounded-md border outline-none', className)} {...props} />
    </DropdownMenuPrimitive.Portal>
  ),
);
DropdownMenuContent.displayName = 'DropdownMenuContent';

type DropdownMenuItemProps = React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
};
const neutralState = 'focus:bg-[var(--ao-hover)] focus:text-[var(--ao-ink)]';
const destructiveState = 'text-[var(--ao-error)] focus:bg-[var(--ao-error-bg)] focus:text-[var(--ao-error)]';

export const DropdownMenuItem = React.forwardRef<React.ComponentRef<typeof DropdownMenuPrimitive.Item>, DropdownMenuItemProps>(
  ({ className, inset, variant = 'default', ...props }, ref) => (
    <DropdownMenuPrimitive.Item ref={ref} className={cn(
      'menu-row relative flex cursor-default select-none items-center gap-2 rounded-sm outline-none transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0',
      'max-md:pointer-coarse:min-h-10',
      variant === 'destructive' ? destructiveState : neutralState,
      inset && 'pl-8',
      className,
    )} {...props} />
  ),
);
DropdownMenuItem.displayName = 'DropdownMenuItem';

export const DropdownMenuRadioItem = React.forwardRef<React.ComponentRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>>(
  ({ className, ...props }, ref) => (
    <DropdownMenuPrimitive.RadioItem ref={ref} className={cn(
      'menu-row menu-radio-row relative flex cursor-default select-none items-center rounded-sm outline-none transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
      'max-md:pointer-coarse:min-h-10',
      neutralState,
      className,
    )} {...props} />
  ),
);
DropdownMenuRadioItem.displayName = 'DropdownMenuRadioItem';
