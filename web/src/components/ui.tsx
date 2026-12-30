import { createContext, forwardRef, useContext } from 'react';
import type { ButtonHTMLAttributes, ComponentPropsWithoutRef, ReactElement, ReactNode } from 'react';
import * as Tip from '@radix-ui/react-tooltip';
import { HugeiconsIcon } from '@hugeicons/react';
import ArrowExpandIcon from '@hugeicons/core-free-icons/ArrowExpandIcon';
import ArrowMoveDownLeftIcon from '@hugeicons/core-free-icons/ArrowMoveDownLeftIcon';
import ArrowShrinkIcon from '@hugeicons/core-free-icons/ArrowShrinkIcon';
import BarChartIcon from '@hugeicons/core-free-icons/BarChartIcon';
import BubbleChatAddIcon from '@hugeicons/core-free-icons/BubbleChatAddIcon';
import BubbleChatIcon from '@hugeicons/core-free-icons/BubbleChatIcon';
import CancelCircleIcon from '@hugeicons/core-free-icons/CancelCircleIcon';
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon';
import Edit04Icon from '@hugeicons/core-free-icons/Edit04Icon';
import FileEmpty02Icon from '@hugeicons/core-free-icons/FileEmpty02Icon';
import Folder02Icon from '@hugeicons/core-free-icons/Folder02Icon';
import LayoutTwoRowIcon from '@hugeicons/core-free-icons/Layout2RowIcon';
import Layers01Icon from '@hugeicons/core-free-icons/Layers01Icon';
import SidebarLeftIcon from '@hugeicons/core-free-icons/SidebarLeftIcon';
import SidebarRightIcon from '@hugeicons/core-free-icons/SidebarRightIcon';
import SourceCodeIcon from '@hugeicons/core-free-icons/SourceCodeIcon';
import SquareIcon from '@hugeicons/core-free-icons/SquareIcon';
import TextWrapIcon from '@hugeicons/core-free-icons/TextWrapIcon';
import ViewOffIcon from '@hugeicons/core-free-icons/ViewOffIcon';
import Activity01Icon from '@hugeicons/core-free-icons/Activity01Icon';
import Add01Icon from '@hugeicons/core-free-icons/Add01Icon';
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon';
import AppWindowIcon from '@hugeicons/core-free-icons/AppWindowIcon';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import ArrowDown02Icon from '@hugeicons/core-free-icons/ArrowDown02Icon';
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon';
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon';
import AiBrain01Icon from '@hugeicons/core-free-icons/AiBrain01Icon';
import ArrowUp02Icon from '@hugeicons/core-free-icons/ArrowUp02Icon';
import ArrowUpDownIcon from '@hugeicons/core-free-icons/ArrowUpDownIcon';
import AttachmentIcon from '@hugeicons/core-free-icons/AttachmentIcon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import ChevronDownIcon from '@hugeicons/core-free-icons/ChevronDownIcon';
import CdIcon from '@hugeicons/core-free-icons/CdIcon';
import ChartLineData01Icon from '@hugeicons/core-free-icons/ChartLineData01Icon';
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon';
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon';
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon';
import ComputerTerminal01Icon from '@hugeicons/core-free-icons/ComputerTerminal01Icon';
import Copy01Icon from '@hugeicons/core-free-icons/Copy01Icon';
import CpuIcon from '@hugeicons/core-free-icons/CpuIcon';
import DashboardSquare01Icon from '@hugeicons/core-free-icons/DashboardSquare01Icon';
import Database01Icon from '@hugeicons/core-free-icons/Database01Icon';
import Delete02Icon from '@hugeicons/core-free-icons/Delete02Icon';
import Download01Icon from '@hugeicons/core-free-icons/Download01Icon';
import Edit02Icon from '@hugeicons/core-free-icons/Edit02Icon';
import File01Icon from '@hugeicons/core-free-icons/File01Icon';
import FileExportIcon from '@hugeicons/core-free-icons/FileExportIcon';
import FilterHorizontalIcon from '@hugeicons/core-free-icons/FilterHorizontalIcon';
import Folder01Icon from '@hugeicons/core-free-icons/Folder01Icon';
import FolderEditIcon from '@hugeicons/core-free-icons/FolderEditIcon';
import GlobalIcon from '@hugeicons/core-free-icons/GlobalIcon';
import HardDriveIcon from '@hugeicons/core-free-icons/HardDriveIcon';
import HelpCircleIcon from '@hugeicons/core-free-icons/HelpCircleIcon';
import InformationCircleIcon from '@hugeicons/core-free-icons/InformationCircleIcon';
import KeyboardIcon from '@hugeicons/core-free-icons/KeyboardIcon';
import LayoutBottomIcon from '@hugeicons/core-free-icons/LayoutBottomIcon';
import LayoutRightIcon from '@hugeicons/core-free-icons/LayoutRightIcon';
import LayoutTable01Icon from '@hugeicons/core-free-icons/LayoutTable01Icon';
import LinkSquare02Icon from '@hugeicons/core-free-icons/LinkSquare02Icon';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import LockIcon from '@hugeicons/core-free-icons/LockIcon';
import Logout01Icon from '@hugeicons/core-free-icons/Logout01Icon';
import Menu01Icon from '@hugeicons/core-free-icons/Menu01Icon';
import Moon02Icon from '@hugeicons/core-free-icons/Moon02Icon';
import MoreHorizontalIcon from '@hugeicons/core-free-icons/MoreHorizontalIcon';
import Mouse01Icon from '@hugeicons/core-free-icons/Mouse01Icon';
import Notification01Icon from '@hugeicons/core-free-icons/Notification01Icon';
import PinIcon from '@hugeicons/core-free-icons/PinIcon';
import PrinterIcon from '@hugeicons/core-free-icons/PrinterIcon';
import RadioIcon from '@hugeicons/core-free-icons/RadioIcon';
import RefreshIcon from '@hugeicons/core-free-icons/RefreshIcon';
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon';
import SecurityCheckIcon from '@hugeicons/core-free-icons/SecurityCheckIcon';
import ServerStack01Icon from '@hugeicons/core-free-icons/ServerStack01Icon';
import Settings01Icon from '@hugeicons/core-free-icons/Settings01Icon';
import SquareUnlock02Icon from '@hugeicons/core-free-icons/SquareUnlock02Icon';
import StopIcon from '@hugeicons/core-free-icons/StopIcon';
import Shield01Icon from '@hugeicons/core-free-icons/Shield01Icon';
import Sun03Icon from '@hugeicons/core-free-icons/Sun03Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import ToolboxIcon from '@hugeicons/core-free-icons/ToolboxIcon';
import TrashIcon from '@hugeicons/core-free-icons/TrashIcon';
import Tv01Icon from '@hugeicons/core-free-icons/Tv01Icon';
import UsbConnected01Icon from '@hugeicons/core-free-icons/UsbConnected01Icon';
import UserGroupIcon from '@hugeicons/core-free-icons/UserGroupIcon';
import ViewIcon from '@hugeicons/core-free-icons/ViewIcon';
import Wifi01Icon from '@hugeicons/core-free-icons/Wifi01Icon';
import ZapIcon from '@hugeicons/core-free-icons/ZapIcon';
import { cva, type VariantProps } from 'class-variance-authority';
import {
  AlertBanner,
  BBBadge,
  BBButton,
  EmptyState,
  SkeletonTableRows,
  cn,
  type BadgeTone,
} from './bb';
import * as Menu from './bb/dropdown';

