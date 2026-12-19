import type { ReactNode } from 'react';
import {
  Badge,
  BrandMark,
  Button,
  Icon,
  InteractiveDotField,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioItem,
  MenuRoot,
  MenuTrigger,
  Tooltip,
  cn,
} from '../../components/ui';
import { useWorkspace } from '../../state/workspace';
import type { Branding } from '../settings/branding';
import { parseLoginAppearance, type LoginAppearance } from '../settings/login-appearance';
import './login-appearance.css';

function LoginTopControls() {
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  return (
    <div className="flex items-center gap-1.5">
      <a
        href="/"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground no-underline transition-colors hover:bg-state-hover hover:text-foreground"
      >
        <Icon name="download" size={14} />
        <span>客户端下载</span>
      </a>
      <MenuRoot>
        <Tooltip label="切换外观">
          <MenuTrigger asChild>
            <Button aria-label="切换外观" kind="quiet" size="icon">
              <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'} size={15} />
            </Button>
          </MenuTrigger>
        </Tooltip>
        <MenuContent align="end">
          <MenuLabel className="menu-label">外观主题</MenuLabel>
          <MenuGroup
            value={theme}
            onValueChange={(value) => {
              if (value === 'system' || value === 'light' || value === 'dark') setTheme(value);
            }}
          >
            <MenuRadioItem value="system">跟随系统</MenuRadioItem>
            <MenuRadioItem value="light">浅色</MenuRadioItem>
            <MenuRadioItem value="dark">深色</MenuRadioItem>
          </MenuGroup>
        </MenuContent>
      </MenuRoot>
    </div>
  );
}

