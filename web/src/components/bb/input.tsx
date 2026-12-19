/* Adapted from get-bb/bb@7e6d2810497560de3be42e16e19466455f5bd846
 * packages/shared-ui/src/components/ui/input.tsx (MIT, Michael Yong); see LICENSE.MIT. */
import * as React from 'react';
import { cn } from './utils';

const COARSE_POINTER_INPUT_HEIGHT_CLASS = 'h-9 max-md:pointer-coarse:h-10';
const COARSE_POINTER_TEXT_BASE_CLASS = 'text-sm max-md:pointer-coarse:text-base';
const CONTROL_HOVER_TRANSITION = 'transition-colors duration-150 hover:duration-0';

export const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<'input'>>(
  ({ className, type, ...props }, ref) => <input
    type={type}
    autoComplete="off"
    className={cn(
      `flex w-full rounded-md border border-[var(--ao-border)] bg-transparent px-3 py-1 ${CONTROL_HOVER_TRANSITION} file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-[var(--ao-ink)] placeholder:text-[var(--ao-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ao-ring)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--ao-error)]`,
      COARSE_POINTER_INPUT_HEIGHT_CLASS,
      COARSE_POINTER_TEXT_BASE_CLASS,
      className,
    )}
    ref={ref}
    {...props}
  />,
);
Input.displayName = 'Input';
