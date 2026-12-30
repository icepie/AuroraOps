import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { OsIcon } from '../../components/bb/os-icon';
import {
  appToast,
  Badge,
  BrandMark,
  Button,
  Empty,
  Feedback,
  Icon,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioItem,
  MenuRoot,
  MenuTrigger,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  VeynodeLoadingLine,
  cn,
} from '../../components/ui';
import { LocaleSwitch } from '../../i18n/LocaleSwitch';
import { useWorkspace } from '../../state/workspace';
import { useBranding } from '../settings/branding';
import {
  architectures,
  displayBytes,
  displayDate,
  getPublicReleases,
  platforms,
  publicReleasesKey,
  type Architecture,
  type ClientRelease,
  type Platform,
} from './data';
import './releases.css';

type CategoryTab = 'all' | 'windows' | 'linux' | 'macos';
type FormatFilter = 'all' | 'deb' | 'rpm' | 'targz' | 'exe';

interface DetectedEnv {
  platform: Platform;
  arch: Architecture;
  distroHint: string;
  label: string;
}

function detectClientEnvironment(): DetectedEnv {
  if (typeof navigator === 'undefined') {
    return { platform: 'windows', arch: 'amd64', distroHint: '', label: 'Windows · x86-64' };
  }
  const ua = navigator.userAgent || '';
  const navPlatform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    '';
  const combined = `${ua} ${navPlatform}`.toLowerCase();

  let distroHint = '';
  if (/kylin/i.test(combined)) distroHint = '银河麒麟';
  else if (/uos|uniontech/i.test(combined)) distroHint = '统信 UOS';
  else if (/openkylin/i.test(combined)) distroHint = 'openKylin';
  else if (/deepin/i.test(combined)) distroHint = 'Deepin';

  let platform: Platform = 'linux';
  if (/win/i.test(combined)) platform = 'windows';
  else if (/mac|darwin|iphone|ipad/i.test(combined)) platform = 'macos';
  else if (/linux|x11|kylin|uos|ubuntu|debian/i.test(combined)) platform = 'linux';

  let arch: Architecture = 'amd64';
  if (/loongarch64|loong64/i.test(combined)) arch = 'loong64';
  else if (/aarch64|arm64/i.test(combined) || (platform === 'macos' && /arm/i.test(combined))) {
    arch = 'arm64';
  } else if (/riscv64/i.test(combined)) arch = 'riscv64';

  const osText = distroHint ? `${distroHint} (${platforms[platform]})` : platforms[platform];
  return {
    platform,
    arch,
    distroHint,
    label: `${osText} · ${architectures[arch]}`,
  };
}

function archHint(platform: Platform, arch: Architecture): string {
  if (platform === 'linux') {
    if (arch === 'arm64') return '飞腾 / 鲲鹏 / 麒麟 ARM64';
    if (arch === 'loong64') return '龙芯 LoongArch64';
    if (arch === 'amd64') return '银河麒麟 / UOS / 通用 x86-64';
  }
  if (platform === 'macos' && arch === 'arm64') return 'Apple Silicon (M 系列)';
  if (platform === 'macos' && arch === 'amd64') return 'Intel x86-64';
  return architectures[arch];
}

function osIconHint(platform: Platform): string {
  if (platform === 'windows') return 'Windows 11';
  if (platform === 'macos') return 'macOS';
  return 'Kylin Linux';
}

function packageFormatMeta(filename: string): {
  id: FormatFilter | 'other';
  label: string;
  tone: 'info' | 'positive' | 'warning' | 'neutral';
} {
  const f = filename.toLowerCase();
  if (f.endsWith('.deb')) return { id: 'deb', label: 'DEB', tone: 'info' };
  if (f.endsWith('.rpm')) return { id: 'rpm', label: 'RPM', tone: 'warning' };
  if (f.endsWith('.tar.gz') || f.endsWith('.tgz')) return { id: 'targz', label: 'TAR.GZ', tone: 'positive' };
  if (f.endsWith('.exe') || f.endsWith('.msi')) return { id: 'exe', label: 'EXE', tone: 'neutral' };
  return { id: 'other', label: 'BIN', tone: 'neutral' };
}

