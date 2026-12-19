import { useQuery } from '@tanstack/react-query';
import { BrandMark, Empty, Feedback, Icon } from '../../components/ui';
import { useBranding } from '../settings/branding';
import { architectures, displayBytes, displayDate, getPublicReleases, platforms, publicReleasesKey } from './data';
import './releases.css';

export function PublicDownloadPage({ adminPath = '/admin' }: { adminPath?: string }) {
  const consoleHref = /^\/[a-z][a-z0-9-]{1,47}$/.test(adminPath) ? adminPath : '/admin';
  const brand = useBranding();
  const versions = useQuery({ queryKey: publicReleasesKey, queryFn: ({ signal }) => getPublicReleases(signal), staleTime: 20_000 });
  return (
    <div className="release-portal">
      <a className="skip-link" href="#client-downloads">跳到客户端下载</a>
      <header className="release-portal-header">
        <div className="release-portal-brand"><BrandMark size={32} src={brand.logoUrl} /><span>{brand.name}</span></div>
        <a className="button button--secondary button--standard inline-flex shrink-0 items-center gap-1.5 font-medium" href={consoleHref}><Icon name="shield" />管理后台</a>
      </header>
      <main className="release-portal-main" id="client-downloads" tabIndex={-1}>
        <div className="release-hero">
          <p className="release-eyebrow">设备接入</p>
          <h1>客户端下载</h1>
          <p>选择与你的设备系统和处理器架构相符的安装包。下载后可对照 SHA-256 校验值，再执行安装。</p>
        </div>
        <section aria-label="已发布安装包">
          {versions.isPending ? <p role="status" className="release-status">正在查找已发布安装包…</p> : versions.isError ?
            <Feedback title="暂时无法读取安装包" retry={() => void versions.refetch()}>请检查与服务器的连接，然后重试。</Feedback> :
            !versions.data.length ? <div className="release-empty"><Empty title="尚无可下载的客户端" text="管理员发布安装包后，它会出现在这里。" /></div> :
              <div className="release-grid">
                {versions.data.map((item) => <article className="release-package" key={item.id}>
                  <div className="release-package-heading">
                    <span className="release-package-os" aria-hidden="true"><Icon name="device" size={21} /></span>
                    <div><h2>{platforms[item.platform]} · {architectures[item.arch]}</h2><p>版本 {item.version}</p></div>
                  </div>
                  <dl className="release-meta">
                    <div><dt>文件</dt><dd>{item.filename}</dd></div>
                    <div><dt>大小</dt><dd>{displayBytes(item.size)}</dd></div>
                    {item.publishedAt && <div><dt>发布日期</dt><dd><time dateTime={item.publishedAt}>{displayDate(item.publishedAt)}</time></dd></div>}
                  </dl>
                  {item.notes && <details className="release-notes"><summary>发布说明</summary><p>{item.notes}</p></details>}
                  <details className="release-notes"><summary>SHA-256 校验值</summary><code>{item.sha256}</code></details>
                  <a href={item.downloadUrl} download className="button button--primary button--standard release-cta" aria-label={`下载 ${item.filename}`}>下载安装包</a>
                </article>)}
              </div>}
        </section>
      </main>
    </div>
  );
}
