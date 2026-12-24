/* Adapted from rdev/web/ui/components/agent/thread-rename-dialog.tsx (get-bb/bb). */
import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '../../../components/ui';

export interface RenameTarget {
  id: number;
  title: string;
}

export function ThreadRenameDialog({
  target,
  open,
  disabled,
  onCommit,
  onClose,
}: {
  target: RenameTarget | null;
  open: boolean;
  disabled?: boolean;
  onCommit: (id: number, title: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(target?.title ?? '');

  useEffect(() => {
    if (open && target) {
      setValue(target.title);
    }
  }, [open, target]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重命名会话</DialogTitle>
          <DialogDescription>修改当前会话在侧栏和标题栏显示的名称。</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!open || !target || disabled || !value.trim()) return;
            onCommit(target.id, value.trim());
            onClose();
          }}
        >
          <Input
            autoFocus
            aria-label="会话名称"
            value={value}
            maxLength={80}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
              ) {
                event.preventDefault();
              }
            }}
            placeholder="会话名称"
          />
          <DialogFooter>
            <Button type="button" kind="secondary" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" kind="primary" disabled={disabled || !value.trim()}>
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
