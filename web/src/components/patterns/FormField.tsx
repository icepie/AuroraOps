/* Reusable accessible form field wrapper: label, required indicator, help text, and validation error. */
import * as React from 'react';
import { cn } from '../bb/utils';

export interface FormFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  children: React.ReactNode;
}

export function FormField({
  label,
  htmlFor,
  required = false,
  hint,
  error,
  children,
  className,
  ...props
}: FormFieldProps) {
  return (
    <div className={cn('grid min-w-0 content-start gap-1.5', className)} {...props}>
      <label
        htmlFor={htmlFor}
        className="flex items-center gap-1 text-xs font-medium text-foreground"
      >
        <span>{label}</span>
        {required && (
          <span className="text-destructive-text" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      {error ? (
        <p className="text-xs leading-4 text-destructive-text" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs leading-4 text-subtle-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
