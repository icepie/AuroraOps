import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { OsIcon } from '../../components/bb/os-icon';
import { appToast, Badge, BrandMark, Button, Empty, Feedback, Icon } from '../../components/ui';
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
  if (/kylin/i.test(combined)) distroHint = '银河麒麟 Kylin';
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

function editionMeta(item: ClientRelease): { label: string; tone: 'info' | 'neutral'; desc: string } {
  const v = item.version.toLowerCase();
  const f = item.filename.toLowerCase();
  if (v.includes('-rs') || f.includes('-rs')) {
    return { label: 'Rust 高性能版', tone: 'info', desc: '原生硬件编解码与桌面控制' };
  }
  if (v.includes('-go') || f.includes('-go') || f === 'auroraops-client.exe') {
    return { label: 'Go 轻量版', tone: 'neutral', desc: '单文件轻量终端与隧道接入' };
  }
  return { label: '标准版', tone: 'neutral', desc: 'AuroraOps 受控终端' };
}

function archChipLabel(platform: Platform, arch: Architecture): string {
  if (platform === 'linux') {
    if (arch === 'arm64') return 'ARM64 · 飞腾 / 鲲鹏 / 麒麟';
    if (arch === 'loong64') return 'LoongArch64 · 龙芯';
    if (arch === 'amd64') return 'x86-64 · 海光 / 兆芯 / 通用';
  }
  if (platform === 'macos' && arch === 'arm64') return 'Apple Silicon (M 系列)';
  return architectures[arch];
}

function xinchuangCompatLabel(item: ClientRelease): string | null {
  if (item.platform !== 'linux') return null;
  if (item.arch === 'arm64') return '适配 银河麒麟 V10 · 统信 UOS · openKylin · Debian/Ubuntu (ARM64)';
  if (item.arch === 'loong64') return '适配 银河麒麟 · 统信 UOS 龙芯架构 (LoongArch64)';
  return '适配 银河麒麟 · 统信 UOS · 中科方德 · CentOS/Debian/Ubuntu (x86-64)';
}

function osIconHint(platform: Platform): string {
  if (platform === 'windows') return 'Windows 11';
  if (platform === 'macos') return 'macOS';
  return 'Kylin Linux';
}

type FormatFilter = 'all' | 'deb' | 'rpm' | 'targz' | 'exe';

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
  return { id: 'other', label: 'ZIP / BIN', tone: 'neutral' };
}

