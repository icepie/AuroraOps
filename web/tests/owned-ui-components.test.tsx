import fs from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ApplicationPicker,
  AppToastContent,
  DEFAULT_TOAST_DURATION,
  FilePicker,
  OptionPicker,
  Toaster,
  TooltipProvider,
  createToastStore,
  filterApplicationOptions,
  formatFileBytes,
  isFileAccepted,
  isImeComposing,
  isNonImeKey,
  nextApplicationOptionIndex,
  type ApplicationOption,
} from '../src/components/ui';
import { BrandingSettingsPage } from '../src/features/settings/branding-settings-page';
import { brandDefaults, brandingKey } from '../src/features/settings/branding';
import { DraftEditor } from '../src/features/releases/release-admin-page';
import { AccessProvider } from '../src/state/access';
import { buildAccess } from '../src/state/access-model';

vi.mock('../src/state/session', () => ({
  useSession: () => ({
    session: { id: 1, username: 'admin', token: 'fixture-token', expires: Math.floor(Date.now() / 1000) + 3600 },
    invalidate: vi.fn(),
  }),
}));

const webRoot = path.resolve(import.meta.dirname, '..');

describe('App-owned Toast runtime and accessible markup', () => {
  it('manages toast queue, durations, in-place updates, maxVisible, and dismiss/autoClose callbacks', () => {
    let now = 1000;
    const store = createToastStore({ maxVisible: 2, now: () => (now += 10) });
    const onDismiss = vi.fn();
    const onAutoClose = vi.fn();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const loadingId = store.loading('正在上传安装包…', { id: 'upload-1' });
    expect(store.getToasts()).toHaveLength(1);
    expect(store.getToasts()[0]).toMatchObject({
      id: loadingId,
      tone: 'loading',
      duration: Number.POSITIVE_INFINITY,
      dismissible: true,
    });

    // Update same ID in place from loading -> success with default duration.
    store.success('上传完成', { id: 'upload-1', description: '已生成版本草稿', onAutoClose });
    expect(store.getToasts()).toHaveLength(1);
    expect(store.getToasts()[0]).toMatchObject({
      id: 'upload-1',
      tone: 'success',
      title: '上传完成',
      duration: DEFAULT_TOAST_DURATION,
    });

    const warnId = store.warning('注意磁盘空间', { onDismiss });
    const errId = store.error('保存失败');
    // maxVisible = 2 evicts the oldest ('upload-1')
    expect(store.getToasts().map((t) => t.id)).toEqual([warnId, errId]);

    store.dismiss(warnId, 'manual');
    expect(onDismiss).toHaveBeenCalledWith(warnId);
    expect(store.getToasts().map((t) => t.id)).toEqual([errId]);

    store.dismiss(errId, 'auto');
    expect(store.getToasts()).toHaveLength(0);

    store.message('普通提示', { onAutoClose });
    store.dismiss(undefined, 'auto');
    expect(onAutoClose).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalled();

    unsubscribe();
  });

  it('renders semantic ARIA live regions, dismiss action, action buttons, and GetBB-aligned neutral toast presentation', () => {
    const store = createToastStore();
    expect(renderToStaticMarkup(<Toaster store={store} />)).toBe('');

    store.message('系统消息');
    store.warning('会话即将过期');
    store.success('品牌设置已保存', {
      description: '新图标已应用到当前实例。',
      action: { label: '查看预览', onClick: vi.fn() },
      cancel: { label: '忽略', onClick: vi.fn() },
    });
    store.error('网络请求失败', { dismissible: false });

    const html = renderToStaticMarkup(<Toaster store={store} position="top-right" />);
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="通知提示"');
    expect(html).toContain('data-bb-toaster=""');
    expect(html).toContain('data-toaster-position="top-right"');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('品牌设置已保存');
    expect(html).toContain('新图标已应用到当前实例。');
    expect(html).toContain('查看预览');
    expect(html).toContain('忽略');
    expect(html).toContain('aria-label="关闭通知"');

    // GetBB neutral card geometry: 356px desktop / full-width <=600px, rounded-md, neutral border-border, px-4 py-3
    expect(html).toContain('bb-app-toast');
    expect(html).toContain('bg-popover');
    expect(html).toContain('border-border');
    expect(html).toContain('rounded-md');
    expect(html).toContain('px-4 py-3');
    expect(html).toContain('w-[var(--width,356px)]');
    expect(html).toContain('max-[600px]:w-[calc(100vw-32px)]');
    expect(html).not.toContain('border-surface-success-border');
    expect(html).not.toContain('border-surface-warning-border');
    expect(html).not.toContain('border-surface-destructive-border');
    expect(html).not.toContain('text-success-foreground');
    expect(html).not.toContain('text-warning-text');
    expect(html).not.toContain('text-destructive-text');

    // Newest toast ('error') renders at front (index 0); 4th toast is collapsed-hidden until expanded
    const frontIdx = html.indexOf('网络请求失败');
    const secondIdx = html.indexOf('品牌设置已保存');
    expect(frontIdx).toBeGreaterThan(-1);
    expect(secondIdx).toBeGreaterThan(frontIdx);
    expect(html).toContain('data-front="true"');
    expect(html).toContain('data-front="false"');
    expect(html).toContain('data-visible="true"');
    expect(html).toContain('data-visible="false"');

    // Non-dismissible toast does not render close button and exposes loading spin motion hook
    const nonDismissibleHtml = renderToStaticMarkup(
      <AppToastContent tone="loading" title="处理中…" dismissible={false} />,
    );
    expect(nonDismissibleHtml).not.toContain('aria-label="关闭通知"');
    expect(nonDismissibleHtml).toContain('bb-toast-spin');
    expect(nonDismissibleHtml).toContain('data-motion="spin"');
    expect(nonDismissibleHtml).toContain('text-foreground');

    // Scoped toast.css aligns shadow, dark canvas surface, offsets, stacking, narrow width, and reduced motion
    const toastCss = fs.readFileSync(path.join(webRoot, 'src/components/bb/toast.css'), 'utf8');
    expect(toastCss).toContain('0px 2px 0px 0px hsl(0 0% 20% / 0.15)');
    expect(toastCss).toContain('0px 2px 0px 0px hsl(0 0% 0% / 0.3)');
    expect(toastCss).toContain('--popover: var(--canvas)');
    expect(toastCss).toContain('--offset-desktop: 32px');
    expect(toastCss).toContain('var(--bb-app-chrome-row-height, 3rem) + 16px');
    expect(toastCss).toContain('--gap: 14px');
    expect(toastCss).toContain('z-index: 120');
    expect(toastCss).toContain('@media (max-width: 600px)');
    expect(toastCss).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

describe('Accessible FilePicker primitive and page migrations', () => {
  it('keeps native file input visually hidden while preserving accept, required, reset, and inline errors', () => {
    const sample = new File(['hello'], 'aurora-client.tar.gz', { type: 'application/gzip' });
    const html = renderToStaticMarkup(
      <FilePicker
        id="pkg-file"
        name="artifact"
        accept=".tar.gz,application/gzip"
        required
        file={sample}
        error="文件名不符合规范"
        onChange={vi.fn()}
      />,
    );

    expect(html).toMatch(/<input[^>]*id="pkg-file"[^>]*type="file"/);
    expect(html).toContain('name="artifact"');
    expect(html).toContain('accept=".tar.gz,application/gzip"');
    expect(html).toContain('required=""');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('class="sr-only"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="pkg-file-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('文件名不符合规范');
    expect(html).toContain('aurora-client.tar.gz');
    expect(html).toContain('更换文件');
    expect(html).toContain('清除');

    expect(formatFileBytes(512)).toBe('512 B');
    expect(formatFileBytes(2048)).toBe('2.0 KiB');
    expect(formatFileBytes(2 * 1024 * 1024)).toBe('2.0 MiB');
    expect(isFileAccepted({ name: 'logo.png', type: 'image/png' }, 'image/png,image/jpeg')).toBe(true);
    expect(isFileAccepted({ name: 'logo.svg', type: 'image/svg+xml' }, 'image/png,image/jpeg')).toBe(false);
    expect(isFileAccepted({ name: 'pkg.tar.gz', type: '' }, '.tar.gz,.zip')).toBe(true);
    expect(isFileAccepted({ name: 'photo.webp', type: 'image/webp' }, 'image/*')).toBe(true);
  });

  it('migrates branding settings file fields to FilePicker with accept, labels, and status preserved', () => {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    query.setQueryData(brandingKey, brandDefaults);
    const access = buildAccess({ isSuper: true, permissions: ['*'] }, { list: [] });
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <QueryClientProvider client={query}>
          <AccessProvider access={access}>
            <BrandingSettingsPage />
          </AccessProvider>
        </QueryClientProvider>
      </TooltipProvider>,
    );

    expect(html).toContain('data-file-picker=""');
    expect(html).toContain('id="brand-logo"');
    expect(html).toContain('id="brand-icon"');
    expect(html).toContain('accept="image/png,image/jpeg"');
    expect(html).toContain('选择图片');
    expect(html).toContain('当前使用默认图片');
    // Every file input in the rendered page must be visually hidden (sr-only)
    const fileInputs = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    expect(fileInputs).toHaveLength(2);
    for (const input of fileInputs) {
      expect(input).toContain('class="sr-only"');
    }
  });

  it('migrates release admin DraftEditor to FilePicker (required) and BB Select without raw select/file controls', () => {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <QueryClientProvider client={query}>
          <DraftEditor token="fixture-token" cancel={vi.fn()} onSaved={vi.fn(async () => {})} />
        </QueryClientProvider>
      </TooltipProvider>,
    );

    expect(html).toContain('data-file-picker=""');
    expect(html).toContain('id="release-artifact"');
    expect(html).toContain('name="artifact"');
    expect(html).toContain('required=""');
    expect(html).toContain('选择安装包');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="操作系统"');
    expect(html).toContain('aria-label="处理器架构"');

    const fileInputs = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    expect(fileInputs).toHaveLength(1);
    expect(fileInputs[0]).toContain('class="sr-only"');
    expect(fileInputs[0]).toContain('required=""');

    // Busy / disabled states on FilePicker keep hidden input disabled and show spinner
    const busyHtml = renderToStaticMarkup(
      <FilePicker id="busy-file" busy busyText="正在检查图片…" onChange={vi.fn()} />,
    );
    expect(busyHtml).toContain('正在检查图片…');
    expect(busyHtml).toContain('disabled=""');
    expect(busyHtml).toContain('is-spinning');

    // Editing an existing release draft keeps existing filename readonly and pre-selects platform/arch
    const editHtml = renderToStaticMarkup(
      <TooltipProvider>
        <QueryClientProvider client={query}>
          <DraftEditor
            token="fixture-token"
            initial={{
              id: '01a1b2c3d4e5f601a1b2c3d4e5f6a789',
              version: '1.2.0',
              platform: 'linux',
              arch: 'arm64',
              notes: 'notes',
              filename: 'client-linux-arm64.tar.gz',
              size: 2048,
              sha256: '0'.repeat(64),
              published: false,
              publishedAt: null,
              downloadUrl: '',
            }}
            cancel={vi.fn()}
            onSaved={vi.fn(async () => {})}
          />
        </QueryClientProvider>
      </TooltipProvider>,
    );
    expect(editHtml).toContain('client-linux-arm64.tar.gz');
    expect(editHtml).toContain('Linux');
    expect(editHtml).toContain('ARM64');
    expect(editHtml).not.toContain('type="file"');
  });
});

describe('Reusable searchable ApplicationPicker (no fake data, keyboard & states)', () => {
  const realFixtures: ApplicationOption[] = [
    {
      value: 'app-edge-agent',
      label: 'Aurora Agent',
      code: 'aurora-agent',
      category: '终端代理',
      version: '2.4.0',
      description: 'Linux/Windows 运维受控端',
      keywords: ['daemon', 'client'],
    },
    {
      value: 'app-audit-collector',
      label: 'Audit Collector',
      code: 'audit-svc',
      category: '安全审计',
      version: '1.1.2',
      disabled: true,
      disabledReason: '当前架构暂不支持',
    },
    {
      value: 'app-backup-worker',
      label: 'Backup Worker',
      code: 'backup-worker',
      category: '数据备份',
      version: '3.0.1',
      badge: '稳定版',
      keywords: ['snapshot'],
    },
  ];

  it('filters and ranks real application options across label, code, category, version, description, and keywords', () => {
    expect(filterApplicationOptions(realFixtures, '')).toHaveLength(3);
    expect(filterApplicationOptions(realFixtures, 'aurora-agent').map((o) => o.value)).toEqual(['app-edge-agent']);
    expect(filterApplicationOptions(realFixtures, 'snapshot').map((o) => o.value)).toEqual(['app-backup-worker']);
    expect(filterApplicationOptions(realFixtures, '终端 2.4').map((o) => o.value)).toEqual(['app-edge-agent']);
    expect(filterApplicationOptions(realFixtures, 'nonexistent')).toEqual([]);
  });

  it('navigates keyboard indices skipping disabled options and respects IME composition', () => {
    expect(nextApplicationOptionIndex(realFixtures, 0, 'ArrowDown')).toBe(2); // skips disabled index 1
    expect(nextApplicationOptionIndex(realFixtures, 2, 'ArrowUp')).toBe(0); // skips disabled index 1
    expect(nextApplicationOptionIndex(realFixtures, 2, 'Home')).toBe(0);
    expect(nextApplicationOptionIndex(realFixtures, 0, 'End')).toBe(2);
    expect(nextApplicationOptionIndex(realFixtures, -1, 'ArrowDown')).toBe(0);
    expect(nextApplicationOptionIndex(realFixtures, -1, 'ArrowUp')).toBe(2);
    expect(nextApplicationOptionIndex([{ value: 'x', label: 'X', disabled: true }], -1, 'ArrowDown')).toBe(-1);

    expect(isImeComposing({ key: 'Enter', isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeComposing({ key: 'Process', isComposing: false, keyCode: 229 })).toBe(true);
    expect(isNonImeKey({ key: 'Enter', isComposing: true, keyCode: 13 }, 'Enter')).toBe(false);
    expect(isNonImeKey({ key: 'Enter', isComposing: false, keyCode: 13 }, 'Enter')).toBe(true);
  });

  it('never invents fake applications and renders distinct empty, loading, error, and open combobox states', () => {
    const emptyHtml = renderToStaticMarkup(
      <ApplicationPicker value={null} options={[]} defaultOpen onChange={vi.fn()} />,
    );
    expect(emptyHtml).toContain('暂无可用应用');
    expect(emptyHtml).not.toContain('role="option"');

    const loadingHtml = renderToStaticMarkup(
      <ApplicationPicker value={null} options={[]} loading defaultOpen onChange={vi.fn()} />,
    );
    expect(loadingHtml).toContain('正在加载应用列表…');
    expect(loadingHtml).toContain('role="status"');

    const errorHtml = renderToStaticMarkup(
      <ApplicationPicker value={null} options={[]} error="应用目录加载失败" onRetry={vi.fn()} defaultOpen onChange={vi.fn()} />,
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('应用目录加载失败');
    expect(errorHtml).toContain('重试');

    const openHtml = renderToStaticMarkup(
      <ApplicationPicker
        id="target-app"
        name="applicationId"
        value="app-edge-agent"
        options={realFixtures}
        allowClear
        required
        defaultOpen
        onChange={vi.fn()}
      />,
    );
    expect(openHtml).toContain('role="combobox"');
    expect(openHtml).toContain('aria-haspopup="listbox"');
    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain('aria-required="true"');
    expect(openHtml).toContain('role="searchbox"');
    expect(openHtml).toContain('role="listbox"');
    expect(openHtml).toContain('aria-selected="true"');
    expect(openHtml).toContain('aria-disabled="true"');
    expect(openHtml).toContain('当前架构暂不支持');
    expect(openHtml).toContain('name="applicationId"');
    expect(openHtml).toContain('value="app-edge-agent"');
    expect(openHtml).toContain('aria-label="清除选择"');
  });
});

describe('Theme token coverage, attribution, and native control regression guards', () => {
  it('preserves light/dark theme tokens and get-bb MIT attribution files', () => {
    const themeCss = fs.readFileSync(path.join(webRoot, 'src/styles/theme.css'), 'utf8');
    for (const token of [
      '--popover:',
      '--popover-foreground:',
      '--border:',
      '--border-seam:',
      '--state-hover:',
      '--surface-recessed:',
      '--surface-destructive:',
      '--surface-destructive-border:',
      '--surface-warning-border:',
      '--surface-success-border:',
      '--bb-shadow-overlay:',
      '--ring:',
    ]) {
      expect(themeCss).toContain(token);
    }
    expect(themeCss).toContain(':root[data-theme="light"]');
    expect(themeCss).toContain(':root[data-theme="dark"]');

    const bbLicense = fs.readFileSync(path.join(webRoot, 'src/components/bb/LICENSE.MIT'), 'utf8');
    const publicLicense = fs.readFileSync(path.join(webRoot, 'public/third-party/get-bb-LICENSE.txt'), 'utf8');
    expect(bbLicense).toContain('Michael Yong');
    expect(publicLicense).toContain('Michael Yong');

    const toastSrc = fs.readFileSync(path.join(webRoot, 'src/components/bb/toast.tsx'), 'utf8');
    const pickerSrc = fs.readFileSync(path.join(webRoot, 'src/components/bb/application-picker.tsx'), 'utf8');
    const optionPickerSrc = fs.readFileSync(path.join(webRoot, 'src/components/bb/option-picker.tsx'), 'utf8');
    expect(toastSrc).toContain('get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f');
    expect(pickerSrc).toContain('get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f');
    expect(optionPickerSrc).toContain('get-bb/bb@feac1ee3f2bd688486932c96b30e91faefe5bd5f');

    const optionPickerHtml = renderToStaticMarkup(
      <OptionPicker
        label="发布通道"
        value="canary"
        onChange={vi.fn()}
        options={[
          { value: 'stable', label: '稳定版', description: '推荐生产环境' },
          { value: 'canary', label: '预览版', tone: 'warning', description: '包含最新特性' },
        ]}
      />,
    );
    expect(optionPickerHtml).toContain('aria-label="发布通道"');
    expect(optionPickerHtml).toContain('aria-haspopup="menu"');
    expect(optionPickerHtml).toContain('预览版');
    expect(optionPickerHtml).toContain('text-warning-text');

    const disabledOptionPickerHtml = renderToStaticMarkup(
      <OptionPicker
        label="发布通道"
        value="stable"
        disabled
        onChange={vi.fn()}
        options={[{ value: 'stable', label: '稳定版' }]}
      />,
    );
    expect(disabledOptionPickerHtml).toContain('disabled=""');
    expect(disabledOptionPickerHtml).not.toContain('aria-haspopup="menu"');
  });

  it('prevents regression to raw native file or select controls in migrated branding and release pages', () => {
    const brandingSrc = fs.readFileSync(
      path.join(webRoot, 'src/features/settings/branding-settings-page.tsx'),
      'utf8',
    );
    const releaseSrc = fs.readFileSync(
      path.join(webRoot, 'src/features/releases/release-admin-page.tsx'),
      'utf8',
    );

    expect(brandingSrc).not.toMatch(/type="file"/);
    expect(brandingSrc).not.toMatch(/<select\b/);
    expect(brandingSrc).toContain('<FilePicker');

    expect(releaseSrc).not.toMatch(/type="file"/);
    expect(releaseSrc).not.toMatch(/<select\b/);
    expect(releaseSrc).toContain('<FilePicker');
    expect(releaseSrc).toContain('<Select');
  });
});
