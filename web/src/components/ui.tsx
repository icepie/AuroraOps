import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ComponentPropsWithoutRef, ReactElement, ReactNode } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Tip from '@radix-ui/react-tooltip';
import { HugeiconsIcon } from '@hugeicons/react';
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon';
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon';
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon';
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon';
import FilterHorizontalIcon from '@hugeicons/core-free-icons/FilterHorizontalIcon';
import LockIcon from '@hugeicons/core-free-icons/LockIcon';
import Moon02Icon from '@hugeicons/core-free-icons/Moon02Icon';
import RadioIcon from '@hugeicons/core-free-icons/RadioIcon';
import RefreshIcon from '@hugeicons/core-free-icons/RefreshIcon';
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon';
import Settings01Icon from '@hugeicons/core-free-icons/Settings01Icon';
import Sun03Icon from '@hugeicons/core-free-icons/Sun03Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import DashboardSquare01Icon from '@hugeicons/core-free-icons/DashboardSquare01Icon';
import Menu01Icon from '@hugeicons/core-free-icons/Menu01Icon';
import UserGroupIcon from '@hugeicons/core-free-icons/UserGroupIcon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import LinkSquare02Icon from '@hugeicons/core-free-icons/LinkSquare02Icon';
import Folder01Icon from '@hugeicons/core-free-icons/Folder01Icon';
import File01Icon from '@hugeicons/core-free-icons/File01Icon';
import Notification01Icon from '@hugeicons/core-free-icons/Notification01Icon';
import GlobalIcon from '@hugeicons/core-free-icons/GlobalIcon';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...input: ClassValue[]) {
  return twMerge(clsx(input));
}

const icons = {
  out: LinkSquare02Icon, folder: Folder01Icon, file: File01Icon, bell: Notification01Icon, globe: GlobalIcon,
  close: Cancel01Icon, overview: DashboardSquare01Icon, menu: Menu01Icon, users: UserGroupIcon,
  device: ComputerIcon, search: Search01Icon, refresh: RefreshIcon, left: ArrowLeft01Icon,
  right: ArrowRight01Icon, prev: ArrowLeft01Icon, next: ArrowRight01Icon, down: ArrowDown01Icon,
  rows: CheckListIcon, shield: LockIcon, alert: AlertCircleIcon, settings: Settings01Icon,
  filter: FilterHorizontalIcon, signal: RadioIcon, sun: Sun03Icon, moon: Moon02Icon, check: Tick02Icon,
} as const;

type IconName = keyof typeof icons;

export function Icon({ name, className, size = 16 }: { name: IconName; className?: string; size?: number }) {
  return <HugeiconsIcon icon={icons[name]} size={size} strokeWidth={1.65} className={className} aria-hidden="true" focusable="false" />;
}

export function BrandMark({ size = 26, src = '/assets/auroraops-mark.svg' }: { size?: number; src?: string }) {
  return <img className="brand-mark" src={src} width={size} height={size} alt="" aria-hidden="true" />;
}

const buttonVariants = cva('button inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium', {
  variants: {
    kind: { primary: 'button--primary', secondary: 'button--secondary', quiet: 'button--quiet' },
    size: { standard: 'button--standard', icon: 'button--icon' },
  },
  defaultVariants: { kind: 'secondary', size: 'standard' },
});

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind, size, className, type = 'button', ...props }, ref,
) {
  return <button ref={ref} type={type} className={cn(buttonVariants({ kind, size }), className)} {...props} />;
});

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <Tip.Provider delayDuration={300} skipDelayDuration={120}>{children}</Tip.Provider>;
}

export function Tooltip({ children, label, side = 'bottom' }: {
  children: ReactElement; label: string; side?: 'top' | 'right' | 'bottom' | 'left';
}) {
  return <Tip.Root>
    <Tip.Trigger asChild>{children}</Tip.Trigger>
    <Tip.Portal><Tip.Content className="tooltip" side={side} sideOffset={6} collisionPadding={8}>{label}</Tip.Content></Tip.Portal>
  </Tip.Root>;
}

export function IconButton({ icon, label, spinning, ...props }: Omit<ButtonProps, 'size' | 'aria-label'> & {
  icon: IconName; label: string; spinning?: boolean;
}) {
  const button = <Button kind="quiet" size="icon" aria-label={label} {...props}>
    <Icon name={icon} className={spinning ? 'is-spinning' : undefined} />
  </Button>;
  return props.disabled ? button : <Tooltip label={label}>{button}</Tooltip>;
}

export const MenuRoot = Menu.Root;
export const MenuTrigger = Menu.Trigger;
export const MenuGroup = Menu.RadioGroup;
export const MenuLabel = Menu.Label;
export const MenuSeparator = Menu.Separator;

export function MenuContent({ className, sideOffset = 5, collisionPadding = 8, ...props }: ComponentPropsWithoutRef<typeof Menu.Content>) {
  return <Menu.Portal><Menu.Content className={cn('menu-popup', className)} sideOffset={sideOffset} collisionPadding={collisionPadding} {...props} /></Menu.Portal>;
}

export function MenuItem({ className, ...props }: ComponentPropsWithoutRef<typeof Menu.Item>) {
  return <Menu.Item className={cn('menu-row', className)} {...props} />;
}

export function MenuRadioItem({ children, className, ...props }: ComponentPropsWithoutRef<typeof Menu.RadioItem>) {
  return <Menu.RadioItem className={cn('menu-row menu-radio-row', className)} {...props}>
    <span className="menu-check"><Menu.ItemIndicator><Icon name="check" size={14} /></Menu.ItemIndicator></span>
    {children}
  </Menu.RadioItem>;
}

export function Badge({ children, tone = 'neutral', dot = false }: {
  children: ReactNode; tone?: 'positive' | 'neutral' | 'warning'; dot?: boolean;
}) {
  return <span className={cn('badge', `badge--${tone}`)}>{dot && <span className="badge-dot" />}{children}</span>;
}

export function Feedback({ title, children, retry }: { title: string; children?: ReactNode; retry?: () => void }) {
  return <div className="feedback" role="alert"><Icon name="alert" size={18} /><div><strong>{title}</strong>{children && <p>{children}</p>}</div>{retry && <Button onClick={retry}>重试</Button>}</div>;
}

export function Empty({ title, text, action, filtered = false }: {
  title: string; text?: string; action?: ReactNode; filtered?: boolean;
}) {
  return <div className="empty" role="status"><Icon name={filtered ? 'search' : 'signal'} size={28} /><h2>{title}</h2>{text && <p>{text}</p>}{action}</div>;
}

export function PendingRows() {
  return <div className="pending-rows" role="status"><span className="sr-only">正在加载设备</span>{[1, 2, 3, 4].map((row) => <div className="pending-row" aria-hidden="true" key={row}><i /><i /><i /></div>)}</div>;
}