export function PublicDownloadPage({ adminPath = '/admin' }: { adminPath?: string }) {
  const consoleHref = /^\/[a-z][a-z0-9-]{1,47}$/.test(adminPath) ? adminPath : '/admin';
  const brand = useBranding();
  const detected = useMemo(() => detectClientEnvironment(), []);
  const [tab, setTab] = useState<CategoryTab>('all');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [copiedId, setCopiedId] = useState<string>('');

  const versions = useQuery({
    queryKey: publicReleasesKey,
    queryFn: ({ signal }) => getPublicReleases(signal),
    staleTime: 20_000,
  });

  const list = versions.data ?? [];

  const recommended = useMemo(() => {
    if (!list.length) return { primary: null as ClientRelease | null, alternatives: [] as ClientRelease[] };
    const exact = list.filter((r) => r.platform === detected.platform && r.arch === detected.arch);
    const sameOs = list.filter((r) => r.platform === detected.platform);
    const pool = exact.length ? exact : sameOs.length ? sameOs : list;
    const sorted = [...pool].sort((a, b) => {
      const aRs = editionMeta(a).label.includes('Rust') ? 1 : 0;
      const bRs = editionMeta(b).label.includes('Rust') ? 1 : 0;
      if (aRs !== bRs) return bRs - aRs;
      return (b.publishedAt || '').localeCompare(a.publishedAt || '');
    });
    return {
      primary: sorted[0] ?? null,
      alternatives: sorted.slice(1, 3),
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
        const aRs = editionMeta(a).label.includes('Rust') ? 1 : 0;
        const bRs = editionMeta(b).label.includes('Rust') ? 1 : 0;
        if (aRs !== bRs) return bRs - aRs;
        return (b.publishedAt || '').localeCompare(a.publishedAt || '');
      });
  }, [list, tab, formatFilter]);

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
    <div className="release-portal">
      <a className="skip-link" href="#client-downloads">
        跳到下载列表
      </a>
      <header className="release-portal-header">
        <div className="release-portal-brand">
          <BrandMark size={32} src={brand.logoUrl} />
          <span>{brand.name}</span>
          <Badge pill tone="neutral">
            下载中心
          </Badge>
        </div>
        <a
          className="button button--secondary button--standard inline-flex shrink-0 items-center gap-1.5 font-medium"
          href={consoleHref}
        >
          <Icon name="shield" />
          管理后台
        </a>
      </header>

      <main className="release-portal-main" id="client-downloads" tabIndex={-1}>
        <section className="release-hero-grid" aria-label="系统推荐下载">
          <div className="release-hero">
            <p className="release-eyebrow">信创全平台客户端 · 安全受控接入</p>
            <h1>下载 {brand.name} 客户端</h1>
            <p>
              全面适配 Windows、银河麒麟 (Kylin)、统信 UOS、openKylin 及 macOS，支持飞腾 / 鲲鹏 ARM64、海光 / 兆芯 x86-64 与龙芯架构。安装后输入登记码即可接入统一运维平台。
            </p>
            <div className="release-env-pill">
              <OsIcon osName={osIconHint(detected.platform)} className="size-4" />
              <span>已自动识别当前环境：{detected.label}</span>
            </div>
          </div>

          {recommended.primary && (
            <div className="release-recommend-card">
              <div className="release-recommend-top">
                <Badge dot pill tone="positive">
                  当前系统推荐
                </Badge>
                <span className="release-recommend-ver">v{recommended.primary.version}</span>
              </div>
              <div className="release-recommend-title">
                <span className="release-package-os" aria-hidden="true">
                  <OsIcon osName={osIconHint(recommended.primary.platform)} className="size-5" />
                </span>
                <div>
                  <h2>
                    {platforms[recommended.primary.platform]} · {archChipLabel(recommended.primary.platform, recommended.primary.arch)}
                  </h2>
                  <p>
                    {editionMeta(recommended.primary).label} · {recommended.primary.filename} · {displayBytes(recommended.primary.size)}
                  </p>
                </div>
              </div>
              {xinchuangCompatLabel(recommended.primary) && (
                <p className="release-compat-note">{xinchuangCompatLabel(recommended.primary)}</p>
              )}
              <div className="release-recommend-actions">
                <a
                  href={recommended.primary.downloadUrl}
                  download
                  className="button button--primary button--standard release-cta"
                >
                  <Icon name="download" size={15} />
                  <span>立即下载推荐版本</span>
                </a>
                {recommended.alternatives.map((alt) => (
                  <a
                    key={alt.id}
                    href={alt.downloadUrl}
                    download
                    className="button button--secondary button--standard release-alt-btn"
                  >
                    <span>下载 {editionMeta(alt).label}</span>
                  </a>
                ))}
              </div>
            </div>
          )}
        </section>

        <section aria-label="按平台分类下载" className="release-catalog">
          <div className="release-tabs" role="tablist" aria-label="操作系统分类">
            {(
              [
                { id: 'all', label: `全部版本 (${counts.all})` },
                { id: 'windows', label: `Windows (${counts.windows})` },
                { id: 'linux', label: `信创与 Linux (${counts.linux})` },
                { id: 'macos', label: `macOS (${counts.macos})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={tab === t.id ? 'release-tab release-tab--active' : 'release-tab'}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="按安装包格式筛选">
            <span className="mr-1 text-xs text-muted-foreground">封装格式：</span>
            {(
              [
                { id: 'all', label: '全部格式' },
                { id: 'deb', label: 'DEB (统信 / Debian / Ubuntu)' },
                { id: 'rpm', label: 'RPM (银河麒麟 / 欧拉)' },
                { id: 'targz', label: 'TAR.GZ (技术人员手动安装)' },
                { id: 'exe', label: 'EXE (Windows)' },
              ] as const
            ).map((fmt) => (
              <button
                key={fmt.id}
                type="button"
                onClick={() => setFormatFilter(fmt.id)}
                className={formatFilter === fmt.id ? 'release-tab release-tab--active' : 'release-tab'}
              >
                {fmt.label}
              </button>
            ))}
          </div>

          {versions.isPending ? (
            <p role="status" className="release-status">
              正在加载安装包…
            </p>
          ) : versions.isError ? (
            <Feedback title="无法加载安装包" retry={() => void versions.refetch()}>
              请检查网络连接后点击重试。
            </Feedback>
          ) : !visibleList.length ? (
            <div className="release-empty">
              <Empty
                title="该分类暂无可下载安装包"
                text="可切换「全部版本」查看其他系统包，或联系管理员在后台发布对应架构安装包。"
              />
            </div>
          ) : (
            <div className="release-grid">
              {visibleList.map((item) => {
                const ed = editionMeta(item);
                const fmt = packageFormatMeta(item.filename);
                const compat = xinchuangCompatLabel(item);
                const isRec = recommended.primary?.id === item.id;
                return (
                  <article
                    className={isRec ? 'release-package release-package--rec' : 'release-package'}
                    key={item.id}
                  >
                    <div className="release-package-heading">
                      <span className="release-package-os" aria-hidden="true">
                        <OsIcon osName={osIconHint(item.platform)} className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h2>
                            {platforms[item.platform]} · {architectures[item.arch]}
                          </h2>
                          {isRec && (
                            <Badge pill tone="positive">
                              推荐
                            </Badge>
                          )}
                        </div>
                        <p>
                          版本 {item.version} · {ed.label}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Badge pill tone={ed.tone}>
                        {ed.label}
                      </Badge>
                      <Badge pill tone={fmt.tone}>
                        {fmt.label}
                      </Badge>
                      <Badge pill tone="neutral">
                        {archChipLabel(item.platform, item.arch)}
                      </Badge>
                    </div>

                    {compat && <p className="release-compat-note">{compat}</p>}

                    <dl className="release-meta">
                      <div>
                        <dt>文件</dt>
                        <dd>{item.filename}</dd>
                      </div>
                      <div>
                        <dt>大小</dt>
                        <dd>{displayBytes(item.size)}</dd>
                      </div>
                      {item.publishedAt && (
                        <div>
                          <dt>发布日期</dt>
                          <dd>
                            <time dateTime={item.publishedAt}>{displayDate(item.publishedAt)}</time>
                          </dd>
                        </div>
                      )}
                    </dl>

                    {item.notes && (
                      <details className="release-notes">
                        <summary>发布说明</summary>
                        <p>{item.notes}</p>
                      </details>
                    )}

                    <div className="release-sha-row">
                      <details className="release-notes min-w-0 flex-1">
                        <summary>SHA-256 校验值</summary>
                        <code>{item.sha256}</code>
                      </details>
                      <Button kind="quiet" className="h-7 px-2 text-xs" onClick={() => void copySha(item)}>
                        <Icon name="copy" size={12} />
                        <span>{copiedId === item.id ? '已复制' : '复制'}</span>
                      </Button>
                    </div>

                    <a
                      href={item.downloadUrl}
                      download
                      className="button button--primary button--standard release-cta"
                      aria-label={`下载 ${item.filename}`}
                    >
                      <Icon name="download" size={15} />
                      <span>下载安装包</span>
                    </a>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
