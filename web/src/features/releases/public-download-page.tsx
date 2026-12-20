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
      <a className="skip-link" href="#client-downloads">跳到下载列表</a>
      <header className="release-portal-header">
        <div className="release-portal-brand"><BrandMark size={32} src={brand.logoUrl} /><span>{brand.name}</span></div>
        <a className="button button--secondary button--standard inline-flex shrink-0 items-center gap-1.5 font-medium" href={consoleHref}><Icon name="shield" />管理后台</a>
      </header>
      <main className="release-portal-main" id="client-downloads" tabIndex={-1}>
        <div className="release-hero">
          <p className="release-eyebrow">设备接入</p>
          <h1>客户端下载</h1>
          <p>选择对应系统和架构的安装包。下载后请核对 SHA-256 校验值，再安装并输入登记码完成接入。</p>
        </div>
        <section aria-label="已发布安装包">
          {versions.isPending ? <p role="status" className="release-status">正在加载安装包…</p> : versions.isError ?
            <Feedback title="无法加载安装包" retry={() => void versions.refetch()}>请检查网络连接后点击重试。</Feedback> :
            !versions.data.length ? <div className="release-empty"><Empty title="暂无可下载的安装包" text="管理员在后台发布客户端版本后，页面将自动显示对应安装包。" /></div> :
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