export * from './bb';

const icons = {
  out: LinkSquare02Icon,
  folder: Folder01Icon,
  file: File01Icon,
  bell: Notification01Icon,
  globe: GlobalIcon,
  close: Cancel01Icon,
  overview: DashboardSquare01Icon,
  menu: Menu01Icon,
  users: UserGroupIcon,
  device: ComputerIcon,
  terminal: ComputerTerminal01Icon,
  copy: Copy01Icon,
  search: Search01Icon,
  refresh: RefreshIcon,
  left: ArrowLeft01Icon,
  right: ArrowRight01Icon,
  prev: ArrowLeft01Icon,
  next: ArrowRight01Icon,
  down: ArrowDown01Icon,
  rows: CheckListIcon,
  shield: LockIcon,
  shieldCheck: Shield01Icon,
  unlock: SquareUnlock02Icon,
  folderEdit: FolderEditIcon,
  securityCheck: SecurityCheckIcon,
  alert: AlertCircleIcon,
  settings: Settings01Icon,
  filter: FilterHorizontalIcon,
  signal: RadioIcon,
  sun: Sun03Icon,
  moon: Moon02Icon,
  check: Tick02Icon,
  cpu: CpuIcon,
  memory: Database01Icon,
  disk: HardDriveIcon,
  activity: Activity01Icon,
  server: ServerStack01Icon,
  clock: Clock01Icon,
  download: Download01Icon,
  plus: Add01Icon,
  delete: Delete02Icon,
  edit: Edit02Icon,
  info: InformationCircleIcon,
  chart: ChartLineData01Icon,
  logout: Logout01Icon,
  network: Wifi01Icon,
  arrowUp: ArrowUp02Icon,
  arrowDown: ArrowDown02Icon,
  sort: ArrowUpDownIcon,
  columns: LayoutTable01Icon,
  splitRight: LayoutRightIcon,
  splitBottom: LayoutBottomIcon,
  export: FileExportIcon,
  more: MoreHorizontalIcon,
  pin: PinIcon,
  eye: ViewIcon,
  eyeOff: ViewOffIcon,
  keyboard: KeyboardIcon,
  mouse: Mouse01Icon,
  printer: PrinterIcon,
  cd: CdIcon,
  usb: UsbConnected01Icon,
  monitor: Tv01Icon,
  brain: AiBrain01Icon,
  paperclip: AttachmentIcon,
  chevronDown: ChevronDownIcon,
  chevronRight: ArrowRight01Icon,
  cornerDownLeft: ArrowMoveDownLeftIcon,
  messageSquare: BubbleChatIcon,
  messagePlus: BubbleChatAddIcon,
  panelLeft: SidebarLeftIcon,
  panelRight: SidebarRightIcon,
  square: SquareIcon,
  stop: StopIcon,
  trash: TrashIcon,
  zap: ZapIcon,
  circleCheck: CheckmarkCircle02Icon,
  circleX: CancelCircleIcon,
  spinner: Loading03Icon,
  toolbox: ToolboxIcon,
  helpCircle: HelpCircleIcon,
  folderOpen: Folder02Icon,
  appWindow: AppWindowIcon,
  fileEdit: Edit04Icon,
  /* rdev-parity glyphs (match rdev/web/ui/components/agent semantics). */
  textWrap: TextWrapIcon,
  rows2: LayoutTwoRowIcon,
  layers: Layers01Icon,
  fileEmpty: FileEmpty02Icon,
  sourceCode: SourceCodeIcon,
  chartColumn: BarChartIcon,
  maximize: ArrowExpandIcon,
  minimize: ArrowShrinkIcon,
} as const;

