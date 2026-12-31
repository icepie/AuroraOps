import { Icon, cn } from '../../ui';

export interface DropZoneOverlayProps {
  visible: boolean;
  label?: string;
  className?: string;
}

/** Shared full-pane drag-and-drop overlay for chat, agent, files, and wallpaper workspaces. */
export function DropZoneOverlay({
  visible,
  label = '松开即可添加图片或文件',
  className,
}: DropZoneOverlayProps) {
  if (!visible) return null;
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-primary bg-background/90',
        className,
      )}
    >
      <Icon name="plus" size={28} className="text-primary" />
      <div className="text-sm font-medium text-foreground">{label}</div>
    </div>
  );
}