export function PublicDownloadPage({ adminPath = '/admin' }: { adminPath?: string }) {
  const { t } = useTranslation(['auth', 'common', 'nav']);
  const theme = useWorkspace((s) => s.theme);
  const setTheme = useWorkspace((s) => s.setTheme);
  const consoleHref = /^\/[a-z][a-z0-9-]{1,47}$/.test(adminPath) ? adminPath : '/admin';
  const brand = useBranding();
  const detected = useMemo(() => detectClientEnvironment(), []);
  const [tab, setTab] = useState<CategoryTab>('all');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [copiedId, setCopiedId] = useState<string>('');
  const [expandedNotesId, setExpandedNotesId] = useState<string>('');

  const versions = useQuery({
    queryKey: publicReleasesKey,
    queryFn: ({ signal }) => getPublicReleases(signal),
    staleTime: 20_000,
  });

  const list = versions.data ?? [];

  const recommended = useMemo(() => {
    if (!list.length) return { primary: null as ClientRelease | null, alternative: null as ClientRelease | null };
    const exact = list.filter((r) => r.platform === detected.platform && r.arch === detected.arch);
    const sameOs = list.filter((r) => r.platform === detected.platform);
    const pool = exact.length ? exact : sameOs.length ? sameOs : list;
    const sorted = [...pool].sort((a, b) => {
      return (b.publishedAt || '').localeCompare(a.publishedAt || '');
    });
    return {
      primary: sorted[0] ?? null,
      alternative: sorted[1] ?? null,
    };
  }, [list, detected]);

  const counts = useMemo(
    () => ({
      all: list.length,
      windows: list.filter((r) => r.platform === 'windows').length,
      linux: list.filter((r) => r.platform === 'linux').length,
      macos: list.filter((r) => r.platform === 'macos').length,
    }),
    [list],
  );

  const visibleList = useMemo(() => {
    return list
      .filter((r) => {
        if (tab !== 'all' && r.platform !== tab) return false;
        if (formatFilter !== 'all' && packageFormatMeta(r.filename).id !== formatFilter) return false;
        return true;
      })
      .sort((a, b) => {
        const aRec = recommended.primary?.id === a.id ? 1 : 0;
        const bRec = recommended.primary?.id === b.id ? 1 : 0;
        if (aRec !== bRec) return bRec - aRec;
        return (b.publishedAt || '').localeCompare(a.publishedAt || '');
      });
  }, [list, tab, formatFilter, recommended.primary?.id]);

  const copySha = async (item: ClientRelease) => {
    try {
      await navigator.clipboard?.writeText(item.sha256);
      setCopiedId(item.id);
      appToast.success(t('common:toast.shaCopied'));
      window.setTimeout(() => setCopiedId((cur) => (cur === item.id ? '' : cur)), 2000);
    } catch {
      appToast.message(`SHA-256: ${item.sha256}`);
    }
  };

  return (
    <div className="a-paper-shell min-h-screen text-foreground">
      <a className="skip-link" href="#client-downloads">
        {t('auth:download.skipLink')}
      </a>

      {/* Veynode Sticky Glass Header */}
      <header className="sticky top-0 z-20 border-b border-border bg-[var(--a-topbar-bg)] backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span data-sticker="">
              <BrandMark size={26} src={brand.logoUrl} />
            </span>
            <span className="truncate text-sm font-semibold tracking-tight">{brand.name}</span>
            <span className="hidden text-border sm:inline">/</span>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              {t('auth:download.headerSubtitle')}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <LocaleSwitch />
            <MenuRoot modal={false}>
              <Tooltip label={t('auth:login.switchTheme')}>
                <MenuTrigger asChild>
                  <Button aria-label={t('auth:login.switchTheme')} kind="quiet" size="icon">
                    <Icon
                      name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'settings'}
                      size={15}
                    />
                  </Button>
                </MenuTrigger>
              </Tooltip>
              <MenuContent align="end">
                <MenuLabel className="menu-label">{t('nav:appearanceTheme')}</MenuLabel>
                <MenuGroup
                  value={theme}
                  onValueChange={(value) => {
                    if (value === 'system' || value === 'light' || value === 'dark') setTheme(value);
                  }}
                >
                  <MenuRadioItem value="system">{t('nav:themeSystem')}</MenuRadioItem>
                  <MenuRadioItem value="light">{t('nav:themeLight')}</MenuRadioItem>
                  <MenuRadioItem value="dark">{t('nav:themeDark')}</MenuRadioItem>
                </MenuGroup>
              </MenuContent>
            </MenuRoot>
            <a
              href={consoleHref}
              className="button button--secondary button--standard inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium no-underline"
            >
              <Icon name="shield" size={13} />
              <span>{t('auth:download.adminConsole')}</span>
            </a>
          </div>
        </div>
      </header>

      <main id="client-downloads" tabIndex={-1} className="mx-auto max-w-5xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
        {/* Centered Veynode Hero */}
        <section className="mx-auto max-w-2xl text-center" aria-label={t('auth:download.heroAria')}>
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground shadow-[var(--a-shadow-btn)]">
            <OsIcon osName={osIconHint(detected.platform)} className="size-3.5" />
            <span>{t('auth:download.currentEnv', { env: detected.label })}</span>
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            {t('auth:download.heroTitle', { brand: brand.name })}
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {t('auth:download.heroSubtitle')}
          </p>

          {/* Primary Floating Spotlight Download Card */}
          {recommended.primary && (
            <div className="mt-7 rounded-[18px] border border-border bg-card p-5 text-left shadow-[var(--a-sheet-shadow)]">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-border-seam bg-surface-recessed">
                    <OsIcon osName={osIconHint(recommended.primary.platform)} className="size-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {platforms[recommended.primary.platform]} · {architectures[recommended.primary.arch]}
                      </span>
                      <Badge dot pill tone="positive">
                        {t('auth:download.recommendedBadge')}
                      </Badge>
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                      v{recommended.primary.version} · {packageFormatMeta(recommended.primary.filename).label} ·{' '}
                      {displayBytes(recommended.primary.size)}
                    </p>
                    <p className="mt-0.5 truncate text-2xs text-subtle-foreground">
                      {archHint(recommended.primary.platform, recommended.primary.arch)}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <a
                    href={recommended.primary.downloadUrl}
                    download
                    className="button button--primary button--standard inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium no-underline"
                  >
                    <Icon name="download" size={15} />
                    <span>{t('auth:download.downloadNow')}</span>
                  </a>
                  {recommended.alternative && (
                    <a
                      href={recommended.alternative.downloadUrl}
                      download
                      className="button button--secondary button--standard inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-medium no-underline"
                    >
                      <span>{packageFormatMeta(recommended.alternative.filename).label}</span>
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* All Releases Table-Like Clean List */}
        <section className="mt-12 space-y-4" aria-label={t('auth:download.allPackagesAria')}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<CategoryTab>
              ariaLabel={t('auth:download.filterOsAria')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'all', label: t('auth:download.tabAll', { count: counts.all }) },
                { value: 'windows', label: t('auth:download.tabWindows', { count: counts.windows }) },
                { value: 'linux', label: t('auth:download.tabLinux', { count: counts.linux }) },
                { value: 'macos', label: t('auth:download.tabMacos', { count: counts.macos }) },
              ]}
            />

            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{t('auth:download.formatLabel')}</span>
              <Select value={formatFilter} onValueChange={(v) => setFormatFilter(v as FormatFilter)}>
                <SelectTrigger aria-label={t('auth:download.filterFormatAria')} className="h-8 w-44 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="all">{t('auth:download.formatAll')}</SelectItem>
                  <SelectItem value="deb">{t('auth:download.formatDeb')}</SelectItem>
                  <SelectItem value="rpm">{t('auth:download.formatRpm')}</SelectItem>
                  <SelectItem value="targz">{t('auth:download.formatTargz')}</SelectItem>
                  <SelectItem value="exe">{t('auth:download.formatExe')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {versions.isPending ? (
            <div className="flex items-center justify-center rounded-2xl border border-border bg-card py-14 shadow-[var(--a-shadow-card)]">
              <VeynodeLoadingLine label={t('auth:download.loadingList')} />
            </div>
          ) : versions.isError ? (
            <Feedback title={t('auth:download.loadErrorTitle')} retry={() => void versions.refetch()}>
              {t('auth:download.loadErrorDesc')}
            </Feedback>
          ) : !visibleList.length ? (
            <div className="rounded-2xl border border-border bg-card p-10 shadow-[var(--a-shadow-card)]">
              <Empty
                title={t('auth:download.emptyTitle')}
                text={t('auth:download.emptyDesc')}
              />
            </div>
          ) : (
            <div className="divide-y divide-border-seam overflow-hidden rounded-2xl border border-border bg-card shadow-[var(--a-shadow-card)]">
              {visibleList.map((item) => {
                const fmt = packageFormatMeta(item.filename);
                const isRec = recommended.primary?.id === item.id;
                const notesOpen = expandedNotesId === item.id;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'px-4 py-3.5 transition-colors hover:bg-state-hover/40 sm:px-5',
                      isRec && 'bg-[var(--a-primary-soft)]/45',
                    )}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      {/* Left: OS Icon + Name & Arch */}
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border-seam bg-surface-recessed">
                          <OsIcon osName={osIconHint(item.platform)} className="size-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-foreground">
                              {platforms[item.platform]} · {architectures[item.arch]}
                            </span>
                            {isRec && (
                              <Badge pill tone="positive">
                                {t('auth:download.recommendedShort')}
                              </Badge>
                            )}
                            <Badge pill tone={fmt.tone}>
                              {fmt.label}
                            </Badge>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                            <span>{archHint(item.platform, item.arch)}</span>
                            <span className="opacity-40">·</span>
                            <span className="truncate font-mono">{item.filename}</span>
                          </div>
                        </div>
                      </div>

                      {/* Right: Metadata + SHA Copy + Download CTA */}
                      <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
                        <div className="flex items-center gap-3 font-mono text-xs tabular-nums text-muted-foreground">
                          <span>v{item.version}</span>
                          <span>{displayBytes(item.size)}</span>
                          {item.publishedAt && (
                            <span className="hidden md:inline">{displayDate(item.publishedAt)}</span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {item.notes && (
                            <Tooltip label={notesOpen ? t('auth:download.hideNotes') : t('auth:download.showNotes')}>
                              <Button
                                kind="quiet"
                                size="icon"
                                aria-label={t('auth:download.showNotes')}
                                onClick={() => setExpandedNotesId(notesOpen ? '' : item.id)}
                                className="size-8"
                              >
                                <Icon name="info" size={14} />
                              </Button>
                            </Tooltip>
                          )}
                          <Tooltip label={t('auth:download.copySha', { short: item.sha256.slice(0, 12) })}>
                            <Button
                              kind="quiet"
                              size="icon"
                              aria-label={t('auth:download.copyShaAria')}
                              onClick={() => void copySha(item)}
                              className="size-8"
                            >
                              <Icon name={copiedId === item.id ? 'check' : 'copy'} size={14} />
                            </Button>
                          </Tooltip>
                          <a
                            href={item.downloadUrl}
                            download
                            aria-label={t('auth:download.downloadFileAria', { filename: item.filename })}
                            className={cn(
                              'button button--standard inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium no-underline',
                              isRec ? 'button--primary' : 'button--secondary',
                            )}
                          >
                            <Icon name="download" size={13} />
                            <span>{t('common:actions.download')}</span>
                          </a>
                        </div>
                      </div>
                    </div>

                    {notesOpen && item.notes && (
                      <div className="mt-3 rounded-lg border border-border-seam bg-surface-recessed px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                        {item.notes}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Calm 3-Step Onboarding Footer */}
        <section className="mt-12 grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label={t('auth:download.stepsAria')}>
          {[
            { step: '01', title: t('auth:download.step1Title'), desc: t('auth:download.step1Desc') },
            { step: '02', title: t('auth:download.step2Title'), desc: t('auth:download.step2Desc') },
            { step: '03', title: t('auth:download.step3Title'), desc: t('auth:download.step3Desc') },
          ].map((s) => (
            <div
              key={s.step}
              className="rounded-xl border border-border bg-card px-4 py-3.5 shadow-[var(--a-shadow-card)]"
            >
              <span className="font-mono text-2xs font-semibold text-[var(--a-primary-text)]">{s.step}</span>
              <h3 className="mt-1 text-xs font-semibold text-foreground">{s.title}</h3>
              <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">{s.desc}</p>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
