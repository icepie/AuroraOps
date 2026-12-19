// Adapted from get-bb/bb packages/shared-ui/src/components/ui/dialog.tsx
// upstream commit 7e6d281049; licensed under MIT (see ./LICENSE.MIT and public/third-party notices).
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cn, Icon } from '../ui';
import './dialog.css';

// AuroraOps uses the original BB Radix branch at every viewport; CSS makes it
// full-screen on narrow displays without remounting the form on resize.
const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay ref={ref} className={cn('ao-bb-dialog-overlay', className)} {...props} />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

type DialogContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  onAfterCloseAutoFocus?: () => void;
  hideCloseButton?: boolean;
  closeLabel?: string;
  wide?: boolean;
};

const DialogContent = React.forwardRef<HTMLDivElement, DialogContentProps>(
  ({
    className, children, hideCloseButton = false, closeLabel = '关闭窗口', wide = false,
    onAfterCloseAutoFocus, onCloseAutoFocus, ...props
  }, ref) => (
    <DialogPrimitive.Portal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          queueMicrotask(() => onAfterCloseAutoFocus?.());
        }}
        className={cn('ao-bb-dialog-content', wide && 'ao-bb-dialog-wide', className)}
        {...props}
      >
        {children}
        {hideCloseButton ? null : (
          <DialogPrimitive.Close className="ao-bb-dialog-close" aria-label={closeLabel}>
            <Icon name="close" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  ),
);
DialogContent.displayName = 'DialogContent';

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('ao-bb-dialog-header', className)} {...props} />
);
DialogHeader.displayName = 'DialogHeader';

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('ao-bb-dialog-footer', className)} {...props} />
);
DialogFooter.displayName = 'DialogFooter';

const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title ref={ref} className={cn('ao-bb-dialog-title', className)} {...props} />
));
DialogTitle.displayName = 'DialogTitle';

const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description ref={ref} className={cn('ao-bb-dialog-description', className)} {...props} />
));
DialogDescription.displayName = 'DialogDescription';

export { Dialog, DialogOverlay, DialogTrigger, DialogClose, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription };
