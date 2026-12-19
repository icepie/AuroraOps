/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/button.tsx (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils';

const CONTROL_HOVER_TRANSITION = 'transition-colors duration-150 hover:duration-0';

const buttonVariants = cva(
  `inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ${CONTROL_HOVER_TRANSITION} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ao-ring)] disabled:cursor-not-allowed [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 [&_[data-icon-root]]:shrink-0`,
  {
    variants: {
      variant: {
        default: 'bg-[var(--ao-primary)] text-[var(--ao-inverse)] hover:bg-[var(--ao-primary-hover)]',
        destructive: 'text-[var(--ao-error)] hover:bg-[var(--ao-error-bg)]',
        outline: 'border border-[var(--ao-border)] bg-transparent hover:bg-[var(--ao-hover)]',
        secondary: 'bg-[var(--ao-control)] text-[var(--ao-ink)] hover:bg-[var(--ao-hover)]',
        ghost: 'hover:bg-[var(--ao-hover)] aria-pressed:bg-[var(--ao-active)] data-[state=open]:bg-[var(--ao-active)]',
        link: 'text-[var(--ao-ink)] underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-10 rounded-md px-8',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface BBButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const BBButton = React.forwardRef<HTMLButtonElement, BBButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => <button
    type={type} className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props}
  />,
);
BBButton.displayName = 'BBButton';
