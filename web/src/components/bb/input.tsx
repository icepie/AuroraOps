/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/input.tsx (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { cn } from './utils';

const COARSE_POINTER_INPUT_HEIGHT_CLASS = 'h-8 max-md:pointer-coarse:h-10';
const COARSE_POINTER_TEXT_BASE_CLASS = 'text-sm max-md:pointer-coarse:text-base';
const CONTROL_HOVER_TRANSITION = 'transition-colors duration-150 hover:duration-0';

export const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      autoComplete="off"
      className={cn(
        `flex w-full rounded-lg border border-[var(--a-input-border,var(--border))] bg-[var(--a-input-bg,var(--card))] px-2.5 py-1 text-foreground ${CONTROL_HOVER_TRANSITION} hover:border-[var(--a-input-border-hover,var(--input))] file:border-0 file:bg-transparent file:text-xs file:font-medium file:text-foreground placeholder:text-subtle-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-surface-recessed disabled:opacity-60 aria-invalid:border-destructive`,
        COARSE_POINTER_INPUT_HEIGHT_CLASS,
        COARSE_POINTER_TEXT_BASE_CLASS,
        className,
      )}
      ref={ref}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
