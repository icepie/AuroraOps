import type { ReactNode } from 'react';
import {
  Badge,
  BrandMark,
  Button,
  Icon,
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
              <Icon
                name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'}
                size={15}
              />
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

function LoginBrandRow({
  brand,
  compact = false,
  className,
}: {
  brand: Pick<Branding, 'name' | 'logoUrl'>;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center gap-2.5', compact ? 'mb-3' : 'mb-4', className)}>
      <span
        className={cn(
          'ao-login-logo-tile',
          compact ? 'size-7 rounded-[7px]' : 'size-9 rounded-[9px]',
        )}
      >
        <BrandMark size={compact ? 17 : 21} src={brand.logoUrl} />
      </span>
      <div className="min-w-0 leading-tight">
        <div
          className={cn(
            'truncate font-semibold tracking-tight text-foreground',
            compact ? 'text-xs' : 'text-[14px]',
          )}
        >
          {brand.name}
        </div>
        <div
          className={cn(
            'truncate text-muted-foreground',
            compact ? 'text-[10px]' : 'mt-0.5 text-xs',
          )}
        >
          运维管理控制台
        </div>
      </div>
    </div>
  );
}

const VIGNETTE_ITEMS = [
  {
    icon: 'device' as const,
    name: '设备资产纳管',
    meta: '在线状态追踪 · 硬件规格盘点 · 远程唤醒',
    status: '实时同步',
    tone: 'positive' as const,
  },
  {
    icon: 'server' as const,
    name: '远程终端与桌面',
    meta: '加密交互会话 · 跨平台受控端集中接入',
    status: '加密通道',
    tone: 'info' as const,
  },
  {
    icon: 'shieldCheck' as const,
    name: '权限与运行观测',
    meta: '运行指标监控 · 角色权限分级 · 会话管理',
    status: '分级授权',
    tone: 'neutral' as const,
  },
];

const VIGNETTE_PILLARS = ['独立部署', '内网可控', '会话审计'] as const;

function OpsVignette({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={cn(
        'ao-login-vignette w-full overflow-hidden rounded-xl',
        compact ? 'text-[10px]' : 'max-w-[460px]',
      )}
      aria-hidden="true"
    >
      <div
        className={cn(
          'flex items-center justify-between border-b border-border-seam bg-surface-raised-solid',
          compact ? 'px-2.5 py-1.5' : 'px-4 py-2.5',
        )}
      >
        <span
          className={cn(
            'inline-flex items-center gap-1.5 font-medium text-muted-foreground',
            compact ? 'text-[9px]' : 'text-[11px]',
          )}
        >
          <Icon name="overview" size={compact ? 10 : 12} />
          <span>控制台能力概览</span>
        </span>
        <span
          className={cn(
            'inline-flex items-center gap-1.5 font-mono text-subtle-foreground',
            compact ? 'text-[8.5px]' : 'text-[11px]',
          )}
        >
          <span className="size-1.5 rounded-full bg-success" />
          <span>同源鉴权</span>
        </span>
      </div>

      <div className="divide-y divide-border-seam">
        {VIGNETTE_ITEMS.map((item) => (
          <div
            key={item.name}
            className={cn(
              'flex items-center justify-between gap-3',
              compact ? 'px-2.5 py-2' : 'px-4 py-3',
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={cn(
                  'flex shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-recessed text-muted-foreground',
                  compact ? 'size-5' : 'size-8',
                )}
              >
                <Icon name={item.icon} size={compact ? 11 : 15} />
              </span>
              <div className="min-w-0">
                <div
                  className={cn(
                    'truncate font-medium text-foreground',
                    compact ? 'text-[10px]' : 'text-[13px]',
                  )}
                >
                  {item.name}
                </div>
                {!compact && (
                  <div className="mt-0.5 truncate text-[11.5px] text-subtle-foreground">
                    {item.meta}
                  </div>
                )}
              </div>
            </div>
            <Badge
              dot
              pill
              tone={item.tone}
              className={compact ? 'px-1.5 py-0 text-[8.5px]' : 'shrink-0'}
            >
              {item.status}
            </Badge>
          </div>
        ))}
      </div>

      {!compact && (
        <div className="grid grid-cols-3 divide-x divide-border-seam border-t border-border-seam bg-surface-raised">
          {VIGNETTE_PILLARS.map((pillar) => (
            <div
              key={pillar}
              className="px-3 py-2 text-center text-[11px] font-medium text-muted-foreground"
            >
              {pillar}
            </div>
          ))}
        </div>
      )}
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
        {!preview && (
          <div className="ao-login-atmosphere ao-login-atmosphere--single" aria-hidden="true" />
        )}

        {!preview && (
          <header className="ao-login-enter relative z-10 flex h-14 items-center justify-end px-4 sm:px-7">
            <LoginTopControls />
          </header>
        )}

        <div
          className={cn(
            'relative z-10 flex flex-1 flex-col items-center justify-center',
            preview ? 'p-4' : 'px-5 pb-14 pt-6 sm:px-6',
          )}
        >
          <div
            className={cn(
              'ao-login-enter-delay w-full',
              preview ? 'max-w-[260px]' : 'max-w-[404px]',
            )}
          >
            <LoginBrandRow brand={brand} compact={preview} />
            <section
              aria-labelledby={preview ? undefined : 'login-heading'}
              className={cn('ao-login-card w-full rounded-xl', preview ? 'p-3.5' : 'p-6 sm:p-7')}
            >
              {children}
            </section>
          </div>
        </div>

        {copyright && (
          <footer
            className={cn(
              'ao-login-copyright relative z-10 text-center text-subtle-foreground',
              preview ? 'px-3 pb-2.5 text-[10px]' : 'px-4 pb-6 text-xs',
            )}
          >
            <small>{copyright}</small>
          </footer>
        )}
      </Frame>
    );
  }

  return (
    <Frame
      className={cn('ao-login-root overflow-hidden', preview && 'ao-login-preview')}
      data-login-layout="dual"
    >
      <div className={cn('ao-login-split', preview && 'ao-login-split--preview')}>
        {/* Left editorial showcase panel */}
        <aside
          aria-label="系统品牌"
          className={cn(
            'ao-login-brand-panel flex-col overflow-hidden border-r border-border-seam',
            preview ? 'ao-login-grid-bg flex p-4' : 'hidden px-10 py-8 lg:flex xl:px-14 xl:py-10',
          )}
        >
          {!preview && <div className="ao-login-atmosphere" aria-hidden="true" />}

          <div
            className={cn(
              'relative z-10 mx-auto flex h-full w-full flex-col justify-between',
              !preview && 'max-w-[500px]',
            )}
          >
            <div className="ao-login-enter flex items-center gap-2.5">
              <span
                className={cn(
                  'ao-login-logo-tile',
                  preview ? 'size-7 rounded-[7px]' : 'size-9 rounded-[9px]',
                )}
              >
                <BrandMark size={preview ? 17 : 21} src={brand.logoUrl} />
              </span>
              <span
                className={cn(
                  'truncate font-semibold tracking-tight text-foreground',
                  preview ? 'text-xs' : 'text-[15px]',
                )}
              >
                {brand.name}
              </span>
              {!preview && (
                <>
                  <span className="h-3.5 w-px bg-border" aria-hidden="true" />
                  <span className="truncate text-xs text-subtle-foreground">运维控制台</span>
                </>
              )}
            </div>

            <div
              className={cn(
                'ao-login-enter-delay my-auto flex flex-col items-start',
                preview ? 'gap-2.5 py-3' : 'gap-7 py-8',
              )}
            >
              <div className={cn(!preview ? 'space-y-3.5' : 'space-y-1')}>
                {!preview && (
                  <div className="ao-login-eyebrow">
                    <span className="ao-login-eyebrow-tag">自托管部署</span>
                    <span>统一设备运维与实时观测</span>
                  </div>
                )}
                <h2 className={preview ? 'ao-login-display--preview' : 'ao-login-display'}>
                  {preview ? (
                    '统一设备运维与实时观测'
                  ) : (
                    <>
                      把设备运维与实时观测，
                      <br />
                      收拢在一处掌控。
                    </>
                  )}
                </h2>
                {!preview && (
                  <p className="max-w-[44ch] text-[14px] leading-[1.65] text-muted-foreground">
                    面向自托管与内网团队的轻量级控制台，集中完成设备资产纳管、远程终端与桌面接入以及细粒度权限控制。
                  </p>
                )}
              </div>

              <OpsVignette compact={preview} />
            </div>

            <div
              className={cn(
                'flex items-center justify-between gap-4 border-t border-border-seam text-subtle-foreground',
                preview ? 'pt-2 text-[9px]' : 'pt-4 text-xs',
              )}
            >
              <span className="truncate">支持 HTTPS 与本机可信环境接入</span>
              {copyright && !preview && (
                <span className="ao-login-copyright shrink-0 truncate">
                  <small>{copyright}</small>
                </span>
              )}
            </div>
          </div>
        </aside>

        {/* Right authentication column */}
        <div className="relative flex min-w-0 flex-col bg-background">
          {!preview && (
            <header className="ao-login-enter relative z-10 flex h-14 items-center justify-end px-4 sm:px-7">
              <LoginTopControls />
            </header>
          )}

          <div
            className={cn(
              'relative z-10 flex flex-1 flex-col items-center justify-center',
              preview ? 'p-4' : 'px-5 pb-12 pt-4 sm:px-8',
            )}
          >
            <div
              className={cn(
                'ao-login-enter-delay w-full',
                preview ? 'max-w-[204px]' : 'max-w-[396px]',
              )}
            >
              {!preview && <LoginBrandRow brand={brand} className="lg:hidden" />}
              <section
                aria-labelledby={preview ? undefined : 'login-heading'}
                className={cn(
                  'ao-login-card w-full rounded-xl',
                  preview ? 'p-3' : 'p-6 sm:p-8',
                )}
              >
                {children}
              </section>
            </div>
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