export type IconName = keyof typeof icons;

export function Icon({
  name,
  className,
  size = 15,
}: {
  name: IconName;
  className?: string;
  size?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      size={size}
      strokeWidth={1.7}
      className={cn('shrink-0', className)}
      aria-hidden="true"
      focusable="false"
    />
  );
}

export function BrandMark({
  size = 24,
  src = '/assets/auroraops-mark.svg',
}: {
  size?: number;
  src?: string;
}) {
  return (
    <img
      className="brand-mark"
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}

const buttonVariants = cva(
  'button inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium leading-none',
  {
    variants: {
      kind: {
        primary: 'button--primary',
        secondary: 'button--secondary',
        quiet: 'button--quiet',
        destructive: 'button--destructive',
      },
      size: {
        standard: 'button--standard',
        icon: 'button--icon',
      },
    },
    defaultVariants: { kind: 'secondary', size: 'standard' },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind, size, className, type = 'button', ...props },
  ref,
) {
  const variant =
    kind === 'primary'
      ? 'default'
      : kind === 'quiet'
        ? 'ghost'
        : kind === 'destructive'
          ? 'destructive'
          : 'outline';
  return (
    <BBButton
      ref={ref}
      type={type}
      variant={variant}
      size={null}
      className={cn(buttonVariants({ kind, size }), className)}
      {...props}
    />
  );
});

