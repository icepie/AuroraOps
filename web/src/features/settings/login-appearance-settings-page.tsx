import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge, Button } from '../../components/ui';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import { Failed, Panel, Unavailable, useExpired } from '../admin';
import { LoginFrame } from '../login/LoginFrame';
import { useBranding } from './branding';
import * as config from './login-appearance';
import './login-appearance-settings.css';

const backgroundLabels = {
  neutral: '中性灰', slate: '石板灰', blue: '雾蓝', warm: '暖砂', custom: '自定义颜色',
} as const;
const layoutLabels = { dual: '双栏', single: '单栏' } as const;
const defaultCustomColor = '#eef1f5';

function sameValues(a: config.LoginAppearance, b: config.LoginAppearance) {
  return a.layout === b.layout && a.background === b.background && a.backgroundColor === b.backgroundColor && a.copyright === b.copyright;
}

export function LoginAppearanceEditor({ value, token }: { value: config.LoginAppearance; token: string }) {
  const brand = useBranding();
  const cache = useQueryClient();
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  const [notice, setNotice] = useState('');
  const mutation = useMutation({
    mutationFn: (next: config.LoginAppearance) => config.saveLoginAppearance(token, next),
    onSuccess: (next) => {
      cache.setQueryData(config.appearanceKey, next);
      setSaved(next);
      setDraft(next);
      setNotice('登录外观已保存。');
    },
  });
  useExpired(mutation.error);
  function patch(values: Partial<config.LoginAppearance>) {
    setDraft((old) => ({ ...old, ...values }));
    setNotice('');
    if (mutation.error) mutation.reset();
  }
  const colorValid = draft.background !== 'custom' || config.validLoginColor(draft.backgroundColor);
  const copyrightValid = config.validCopyright(draft.copyright);
  const cleaned = config.parseLoginAppearance(draft);
  const valid = colorValid && copyrightValid;
  const changed = valid && !sameValues(cleaned, saved);
  // Invalid intermediate text should not unexpectedly reset the preview's background.
  const preview = config.parseLoginAppearance({
    ...draft, backgroundColor: colorValid ? draft.backgroundColor : saved.backgroundColor || defaultCustomColor,
  });
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed && !mutation.isPending) mutation.mutate(cleaned);
  }
  return <div className="ao-login-settings">
    <form className="admin-editor ao-login-settings-form" onSubmit={apply}>
      <fieldset disabled={mutation.isPending}>
        <legend>布局</legend>
        <div className="ao-login-option-row">
          {config.loginLayouts.map((layout) => <label key={layout} data-selected={draft.layout === layout}>
            <input name="login-layout" type="radio" checked={draft.layout === layout} value={layout} onChange={() => patch({ layout })} />
            <span className="ao-login-layout-option" data-layout={layout} aria-hidden="true"><i /><i /></span>
            <span>{layoutLabels[layout]}</span>
          </label>)}
        </div>
        <p>窄屏始终改为单列布局。</p>
      </fieldset>
      <fieldset disabled={mutation.isPending}>
        <legend>背景颜色</legend>
        <div className="ao-login-option-row">
          {config.loginBackgrounds.map((background) => <label key={background} data-selected={draft.background === background}>
            <input name="login-background" type="radio" checked={draft.background === background} value={background}
              onChange={() => patch({ background, ...(background === 'custom' && !config.validLoginColor(draft.backgroundColor) ? { backgroundColor: defaultCustomColor } : {}) })} />
            <span className="ao-login-swatch" data-color={background} aria-hidden="true" />
            <span>{backgroundLabels[background]}</span>
          </label>)}
        </div>
        {draft.background === 'custom' && <div className="ao-login-color-inputs">
          <label>选取颜色<input type="color" value={colorValid ? draft.backgroundColor : defaultCustomColor}
            onChange={(event) => patch({ backgroundColor: event.target.value })} /></label>
          <label>十六进制颜色<input placeholder="#eef1f5" value={draft.backgroundColor}
            aria-invalid={!colorValid} aria-describedby={!colorValid ? 'login-color-hint' : undefined}
            maxLength={7} onChange={(event) => patch({ backgroundColor: event.target.value })} /></label>
          {!colorValid && <p id="login-color-hint">请输入六位十六进制颜色，例如 #eef1f5。</p>}
        </div>}
      </fieldset>
      <fieldset disabled={mutation.isPending}>
        <label className="ao-login-copyright-input">版权信息<input value={draft.copyright}
          aria-describedby="login-copyright-hint" aria-invalid={!copyrightValid}
          onChange={(event) => patch({ copyright: event.target.value })} /></label>
        <p id="login-copyright-hint">最多 120 字。留空则不显示。</p>
      </fieldset>
      {mutation.error && <Failed error={mutation.error} />}
      {notice && <p role="status">{notice}</p>}
      <div className="admin-actions">
        <Button type="submit" kind="primary" disabled={!changed || mutation.isPending}>{mutation.isPending ? '正在保存…' : '保存登录外观'}</Button>
        <Button disabled={mutation.isPending} onClick={() => patch(config.defaultLoginAppearance)}>恢复默认值</Button>
      </div>
    </form>
    <section className="ao-login-settings-preview" aria-label="登录界面预览">
      <div><h2>实时预览</h2><Badge>仅登录页</Badge></div>
      <LoginFrame appearance={preview} brand={brand} preview>
        <h3>登录工作区</h3>
        <div className="ao-login-preview-fields" aria-hidden="true"><i /><i /><i /></div>
      </LoginFrame>
    </section>
  </div>;
}

export function LoginAppearanceSettingsPage() {
  const access = useAccess();
  const { session } = useSession();
  const allowed = access.isSuper && access.can('/settings/appearance', 'POST');
  return <Panel title="登录外观" subtitle="选择登录页是单栏还是双栏，更换背景颜色及版权信息。不影响管理后台或下载页。">
    {allowed && session ? <LoadedSettings token={session.token} /> : <Unavailable />}
  </Panel>;
}

function LoadedSettings({ token }: { token: string }) {
  const query = config.useLoginAppearanceQuery();
  return query.error ? <Failed error={query.error} retry={() => void query.refetch()} /> :
    query.data ? <LoginAppearanceEditor value={query.data} token={token} /> : <p role="status">正在读取登录外观…</p>;
}
