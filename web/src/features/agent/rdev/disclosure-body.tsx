import { useEffect, useState, type ReactNode } from 'react';
import { cn } from './compat';

export function DisclosureBody({
  open,
  children,
  forceMount = false,
  className,
}: {
  open: boolean;
  children: ReactNode;
  forceMount?: boolean;
  className?: string;
}) {
  const [visited, setVisited] = useState(open);
  useEffect(() => {
    if (open) setVisited(true);
  }, [open]);

  return (
    <div
      className={cn('disclosure-body', className)}
      data-open={open}
      aria-hidden={!open}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">
        {forceMount || open || visited ? children : null}
      </div>
    </div>
  );
}