const TooltipProviderActiveContext = createContext(false);

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipProviderActiveContext.Provider value={true}>
      <Tip.Provider delayDuration={300} skipDelayDuration={120}>
        {children}
      </Tip.Provider>
    </TooltipProviderActiveContext.Provider>
  );
}

export function Tooltip({
  children,
  label,
  side = 'bottom',
}: {
  children: ReactElement;
  label: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
}) {
  const hasProvider = useContext(TooltipProviderActiveContext);
  const content = (
    <Tip.Root>
      <Tip.Trigger asChild>{children}</Tip.Trigger>
      <Tip.Portal>
        <Tip.Content
          data-slot="tooltip-content"
          className="tooltip"
          side={side}
          sideOffset={6}
          collisionPadding={8}
        >
          {label}
        </Tip.Content>
      </Tip.Portal>
    </Tip.Root>
  );
  return hasProvider ? content : <Tip.Provider delayDuration={300}>{content}</Tip.Provider>;
}

export function IconButton({
  icon,
  label,
  spinning,
  ...props
}: Omit<ButtonProps, 'size' | 'aria-label'> & {
  icon: IconName;
  label: string;
  spinning?: boolean;
}) {
  const button = (
    <Button kind="quiet" size="icon" aria-label={label} {...props}>
      <Icon name={icon} className={spinning ? 'is-spinning' : undefined} />
    </Button>
  );
  return props.disabled ? button : <Tooltip label={label}>{button}</Tooltip>;
}

export const MenuRoot = Menu.DropdownMenu;
export const MenuTrigger = Menu.DropdownMenuTrigger;
export const MenuGroup = Menu.DropdownMenuRadioGroup;
export const MenuLabel = Menu.DropdownMenuLabel;
export const MenuSeparator = Menu.DropdownMenuSeparator;
export const MenuContent = Menu.DropdownMenuContent;
export const MenuItem = Menu.DropdownMenuItem;

export function MenuRadioItem({
  children,
  className,
  ...props
}: ComponentPropsWithoutRef<typeof Menu.DropdownMenuRadioItem>) {
  return (
    <Menu.DropdownMenuRadioItem className={className} {...props}>
      <span className="menu-check">
        <Menu.DropdownMenuIndicator>
          <Icon name="check" size={14} />
        </Menu.DropdownMenuIndicator>
      </span>
      {children}
    </Menu.DropdownMenuRadioItem>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  dot = false,
  pill = false,
  pulse = false,
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  dot?: boolean;
  pill?: boolean;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <BBBadge
      tone={tone}
      variant={pill ? 'pill' : 'plain'}
      dot={dot}
      pulse={pulse}
      className={className}
    >
      {children}
    </BBBadge>
  );
}

export function Feedback({
  title,
  children,
  retry,
  tone = 'destructive',
}: {
  title: string;
  children?: ReactNode;
  retry?: () => void;
  tone?: 'info' | 'success' | 'warning' | 'destructive';
}) {
  return (
    <AlertBanner
      tone={tone}
      title={title}
      icon={<Icon name={tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'alert'} size={16} />}
      action={retry ? <Button onClick={retry}>重试</Button> : undefined}
    >
      {children}
    </AlertBanner>
  );
}

export function Empty({
  title,
  text,
  action,
  filtered = false,
}: {
  title: string;
  text?: string;
  action?: ReactNode;
  filtered?: boolean;
}) {
  return (
    <EmptyState
      icon={<Icon name={filtered ? 'search' : 'signal'} size={18} />}
      title={title}
      description={text}
      action={action}
    />
  );
}

export function PendingRows({ label = '正在加载数据' }: { label?: string }) {
  return <SkeletonTableRows rows={5} label={label} />;
}
