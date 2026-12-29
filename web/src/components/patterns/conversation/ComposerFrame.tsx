import {
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Textarea, cn } from '../../ui';
import { useComposerAutosize } from './use-composer-autosize';

export interface ComposerFrameProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  disabled?: boolean;
  rows?: number;
  autosize?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  attachments?: ReactNode;
  topSlot?: ReactNode;
  leftControls?: ReactNode;
  rightControls?: ReactNode;
  footerStrip?: ReactNode;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  className?: string;
  textareaClassName?: string;
}

/**
 * Shared conversation composer card used by Chat and Agent workspaces:
 * optional top slot + attachment preview strip + textarea + left/right control bar + footer strip.
 */
export function ComposerFrame({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled = false,
  rows = 2,
  autosize = false,
  textareaRef,
  attachments,
  topSlot,
  leftControls,
  rightControls,
  footerStrip,
  onPaste,
  onKeyDown,
  className,
  textareaClassName,
}: ComposerFrameProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const editorRef = textareaRef ?? internalRef;
  useComposerAutosize(autosize ? editorRef : { current: null }, value);

  return (
    <div className={cn('shrink-0 border-t border-border-seam bg-card px-4 py-3', className)}>
      {topSlot}
      <div className="rounded-xl border border-border bg-surface-raised-solid/60 p-2.5 focus-within:border-foreground/30">
        {attachments}
        <Textarea
          ref={editorRef}
          rows={rows}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            onKeyDown?.(e);
            if (e.defaultPrevented) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder={placeholder}
          className={cn(
            'min-h-[48px] w-full resize-none border-0 bg-transparent px-1 py-0.5 text-xs shadow-none focus-visible:ring-0',
            textareaClassName,
          )}
        />
        {(leftControls || rightControls) && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border-seam/60 pt-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">{leftControls}</div>
            <div className="flex items-center gap-1.5">{rightControls}</div>
          </div>
        )}
      </div>
      {footerStrip}
    </div>
  );
}
