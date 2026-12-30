/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/button.tsx (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const CONTROL_HOVER_TRANSITION = 'transition-colors duration-150 hover:duration-0';

const buttonVariants = cva(
  `inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium leading-none ${CONTROL_HOVER_TRANSITION} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-55 [&_svg]:block [&_svg]:shrink-0 [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-3.5 [&_[data-icon-root]]:shrink-0`,
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:opacity-90',
        destructive: 'border border-surface-destructive-border bg-surface-destructive text-destructive-text hover:bg-destructive hover:text-destructive-foreground',
        outline: 'border border-border bg-card text-foreground hover:bg-state-hover',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-state-active',
        ghost: 'text-muted-foreground hover:bg-state-hover hover:text-foreground aria-pressed:bg-state-active aria-pressed:text-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground',
        link: 'text-foreground underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 rounded-md px-2.5 text-xs',
        lg: 'h-9 rounded-md px-4 text-sm',
        icon: 'size-8',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface BBButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const BBButton = React.forwardRef<HTMLButtonElement, BBButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button
      type={type}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      ref={ref}
      {...props}
    />
  ),
);
BBButton.displayName = 'BBButton';
