import type { ReactNode } from 'react';
import { Drawer } from './Drawer';
import { Badge, Button, Icon } from '../ui';

export type PreviewDrawerMode = 'image' | 'wallpaper' | 'desktop';

export interface PreviewDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  subtitle?: string;
  mode?: PreviewDrawerMode;
  imageUrl?: string;
  imageAlt?: string;
  deviceName?: string;
  status?: ReactNode;
  children?: ReactNode;
}

/** Shared preview surface for wallpaper images and live desktop adapters. */
export function PreviewDrawer({
  open,
  onOpenChange,
  title,
  subtitle,
  mode = 'image',
  imageUrl,
  imageAlt = '预览',
  deviceName,
  status,
  children,
}: PreviewDrawerProps) {
  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      subtitle={subtitle}
      widthClassName="max-w-[860px]"
      headerExtra={deviceName ? <Badge pill tone="neutral">{deviceName}</Badge> : undefined}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam bg-surface-recessed px-3 py-2 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Icon name={mode === 'desktop' ? 'monitor' : 'eye'} size={14} />
            <span>{mode === 'desktop' ? '远程桌面实时画面' : mode === 'wallpaper' ? '壁纸合成预览' : '图片预览'}</span>
          </div>
          {status}
        </div>
        <div className="overflow-hidden rounded-xl border border-border-seam bg-black shadow-sm">
          {children ?? (imageUrl ? (
            <img src={imageUrl} alt={imageAlt} className="block max-h-[calc(100vh-220px)] w-full object-contain" />
          ) : (
            <div className="flex min-h-72 items-center justify-center text-sm text-muted-foreground">暂无可预览内容</div>
          ))}
        </div>
        {imageUrl && mode !== 'desktop' && (
          <div className="flex justify-end">
            <Button kind="quiet" onClick={() => window.open(imageUrl, '_blank', 'noopener,noreferrer')}>
              <Icon name="eye" size={14} />
              在新标签打开
            </Button>
          </div>
        )}
      </div>
    </Drawer>
  );
}
