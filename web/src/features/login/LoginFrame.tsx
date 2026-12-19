import type { CSSProperties, ReactNode } from 'react';
import { BrandMark } from '../../components/ui';
import type { Branding } from '../settings/branding';
import { parseLoginAppearance, type LoginAppearance } from '../settings/login-appearance';
import './login-appearance.css';

export function LoginFrame({ appearance, brand, children, preview = false }: {
  appearance: LoginAppearance;
  brand: Pick<Branding, 'name' | 'logoUrl'>;
  children: ReactNode;
  preview?: boolean;
}) {
  const safe = parseLoginAppearance(appearance);
  const style = safe.background === 'custom' ? { '--ao-login-custom': safe.backgroundColor } as CSSProperties : undefined;
  const Frame = preview ? 'div' : 'main';
  return <Frame className={`signin ao-login-frame${preview ? ' ao-login-preview' : ''}`}
    style={style} data-login-background={safe.background} data-login-layout={safe.layout}>
    <div className="ao-login-shell">
      {safe.layout === 'dual' && <aside className="ao-login-brand-panel" aria-label="系统品牌">
        <div className="ao-login-brand-panel-inner">
          <div className="ao-login-panel-mark"><BrandMark size={52} src={brand.logoUrl} /></div>
          <strong>{brand.name}</strong>
          <p>设备、资产与运维管理</p>
        </div>
      </aside>}
      <section className="signin-card ao-login-form-card" aria-labelledby={preview ? undefined : 'login-heading'}>
        <div className="signin-brand ao-login-inline-brand"><BrandMark size={34} src={brand.logoUrl} /><span>{brand.name}</span></div>
        {children}
      </section>
    </div>
    {safe.copyright.trim() && <footer className="ao-login-copyright"><small>{safe.copyright}</small></footer>}
  </Frame>;
}
