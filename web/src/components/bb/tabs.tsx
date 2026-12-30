/* Lightweight accessible segmented & underline tabs matching getbb aesthetics. */
import * as React from 'react';
import { cn } from './utils';

interface TabsContextValue {
  value: string;
  onValueChange: (next: string) => void;
  variant: 'segmented' | 'underline';
}

const TabsContext = React.createContext<TabsContextValue | null>(null);

export interface TabsProps extends React.HTMLAttributes<HTMLDivElement> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  variant?: 'segmented' | 'underline';
}

export function Tabs({
  value: controlledValue,
  defaultValue = '',
  onValueChange,
  variant = 'segmented',
  className,
  children,
  ...props
}: TabsProps) {
  const [internal, setInternal] = React.useState(defaultValue);
  const value = controlledValue ?? internal;
  const handleChange = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setInternal(next);
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );
  return (
    <TabsContext.Provider value={{ value, onValueChange: handleChange, variant }}>
      <div className={cn('min-w-0', className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const ctx = React.useContext(TabsContext);
  const variant = ctx?.variant ?? 'segmented';
  return (
    <div
      role="tablist"
      className={cn(
        variant === 'segmented'
          ? 'inline-flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed p-0.5'
          : 'flex items-center gap-4 border-b border-border-seam',
        className,
      )}
      {...props}
    />
  );
}

export interface TabsTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
}

export function TabsTrigger({ value, className, onClick, ...props }: TabsTriggerProps) {
  const ctx = React.useContext(TabsContext);
  const active = ctx?.value === value;
  const variant = ctx?.variant ?? 'segmented';
  return (
    <button
      type="button"
      role="tab"
      data-slot="tabs-trigger"
      aria-selected={active}
      data-state={active ? 'active' : 'inactive'}
      onClick={(event) => {
        ctx?.onValueChange(value);
        onClick?.(event);
      }}
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap text-xs font-medium transition-colors duration-150 hover:duration-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
        variant === 'segmented'
          ? cn(
              'h-7 rounded-md px-2.5',
              active
                ? 'bg-card text-foreground shadow-[var(--a-shadow-btn)]'
                : 'text-muted-foreground hover:text-foreground',
            )
          : cn(
              '-mb-px border-b-2 px-1 py-2',
              active
                ? 'border-primary text-[var(--a-primary-text,var(--foreground))]'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            ),
        className,
      )}
      {...props}
    />
  );
}

export interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
  value: string;
}

export function TabsContent({ value, className, ...props }: TabsContentProps) {
  const ctx = React.useContext(TabsContext);
  if (ctx?.value !== value) return null;
  return <div role="tabpanel" data-slot="tabs-content" data-state="active" className={cn('min-w-0', className)} {...props} />;
}