function OpsVignette({ compact = false }: { compact?: boolean }) {
  const items = [
    { icon: 'device' as const, name: '终端资产纳管', meta: '在线状态 · 硬件清单 · 远程唤醒', status: '就绪', tone: 'positive' as const },
    { icon: 'activity' as const, name: '实时服务监控', meta: 'CPU · 内存 · 磁盘 · 网卡实时流', status: '5s 推送', tone: 'info' as const },
    { icon: 'shieldCheck' as const, name: '细粒度权限控制', meta: '角色菜单授权 · 会话审计与吊销', status: 'RBAC', tone: 'neutral' as const },
  ];

  return (
    <div
      className={cn(
        'w-full overflow-hidden rounded-xl border border-border bg-card',
        compact ? 'text-[10px]' : 'max-w-[420px]',
      )}
      aria-hidden="true"
    >
      <div className={cn('flex items-center justify-between border-b border-border-seam bg-surface-raised-solid', compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5')}>
        <div className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-border" />
          <span className="size-2 rounded-full bg-border" />
          <span className="size-2 rounded-full bg-border" />
        </div>
        <span className={cn('font-mono text-subtle-foreground', compact ? 'text-[9px]' : 'text-[11px]')}>
          ops.console / workspace
        </span>
      </div>
      <div className="divide-y divide-border-seam">
        {items.map((item) => (
          <div
            key={item.name}
            className={cn('flex items-center justify-between gap-3', compact ? 'px-2.5 py-2' : 'px-3.5 py-3')}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className={cn('flex shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground', compact ? 'size-5' : 'size-7')}>
                <Icon name={item.icon} size={compact ? 11 : 14} />
              </span>
              <div className="min-w-0">
                <div className={cn('truncate font-medium text-foreground', compact ? 'text-[10px]' : 'text-xs')}>
                  {item.name}
                </div>
                {!compact && (
                  <div className="truncate text-[11px] text-subtle-foreground">{item.meta}</div>
                )}
              </div>
            </div>
            <Badge dot pill tone={item.tone} className={compact ? 'px-1.5 py-0 text-[9px]' : undefined}>
              {item.status}
            </Badge>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LoginFrame({
  appearance,
  brand,
  children,
  preview = false,
}: {
  appearance: LoginAppearance;
  brand: Pick<Branding, 'name' | 'logoUrl'>;
  children: ReactNode;
  preview?: boolean;
}) {
  const safe = parseLoginAppearance(appearance);
  const Frame = preview ? 'div' : 'main';
  const copyright = safe.copyright.trim();

  if (safe.layout === 'single') {
    return (
      <Frame
        className={cn(
          'ao-login-root overflow-hidden',
          preview && 'ao-login-grid-bg ao-login-preview',
        )}
        data-login-layout="single"
      >
        {!preview && <InteractiveDotField gap={24} baseRadius={1.2} influenceRadius={165} />}
        {!preview && (
          <header className="relative z-10 flex h-12 items-center justify-between px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <BrandMark size={22} src={brand.logoUrl} />
              <span className="truncate text-sm font-semibold tracking-tight text-foreground">
                {brand.name}
              </span>
            </div>
            <LoginTopControls />
          </header>
        )}

        <div className={cn('relative z-10 flex flex-1 flex-col items-center justify-center', preview ? 'p-4' : 'px-4 py-10')}>
          <section
            aria-labelledby={preview ? undefined : 'login-heading'}
            className={cn(
              'w-full rounded-xl border border-border bg-card/95 backdrop-blur-[2px]',
              preview ? 'max-w-[260px] p-4' : 'max-w-[380px] p-7 sm:p-8',
            )}
          >
            <div className={cn('flex items-center gap-2.5', preview ? 'mb-3' : 'mb-6')}>
              <span className={cn('flex shrink-0 items-center justify-center rounded-lg border border-border-seam bg-surface-raised-solid', preview ? 'size-7' : 'size-9')}>
                <BrandMark size={preview ? 18 : 22} src={brand.logoUrl} />
              </span>
              <div className="min-w-0">
                <div className={cn('truncate font-semibold tracking-tight text-foreground', preview ? 'text-xs' : 'text-sm')}>
                  {brand.name}
                </div>
                <div className={cn('truncate text-subtle-foreground', preview ? 'text-[10px]' : 'text-[11px]')}>
                  运维管理控制台
                </div>
              </div>
            </div>
            {children}
          </section>
        </div>

        {copyright && (
          <footer className={cn('ao-login-copyright relative z-10 text-center text-subtle-foreground', preview ? 'px-3 pb-2.5 text-[10px]' : 'px-4 pb-6 text-xs')}>
            <small>{copyright}</small>
          </footer>
        )}
      </Frame>
    );
  }

  return (
    <Frame
      className={cn(
        'ao-login-root overflow-hidden',
        preview && 'ao-login-preview',
      )}
      data-login-layout="dual"
    >
      <div className={cn('grid flex-1', preview ? 'grid-cols-2' : 'grid-cols-1 lg:grid-cols-2')}>
        {/* Left editorial showcase panel */}
        <aside
          aria-label="系统品牌"
          className={cn(
            'ao-login-brand-panel relative flex-col justify-between overflow-hidden border-r border-border-seam bg-sidebar',
            preview ? 'ao-login-grid-bg flex p-4' : 'hidden p-8 lg:flex xl:p-12',
          )}
        >
          {!preview && <InteractiveDotField gap={22} baseRadius={1.2} influenceRadius={170} />}
          <div className="relative z-10 flex items-center gap-2.5">
            <span className={cn('flex shrink-0 items-center justify-center rounded-lg border border-border bg-card', preview ? 'size-7' : 'size-9')}>
              <BrandMark size={preview ? 18 : 22} src={brand.logoUrl} />
            </span>
            <span className={cn('truncate font-semibold tracking-tight text-foreground', preview ? 'text-xs' : 'text-sm')}>
              {brand.name}
            </span>
          </div>

          <div className={cn('relative z-10 my-auto flex flex-col items-start', preview ? 'gap-2.5 py-3' : 'gap-6 py-8')}>
            <div className={cn('space-y-1.5', !preview && 'max-w-md')}>
              <h2 className={cn('font-semibold tracking-tight text-foreground', preview ? 'text-sm leading-tight' : 'text-2xl leading-tight xl:text-[28px]')}>
                统一设备运维与实时观测工作台
              </h2>
              {!preview && (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  面向自托管与内网交付的轻量级运维控制台，提供终端资产纳管、跨平台服务监控与细粒度 RBAC 权限管理。
                </p>
              )}
            </div>
            <OpsVignette compact={preview} />
          </div>

          <div className={cn('relative z-10 flex items-center justify-between gap-3 text-subtle-foreground', preview ? 'text-[9px]' : 'text-xs')}>
            <span>独立部署 · 同源鉴权 · 实时推送</span>
            {copyright && !preview && (
              <span className="ao-login-copyright truncate">
                <small>{copyright}</small>
              </span>
            )}
          </div>
        </aside>

        {/* Right authentication form column */}
        <div className="relative flex min-w-0 flex-col overflow-hidden bg-background">
          {!preview && <InteractiveDotField gap={26} baseRadius={1.0} influenceRadius={140} className="opacity-55" />}
          {!preview && (
            <header className="relative z-10 flex h-12 items-center justify-between px-4 sm:px-6">
              <div className="flex min-w-0 items-center gap-2 lg:invisible">
                <BrandMark size={22} src={brand.logoUrl} />
                <span className="truncate text-sm font-semibold tracking-tight text-foreground">
                  {brand.name}
                </span>
              </div>
              <LoginTopControls />
            </header>
          )}

          <div className={cn('relative z-10 flex flex-1 flex-col items-center justify-center', preview ? 'p-4' : 'px-5 py-10 sm:px-8')}>
            <section
              aria-labelledby={preview ? undefined : 'login-heading'}
              className={cn('w-full', preview ? 'max-w-[190px]' : 'max-w-[360px]')}
            >
              {children}
            </section>
          </div>

          {copyright && (
            <footer
              className={cn(
                'ao-login-copyright relative z-10 text-center text-subtle-foreground',
                preview ? 'px-3 pb-2.5 text-[10px]' : 'px-4 pb-6 text-xs lg:hidden',
              )}
            >
              <small>{copyright}</small>
            </footer>
          )}
        </div>
      </div>
    </Frame>
  );
}
