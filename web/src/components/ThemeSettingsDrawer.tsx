import { useTranslation } from 'react-i18next';
import { getCurrentLocale, setLocale, type Locale } from '../i18n';
import {
  ACCENT_PRESETS,
  LOCK_AUTO_OPTIONS,
  useWorkspace,
  type LockAutoMinutes,
  type NavLayout,
  type SidebarTone,
  type SidebarWidth,
  type Theme,
} from '../state/workspace';
import { appToast, Button, Icon, SegmentedControl, cn } from './ui';
import { Drawer, SingleSelect } from './patterns';

function LayoutThumbnail({ mode }: { mode: NavLayout }) {
  return (
    <div className="relative h-12 w-full overflow-hidden rounded-md border border-border-seam bg-background">
      {mode === 'side' && (
        <div className="flex h-full w-full">
          <div className="h-full w-4 bg-foreground/80" />
          <div className="flex flex-1 flex-col">
            <div className="h-2.5 border-b border-border-seam bg-card" />
            <div className="flex-1 bg-surface-recessed/60 p-1">
              <div className="h-full rounded-xs bg-card/90" />
            </div>
          </div>
        </div>
      )}
      {mode === 'top' && (
        <div className="flex h-full w-full flex-col">
          <div className="h-3 bg-foreground/80" />
          <div className="flex-1 bg-surface-recessed/60 p-1">
            <div className="h-full rounded-xs bg-card/90" />
          </div>
        </div>
      )}
      {mode === 'mix' && (
        <div className="flex h-full w-full flex-col">
          <div className="h-3 bg-foreground/85" />
          <div className="flex flex-1">
            <div className="h-full w-4 border-r border-border-seam bg-foreground/25" />
            <div className="flex-1 bg-surface-recessed/60 p-1">
              <div className="h-full rounded-xs bg-card/90" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SidebarToneThumbnail({ tone }: { tone: SidebarTone }) {
  return (
    <div className="flex h-10 w-full overflow-hidden rounded-md border border-border-seam bg-background">
      <div
        className={cn(
          'h-full w-5 border-r border-border-seam',
          tone === 'dark' ? 'bg-[#141821]' : 'bg-sidebar',
        )}
      />
      <div className="flex flex-1 flex-col">
        <div className="h-2.5 border-b border-border-seam bg-card" />
        <div className="flex-1 bg-surface-recessed/50" />
      </div>
    </div>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{label}</div>
        {hint && <div className="text-[11px] text-subtle-foreground">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-state={checked ? 'checked' : 'unchecked'}
        onClick={() => onChange(!checked)}
        className="ao-switch shrink-0"
      >
        <span aria-hidden="true" className="ao-switch-thumb" />
      </button>
    </div>
  );
}

export function ThemeSettingsDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation(['nav', 'common']);
  const currentLocale: Locale = i18n.language === 'en-US' ? 'en-US' : getCurrentLocale();
  const theme = useWorkspace((s) => s.theme);
  const accent = useWorkspace((s) => s.accent);
  const layout = useWorkspace((s) => s.layout);
  const sidebarTone = useWorkspace((s) => s.sidebarTone);
  const sidebarWidth = useWorkspace((s) => s.sidebarWidth);
  const showTabs = useWorkspace((s) => s.showTabs);
  const showBreadcrumbs = useWorkspace((s) => s.showBreadcrumbs);
  const compactRows = useWorkspace((s) => s.compactRows);
  const lockAutoMinutes = useWorkspace((s) => s.lockAutoMinutes);

  const setTheme = useWorkspace((s) => s.setTheme);
  const setAccent = useWorkspace((s) => s.setAccent);
  const setLayout = useWorkspace((s) => s.setLayout);
  const setSidebarTone = useWorkspace((s) => s.setSidebarTone);
  const setSidebarWidth = useWorkspace((s) => s.setSidebarWidth);
  const setShowTabs = useWorkspace((s) => s.setShowTabs);
  const setShowBreadcrumbs = useWorkspace((s) => s.setShowBreadcrumbs);
  const setCompactRows = useWorkspace((s) => s.setCompactRows);
  const setLockAutoMinutes = useWorkspace((s) => s.setLockAutoMinutes);
  const lockScreen = useWorkspace((s) => s.lockScreen);
  const resetPreferences = useWorkspace((s) => s.resetPreferences);

  const themeOptions: { value: Theme; label: string; icon: 'sun' | 'moon' | 'settings' }[] = [
    { value: 'light', label: t('nav:themeLight'), icon: 'sun' },
    { value: 'dark', label: t('nav:themeDark'), icon: 'moon' },
    { value: 'system', label: t('nav:themeSystem'), icon: 'settings' },
  ];

  const layoutOptions: { value: NavLayout; label: string }[] = [
    { value: 'side', label: t('nav:themeDrawer.layoutSide') },
    { value: 'top', label: t('nav:themeDrawer.layoutTop') },
    { value: 'mix', label: t('nav:themeDrawer.layoutMix') },
  ];

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('nav:themeDrawer.title')}
      subtitle={t('nav:themeDrawer.subtitle')}
      widthClassName="max-w-[390px]"
      footer={
        <>
          <Button
            onClick={() => {
              resetPreferences();
              appToast.success(t('common:toast.preferencesRestored'));
            }}
          >
            {t('common:actions.restoreDefault')}
          </Button>
          <Button kind="primary" onClick={() => onOpenChange(false)}>
            {t('common:actions.done')}
          </Button>
        </>
      }
    >
      <div className="space-y-6" data-theme-settings-drawer="">
        {/* 0. Language */}
        <section className="flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold text-foreground">{t('common:locale.label')}</h3>
          <SegmentedControl<Locale>
            ariaLabel={t('common:locale.label')}
            value={currentLocale}
            onChange={(next) => {
              void setLocale(next);
            }}
            options={[
              { value: 'zh-CN', label: '简体中文' },
              { value: 'en-US', label: 'English' },
            ]}
          />
        </section>

        {/* 1. Theme mode */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.themeMode')}</h3>
          <div className="grid grid-cols-3 gap-2">
            {themeOptions.map((opt) => {
              const active = theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTheme(opt.value)}
                  className={cn(
                    'flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border px-2 py-2.5 text-xs font-medium transition-colors',
                    active
                      ? 'border-primary bg-surface-selected text-foreground'
                      : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                >
                  <Icon name={opt.icon} size={16} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Accent preset */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.accentColor')}</h3>
          <div className="grid grid-cols-3 gap-2">
            {ACCENT_PRESETS.map((preset) => {
              const active = accent === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAccent(preset.id)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors',
                    active
                      ? 'border-primary bg-surface-selected text-foreground'
                      : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-white shadow-xs"
                    style={{ backgroundColor: preset.swatch }}
                  >
                    {active && <Icon name="check" size={10} />}
                  </span>
                  <span className="truncate">
                    {t(`nav:themeDrawer.accents.${preset.id}`, { defaultValue: preset.label })}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Navigation layout */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.navLayout')}</h3>
          <div className="grid grid-cols-3 gap-2">
            {layoutOptions.map((opt) => {
              const active = layout === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLayout(opt.value)}
                  className={cn(
                    'flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-2 text-xs font-medium transition-colors',
                    active
                      ? 'border-primary bg-surface-selected text-foreground'
                      : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                >
                  <LayoutThumbnail mode={opt.value} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 4. Sidebar tone & width (when sidebar is visible) */}
        {layout !== 'top' && (
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.sidebarStyle')}</h3>
            <div className="grid grid-cols-2 gap-2">
              {([
                { value: 'auto', label: t('nav:themeDrawer.sidebarAuto') },
                { value: 'dark', label: t('nav:themeDrawer.sidebarDark') },
              ] as const).map((opt) => {
                const active = sidebarTone === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSidebarTone(opt.value)}
                    className={cn(
                      'flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-2 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-surface-selected text-foreground'
                        : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                    )}
                  >
                    <SidebarToneThumbnail tone={opt.value} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-foreground">{t('nav:themeDrawer.sidebarWidth')}</span>
              <SegmentedControl<SidebarWidth>
                ariaLabel={t('nav:themeDrawer.sidebarWidth')}
                value={sidebarWidth}
                onChange={setSidebarWidth}
                options={[
                  { value: 'compact', label: t('nav:themeDrawer.widthCompact') },
                  { value: 'standard', label: t('nav:themeDrawer.widthStandard') },
                  { value: 'wide', label: t('nav:themeDrawer.widthWide') },
                ]}
              />
            </div>
          </section>
        )}

        {/* 5. Interface display switches */}
        <section className="space-y-2 border-t border-border-seam pt-4">
          <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.interfaceDisplay')}</h3>
          <div className="flex items-center justify-between gap-3 py-1">
            <span className="text-xs font-medium text-foreground">{t('nav:themeDrawer.tableDensity')}</span>
            <SegmentedControl<'standard' | 'compact'>
              ariaLabel={t('nav:toggleDensity')}
              value={compactRows ? 'compact' : 'standard'}
              onChange={(next) => setCompactRows(next === 'compact')}
              options={[
                { value: 'standard', label: t('nav:themeDrawer.densityStandard') },
                { value: 'compact', label: t('nav:themeDrawer.densityCompact') },
              ]}
            />
          </div>
          <SwitchRow
            label={t('nav:themeDrawer.showTabs')}
            hint={t('nav:themeDrawer.showTabsHint')}
            checked={showTabs}
            onChange={setShowTabs}
          />
          <SwitchRow
            label={t('nav:themeDrawer.showBreadcrumbs')}
            hint={t('nav:themeDrawer.showBreadcrumbsHint')}
            checked={showBreadcrumbs}
            onChange={setShowBreadcrumbs}
          />
        </section>

        {/* 6. HotGo Lock Screen Settings */}
        <section className="space-y-3 border-t border-border-seam pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-foreground">{t('nav:themeDrawer.securityLock')}</h3>
            <span className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              Alt + L
            </span>
          </div>
          <SingleSelect<LockAutoMinutes>
            label={t('nav:themeDrawer.autoLockLabel')}
            value={lockAutoMinutes}
            options={LOCK_AUTO_OPTIONS.map((o) => ({
              value: o.value,
              label: t(`nav:themeDrawer.lockOptions.${o.value}`, { defaultValue: o.label }),
            }))}
            hint={t('nav:themeDrawer.autoLockHint')}
            onValueChange={setLockAutoMinutes}
          />
          <Button
            className="w-full"
            onClick={() => {
              onOpenChange(false);
              lockScreen();
            }}
          >
            <Icon name="shield" size={14} />
            {t('nav:themeDrawer.lockNow')}
          </Button>
        </section>
      </div>
    </Drawer>
  );
}
