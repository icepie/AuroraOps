import { useMemo, useState } from 'react';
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
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  cn,
} from '../../components/ui';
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

function editionMeta(item: ClientRelease): { label: string; short: string; tone: 'info' | 'neutral' } {
  const v = item.version.toLowerCase();
  const f = item.filename.toLowerCase();
  if (v.includes('-rs') || f.includes('-rs')) {
    return { label: 'Rust 高性能版', short: 'Rust', tone: 'info' };
  }
  if (v.includes('-go') || f.includes('-go') || f === 'auroraops-client.exe') {
    return { label: 'Go 轻量版', short: 'Go', tone: 'neutral' };
  }
  return { label: '标准版', short: '标准', tone: 'neutral' };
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
      const aRs = editionMeta(a).short === 'Rust' ? 1 : 0;
      const bRs = editionMeta(b).short === 'Rust' ? 1 : 0;
      if (aRs !== bRs) return bRs - aRs;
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
        const aRs = editionMeta(a).short === 'Rust' ? 1 : 0;
        const bRs = editionMeta(b).short === 'Rust' ? 1 : 0;
        if (aRs !== bRs) return bRs - aRs;
        return (b.publishedAt || '').localeCompare(a.publishedAt || '');
      });
  }, [list, tab, formatFilter, recommended.primary?.id]);

  const copySha = async (item: ClientRelease) => {
    try {
      await navigator.clipboard?.writeText(item.sha256);
      setCopiedId(item.id);
      appToast.success('已复制 SHA-256 校验值');
      window.setTimeout(() => setCopiedId((cur) => (cur === item.id ? '' : cur)), 2000);
    } catch {
      appToast.message(`SHA-256: ${item.sha256}`);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a className="skip-link" href="#client-downloads">
        跳到下载列表
      </a>

      {/* Minimalist Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-border-seam bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark size={26} src={brand.logoUrl} />
            <span className="truncate text-sm font-semibold tracking-tight">{brand.name}</span>
            <span className="hidden text-border-emphasis sm:inline">/</span>
            <span className="hidden text-xs text-muted-foreground sm:inline">客户端下载</span>
          </div>
          <a
            href={consoleHref}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border-seam bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-state-hover"
          >
            <Icon name="shield" size={13} />
            <span>管理后台</span>
          </a>
        </div>
      </header>

      <main id="client-downloads" tabIndex={-1} className="mx-auto max-w-5xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
        {/* Centered Elegant Hero */}
        <section className="mx-auto max-w-2xl text-center" aria-label="系统推荐下载">
          <div className="inline-flex items-center gap-2 rounded-full border border-border-seam bg-card px-3 py-1 text-xs text-muted-foreground">
            <OsIcon osName={osIconHint(detected.platform)} className="size-3.5" />
            <span>当前环境：{detected.label}</span>
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
            下载 {brand.name} 客户端
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            适配 Windows、银河麒麟、统信 UOS 与 macOS，安装后输入登记码或通过局域网自动发现接入统一运维平台。
          </p>

          {/* Primary Spotlight Download Card */}
          {recommended.primary && (
            <div className="mt-7 rounded-2xl border border-border-seam bg-card p-5 text-left shadow-sm">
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
                        推荐版本
                      </Badge>
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                      v{recommended.primary.version} · {editionMeta(recommended.primary).label} ·{' '}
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
                    <span>立即下载</span>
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
        <section className="mt-12 space-y-4" aria-label="全部平台安装包">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<CategoryTab>
              ariaLabel="按操作系统筛选"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'all', label: `全部 (${counts.all})` },
                { value: 'windows', label: `Windows (${counts.windows})` },
                { value: 'linux', label: `信创 / Linux (${counts.linux})` },
                { value: 'macos', label: `macOS (${counts.macos})` },
              ]}
            />

            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">格式</span>
              <Select value={formatFilter} onValueChange={(v) => setFormatFilter(v as FormatFilter)}>
                <SelectTrigger aria-label="按安装包格式筛选" className="h-8 w-44 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="all">全部格式</SelectItem>
                  <SelectItem value="deb">DEB（统信 / Debian / Ubuntu）</SelectItem>
                  <SelectItem value="rpm">RPM（银河麒麟 / 欧拉）</SelectItem>
                  <SelectItem value="targz">TAR.GZ（免安装归档）</SelectItem>
                  <SelectItem value="exe">EXE（Windows）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {versions.isPending ? (
            <div className="rounded-2xl border border-border-seam bg-card py-14 text-center text-xs text-muted-foreground">
              正在加载安装包列表…
            </div>
          ) : versions.isError ? (
            <Feedback title="无法加载安装包" retry={() => void versions.refetch()}>
              请检查网络连接后点击重试。
            </Feedback>
          ) : !visibleList.length ? (
            <div className="rounded-2xl border border-border-seam bg-card p-10">
              <Empty
                title="该分类暂无安装包"
                text="可切换「全部」查看其他系统包，或联系管理员在后台发布对应架构安装包。"
              />
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-border-seam bg-card divide-y divide-border-seam">
              {visibleList.map((item) => {
                const ed = editionMeta(item);
                const fmt = packageFormatMeta(item.filename);
                const isRec = recommended.primary?.id === item.id;
                const notesOpen = expandedNotesId === item.id;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'px-4 py-3.5 transition-colors hover:bg-state-hover/40 sm:px-5',
                      isRec && 'bg-primary/[0.03]',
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
                                推荐
                              </Badge>
                            )}
                            <Badge pill tone={ed.tone}>
                              {ed.short}
                            </Badge>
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
                            <Tooltip label={notesOpen ? '收起发布说明' : '查看发布说明'}>
                              <Button
                                kind="quiet"
                                size="icon"
                                aria-label="查看发布说明"
                                onClick={() => setExpandedNotesId(notesOpen ? '' : item.id)}
                                className="size-8"
                              >
                                <Icon name="info" size={14} />
                              </Button>
                            </Tooltip>
                          )}
                          <Tooltip label={`复制 SHA-256 (${item.sha256.slice(0, 12)}…)`}>
                            <Button
                              kind="quiet"
                              size="icon"
                              aria-label="复制 SHA-256 校验值"
                              onClick={() => void copySha(item)}
                              className="size-8"
                            >
                              <Icon name={copiedId === item.id ? 'check' : 'copy'} size={14} />
                            </Button>
                          </Tooltip>
                          <a
                            href={item.downloadUrl}
                            download
                            aria-label={`下载 ${item.filename}`}
                            className={cn(
                              'button button--standard inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium no-underline',
                              isRec ? 'button--primary' : 'button--secondary',
                            )}
                          >
                            <Icon name="download" size={13} />
                            <span>下载</span>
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
        <section className="mt-12 grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="快速接入步骤">
          {[
            { step: '01', title: '下载对应安装包', desc: '优先选择顶部自动识别的推荐版本，支持 SHA-256 完整性校验。' },
            { step: '02', title: '安装并启动服务', desc: 'Windows 双击运行，信创 Linux 使用 dpkg / rpm 或解压安装即可。' },
            { step: '03', title: '快速登记接入', desc: '输入管理员提供的登记码，或通过同局域网自动发现一键纳管。' },
          ].map((s) => (
            <div
              key={s.step}
              className="rounded-xl border border-border-seam bg-card/60 px-4 py-3.5"
            >
              <span className="font-mono text-2xs font-semibold text-primary">{s.step}</span>
              <h3 className="mt-1 text-xs font-semibold text-foreground">{s.title}</h3>
              <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">{s.desc}</p>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
