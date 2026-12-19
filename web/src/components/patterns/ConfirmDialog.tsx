/* Reusable confirmation dialog built on BB Dialog for destructive or sensitive actions. */
import * as React from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui';

export interface ConfirmDialogProps {
  open?: boolean;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  pending?: boolean;
  error?: React.ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open = true,
  title,
  description,
  children,
  confirmText = '确认',
  cancelText = '取消',
  destructive = false,
  pending = false,
  error,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children && <div className="text-xs leading-5 text-muted-foreground">{children}</div>}
        {error}
        <DialogFooter>
          <Button onClick={onCancel} disabled={pending} data-dialog-focus>
            {cancelText}
          </Button>
          <Button
            kind={destructive ? 'destructive' : 'primary'}
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? '处理中…' : confirmText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
