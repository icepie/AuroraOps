import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Icon,
  Input,
  PendingRows,
  appToast,
  cn,
} from '../../components/ui';
import { FormField } from '../../components/patterns';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import { Failed, Panel, Unavailable, useExpired } from '../admin';
import { LoginFrame } from '../login/LoginFrame';
import { useBranding } from './branding';
import * as config from './login-appearance';

const layoutMeta: Record<config.LoginLayout, { label: string; desc: string }> = {
  dual: { label: '双栏布局', desc: '左侧展示品牌与能力概览，右侧为登录表单' },
  single: { label: '单栏居中', desc: '极简居中卡片，聚焦账号凭据输入' },
};

function sameValues(a: config.LoginAppearance, b: config.LoginAppearance) {
  return a.layout === b.layout && a.copyright === b.copyright;
}

export function LoginAppearanceEditor({
  value,
  token,
}: {
  value: config.LoginAppearance;
  token: string;
}) {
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
      appToast.success('登录外观已保存');
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存登录外观失败');
    },
  });
  useExpired(mutation.error);

  function patch(values: Partial<config.LoginAppearance>) {
    setDraft((old) => ({ ...old, ...values }));
    setNotice('');
    if (mutation.error) mutation.reset();
  }

  const copyrightValid = config.validCopyright(draft.copyright);
  const cleaned = config.parseLoginAppearance(draft);
  const changed = copyrightValid && !sameValues(cleaned, saved);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed && !mutation.isPending) mutation.mutate(cleaned);
  }

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
      <Card>
        <CardHeader className="border-b border-border-seam">
          <div>
            <CardTitle>布局与版权</CardTitle>
            <CardDescription>登录页自动跟随系统浅色与深色主题，无需额外配置背景色。</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          <form className="space-y-5" onSubmit={apply}>
            <fieldset disabled={mutation.isPending} className="space-y-2.5 border-0 p-0">
              <legend className="text-xs font-medium text-foreground">页面布局</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {config.loginLayouts.map((layout) => {
                  const selected = draft.layout === layout;
                  return (
                    <label
                      key={layout}
                      data-selected={selected}
                      className={cn(
                        'relative flex cursor-pointer flex-col gap-1.5 rounded-lg border p-3 transition-colors',
                        selected
                          ? 'border-ring bg-state-active'
                          : 'border-border bg-card hover:bg-state-hover',
                      )}
                    >
                      <input
                        className="sr-only"
                        name="login-layout"
                        type="radio"
                        checked={selected}
                        value={layout}
                        onChange={() => patch({ layout })}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {layoutMeta[layout].label}
                        </span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            'grid h-3.5 w-5 overflow-hidden rounded-[3px] border border-subtle-foreground/60',
                            layout === 'dual' ? 'grid-cols-2' : 'grid-cols-1',
                          )}
                        >
                          {layout === 'dual' && <span className="bg-subtle-foreground/45" />}
                          <span className="bg-card" />
                        </span>
                      </div>
                      <span className="text-[11px] leading-4 text-muted-foreground">
                        {layoutMeta[layout].desc}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-subtle-foreground">手机或窄屏设备自动切换为单列布局。</p>
            </fieldset>

            <fieldset disabled={mutation.isPending} className="border-0 p-0">
              <FormField
                label="页脚版权信息"
                htmlFor="login-copyright"
                hint="最多 120 字，留空则隐藏。"
                error={!copyrightValid ? '版权信息不能超过 120 个字符或包含控制字符。' : undefined}
              >
                <Input
                  id="login-copyright"
                  value={draft.copyright}
                  aria-invalid={!copyrightValid}
                  placeholder="例如 © AuroraOps"
                  onChange={(event) => patch({ copyright: event.target.value })}
                />
              </FormField>
            </fieldset>

            {mutation.error && <Failed error={mutation.error} />}
            {notice && (
              <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
                {notice}
              </AlertBanner>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="submit" kind="primary" disabled={!changed || mutation.isPending}>
                {mutation.isPending ? '正在保存…' : '保存登录外观'}
              </Button>
              <Button
                disabled={mutation.isPending}
                onClick={() => patch(config.defaultLoginAppearance)}
              >
                恢复默认值
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card aria-label="登录界面预览">
        <CardHeader className="border-b border-border-seam">
          <div>
            <CardTitle>实时预览</CardTitle>
            <CardDescription>预览当前选择的登录页版式与版权效果</CardDescription>
          </div>
          <Badge pill tone="neutral">
            仅登录页
          </Badge>
        </CardHeader>
        <CardContent className="pt-4">
          <LoginFrame appearance={cleaned} brand={brand} preview>
            <div className="space-y-2.5">
              <div>
                <h3 className="text-xs font-semibold text-foreground">登录工作区</h3>
                <p className="text-[10px] text-subtle-foreground">输入您的账号凭据</p>
              </div>
              <div className="space-y-2" aria-hidden="true">
                <div className="h-6 rounded border border-border bg-card" />
                <div className="h-6 rounded border border-border bg-card" />
                <div className="h-6 rounded bg-primary" />
              </div>
            </div>
          </LoginFrame>
        </CardContent>
      </Card>
    </div>
  );
}

export function LoginAppearanceSettingsPage() {
  const access = useAccess();
  const { session } = useSession();
  const allowed = access.isSuper && access.can('/settings/appearance', 'POST');
  return (
    <Panel
      title="登录外观"
      subtitle="选择登录页版式并自定义页脚版权信息，浅色与深色模式自动适配。"
    >
      {allowed && session ? <LoadedSettings token={session.token} /> : <Unavailable />}
    </Panel>
  );
}

function LoadedSettings({ token }: { token: string }) {
  const query = config.useLoginAppearanceQuery();
  return query.error ? (
    <Failed error={query.error} retry={() => void query.refetch()} />
  ) : query.data ? (
    <LoginAppearanceEditor value={query.data} token={token} />
  ) : (
    <Card>
      <PendingRows label="正在读取登录外观" />
    </Card>
  );
}
