/* Unified table & list pagination bar with BB Select page-size control and tabular counters. */
import { Button, Icon, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, cn } from '../ui';

export interface PaginationBarProps {
  page: number;
  pageCount: number;
  totalCount?: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  onPageChange: (next: number) => void;
  onPageSizeChange?: (size: number) => void;
  disabled?: boolean;
  className?: string;
}

export function PaginationBar({
  page,
  pageCount,
  totalCount,
  pageSize,
  pageSizeOptions = [10, 20, 50],
  onPageChange,
  onPageSizeChange,
  disabled = false,
  className,
}: PaginationBarProps) {
  const safeCount = Math.max(pageCount, 1);
  return (
    <nav
      aria-label="分页"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-t border-border-seam px-4 py-2.5 text-xs text-muted-foreground tabular-nums sm:px-6',
        className,
      )}
    >
      <span aria-live="polite">
        {totalCount !== undefined ? `共 ${totalCount.toLocaleString('zh-CN')} 条 · ` : ''}
        第 {page} / {safeCount} 页
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {pageSize !== undefined && onPageSizeChange && (
          <Select
            value={String(pageSize)}
            onValueChange={(value) => onPageSizeChange(Number(value))}
            disabled={disabled}
          >
            <SelectTrigger aria-label="每页显示条数" className="h-7 w-auto gap-1.5 px-2 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {pageSizeOptions.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {option} 条 / 页
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="flex items-center gap-1">
          <Button
            onClick={() => onPageChange(page - 1)}
            disabled={disabled || page <= 1}
          >
            <Icon name="prev" size={13} />
            上一页
          </Button>
          <Button
            onClick={() => onPageChange(page + 1)}
            disabled={disabled || page >= pageCount}
          >
            下一页
            <Icon name="next" size={13} />
          </Button>
        </div>
      </div>
    </nav>
  );
}
