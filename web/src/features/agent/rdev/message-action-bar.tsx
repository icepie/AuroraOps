import { cn } from './compat';
import type { Translator } from './types';

export function MessageActionBar({
  align,
  text,
  timestamp,
  copied,
  onCopy,
  onAddToChat,
  t,
}: {
  align: 'start' | 'end';
  text: string;
  timestamp?: number;
  copied: boolean;
  onCopy: (text: string) => void;
  onAddToChat?: (text: string) => void;
  t: Translator;
}) {
  return (
    <div className="relative mt-1 h-5 w-full">
      <div
        className={cn(
          'absolute top-0 flex items-center gap-2 text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100',
          align === 'start' ? 'left-0' : 'right-0',
        )}
      >
        <button
          type="button"
          onClick={() => onCopy(text)}
          className="cursor-pointer rounded px-1.5 py-0.5 transition-colors hover:bg-surface-recessed hover:text-foreground"
        >
          {copied ? '已复制' : t('agent.copyMessage')}
        </button>
        {onAddToChat && (
          <button
            type="button"
            onClick={() => onAddToChat(text)}
            className="cursor-pointer rounded px-1.5 py-0.5 transition-colors hover:bg-surface-recessed hover:text-foreground"
          >
            {t('agent.addToChat')}
          </button>
        )}
        {timestamp !== undefined && (
          <time
            dateTime={new Date(timestamp).toISOString()}
            className="tabular-nums text-muted-foreground/80"
          >
            {new Date(timestamp).toLocaleTimeString()}
          </time>
        )}
      </div>
    </div>
  );
}
