import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Icon,
  Tooltip,
} from '../../../components/ui';
import { cn } from './compat';
import type { Translator } from './types';

const ACTION_BUTTON_CLASS =
  'inline-flex size-5 max-md:pointer-coarse:size-9 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

export function MessageActionBar({
  align,
  text,
  timestamp,
  copied,
  onCopy,
  onAddToChat,
  onCopyLink,
  onFork,
  onEditFork,
  t,
}: {
  align: 'start' | 'end';
  text: string;
  timestamp?: number;
  copied: boolean;
  onCopy: (text: string) => void;
  onAddToChat?: (text: string) => void;
  onCopyLink?: () => void;
  onFork?: () => void;
  onEditFork?: () => void;
  t: Translator;
}) {
  return (
    /* 20px slot (36px on touch): the bar appears on hover without shifting layout. */
    <div className="relative h-5 w-full max-md:pointer-coarse:h-9">
      <div
        className={cn(
          'absolute top-0 flex max-w-full items-center gap-2 overflow-hidden opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100',
          align === 'start' ? 'left-0 -ml-1' : 'right-[13px]',
        )}
      >
        <Tooltip label={t('agent.copyMessage')}>
          <button
            type="button"
            aria-label={t('agent.copyMessage')}
            className={cn(ACTION_BUTTON_CLASS, 'focus-visible:opacity-100')}
            onClick={() => onCopy(text)}
          >
            <Icon name={copied ? 'check' : 'copy'} className="size-3" />
          </button>
        </Tooltip>
        <DropdownMenu>
          <Tooltip label={t('agent.messageActions')}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('agent.messageActions')}
                className={cn(
                  ACTION_BUTTON_CLASS,
                  'data-[state=open]:text-foreground data-[state=open]:opacity-100',
                )}
              >
                <Icon name="more" className="size-3" />
              </button>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent
            align={align === 'start' ? 'start' : 'end'}
            className="max-w-[min(16rem,calc(100vw-1rem))]"
          >
            {onAddToChat && (
              <DropdownMenuItem onSelect={() => onAddToChat(text)}>
                <Icon name="messagePlus" className="size-4 shrink-0" />
                {t('agent.addToChat')}
              </DropdownMenuItem>
            )}
            {onCopyLink && (
              <DropdownMenuItem onSelect={onCopyLink}>{t('agent.copyMessageLink')}</DropdownMenuItem>
            )}
            {onFork && <DropdownMenuItem onSelect={onFork}>{t('agent.forkMessage')}</DropdownMenuItem>}
            {onEditFork && (
              <DropdownMenuItem onSelect={onEditFork}>{t('agent.editForkMessage')}</DropdownMenuItem>
            )}
            {timestamp !== undefined && (
              <div className="mt-1 border-t border-border px-2 pt-2 pb-1 text-xs text-subtle-foreground">
                <time
                  dateTime={new Date(timestamp).toISOString()}
                  title={new Date(timestamp).toLocaleString('zh-CN', { hour12: false })}
                >
                  {new Date(timestamp).toLocaleString('zh-CN', { hour12: false })}
                </time>
              </div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
