import { SearchField } from '../../components/patterns';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  Feedback,
  Icon,
  cn,
} from '../../components/ui';
import { SOFTWARE_CATEGORIES, type SoftwarePackage } from './SoftwareEditorDialog';

function formatPackageSize(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '纯脚本';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export interface SoftwareCatalogPanelProps {
  packages: SoftwarePackage[];
  visiblePackages: SoftwarePackage[];
  packagesPending: boolean;
  packagesError: boolean;
  packagesErrorMessage?: string;
  onRefetchPackages: () => void;
  catFilter: string;
  onCatFilterChange: (cat: string) => void;
  categoryCounts: Record<string, number>;
  pkgSearch: string;
  onPkgSearchChange: (q: string) => void;
  selectedPkgId: number;
  onSelectForDeploy: (pkg: SoftwarePackage) => void;
  onEditPackage: (pkg: SoftwarePackage) => void;
  onDeletePackage: (pkg: SoftwarePackage) => void;
  onReinspectPackage: (pkg: SoftwarePackage) => void;
  reinspectPending: boolean;
  exportSelectedIds: number[];
  onToggleExportPkg: (id: number) => void;
  onToggleSelectAllVisible: () => void;
  onClearExportSelection: () => void;
  onExportPackages: (ids: number[]) => void;
  exportPending: boolean;
  onMergePackages: (ids: number[]) => void;
  mergePending: boolean;
}

export function SoftwareCatalogPanel({
  visiblePackages,
  packagesPending,
  packagesError,
  packagesErrorMessage,
  onRefetchPackages,
  catFilter,
  onCatFilterChange,
  categoryCounts,
  pkgSearch,
  onPkgSearchChange,
  selectedPkgId,
  onSelectForDeploy,
  onEditPackage,
  onDeletePackage,
  onReinspectPackage,
  reinspectPending,
  exportSelectedIds,
  onToggleExportPkg,
  onToggleSelectAllVisible,
  onClearExportSelection,
  onExportPackages,
  exportPending,
  onMergePackages,
  mergePending,
}: SoftwareCatalogPanelProps) {
  const allVisibleChecked =
    visiblePackages.length > 0 && visiblePackages.every((p) => exportSelectedIds.includes(p.id));

  return (
    <Card className="overflow-hidden">
      <CardHeader className="space-y-3 border-b border-border-seam py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle className="text-sm">软件仓库</CardTitle>
            <span className="rounded-md bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {visiblePackages.length}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <SearchField
              value={pkgSearch}
              onChange={onPkgSearchChange}
              onClear={() => onPkgSearchChange('')}
              placeholder="搜索名称、版本或描述…"
              ariaLabel="搜索软件商店"
              className="w-52 sm:w-60"
            />
            {visiblePackages.length > 0 && (
              <Button
                kind="quiet"
                className="h-8 px-2 text-xs"
                onClick={onToggleSelectAllVisible}
              >
                {allVisibleChecked ? '取消全选' : '全选'}
              </Button>
            )}
            <Button
              kind="quiet"
              size="icon"
              aria-label="刷新软件仓库"
              onClick={onRefetchPackages}
            >
              <Icon name="refresh" size={14} />
            </Button>
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', ...SOFTWARE_CATEGORIES] as const).map((cat) => {
            const count = categoryCounts[cat] ?? 0;
            if (cat !== 'all' && count === 0) return null;
            const active = catFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => onCatFilterChange(cat)}
                className={cn(
                  'cursor-pointer rounded-full px-2.5 py-1 text-[11px] transition-colors',
                  active
                    ? 'bg-primary font-medium text-primary-foreground'
                    : 'bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground',
                )}
              >
                {cat === 'all' ? '全部软件' : cat} ({count})
              </button>
            );
          })}
        </div>

        {/* Contextual Batch Actions Bar (only visible when items are checked) */}
        {exportSelectedIds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/[0.06] px-3 py-2 text-xs">
            <span className="font-medium text-foreground">
              已勾选 {exportSelectedIds.length} 个软件包
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {exportSelectedIds.length >= 2 && (
                <Button
                  kind="secondary"
                  className="h-7 px-2.5 text-xs"
                  disabled={mergePending}
                  onClick={() => onMergePackages(exportSelectedIds)}
                >
                  <Icon name="plus" size={12} />
                  <span>合并为同一应用 ({exportSelectedIds.length})</span>
                </Button>
              )}
              <Button
                kind="secondary"
                className="h-7 px-2.5 text-xs"
                disabled={exportPending}
                onClick={() => onExportPackages(exportSelectedIds)}
              >
                <Icon name="export" size={12} />
                <span>导出配置包 ({exportSelectedIds.length})</span>
              </Button>
              <Button
                kind="quiet"
                className="h-7 px-2 text-xs"
                onClick={onClearExportSelection}
              >
                取消勾选
              </Button>
            </div>
          </div>
        )}
      </CardHeader>

      <CardContent className="p-4">
        {packagesPending ? (
          <p className="py-6 text-center text-xs text-muted-foreground">正在加载软件商店…</p>
        ) : packagesError ? (
          <Feedback
            tone="destructive"
            title="加载软件商店失败"
            retry={onRefetchPackages}
          >
            {packagesErrorMessage || '请检查网络或权限后重试'}
          </Feedback>
        ) : !visiblePackages.length ? (
          <Empty
            title="暂无匹配软件"
            text="点击右上角「新建 / 上传软件」或「导入配置包 (.aospkg)」添加软件。"
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {visiblePackages.map((pkg) => {
              const active = selectedPkgId === pkg.id;
              const checked = exportSelectedIds.includes(pkg.id);
              const subtitle =
                pkg.description && pkg.description.trim() !== pkg.name.trim()
                  ? pkg.description
                  : pkg.filename && pkg.filename !== pkg.name
                    ? pkg.filename
                    : '';
              const platformTags =
                pkg.artifacts && pkg.artifacts.length > 0
                  ? Array.from(new Set(pkg.artifacts.map((a) => `${a.platform}/${a.arch}`)))
                  : [`${pkg.platform}/${pkg.arch}`];

              return (
                <div
                  key={pkg.id}
                  onClick={() => onSelectForDeploy(pkg)}
                  className={cn(
                    'flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 transition-all',
                    active
                      ? 'border-primary bg-primary/[0.06] ring-1 ring-inset ring-primary/25 shadow-xs'
                      : 'border-border-seam bg-card hover:border-border-strong hover:bg-state-hover/50',
                  )}
                >
                  <div>
                    <div className="flex items-start gap-2.5">
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="pt-1"
                      >
                        <Checkbox
                          checked={checked}
                          aria-label={`勾选软件包 ${pkg.name}`}
                          onCheckedChange={() => onToggleExportPkg(pkg.id)}
                        />
                      </div>
                      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border-seam bg-surface-recessed">
                        {pkg.iconData ? (
                          <img src={pkg.iconData} alt={pkg.name} className="size-full object-contain p-1" />
                        ) : (
                          <Icon name="file" size={18} className="text-muted-foreground" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-foreground">{pkg.name}</span>
                          {pkg.version && (
                            <Badge pill tone="neutral" className="shrink-0">
                              v{pkg.version}
                            </Badge>
                          )}
                        </div>
                        <p
                          className="mt-0.5 truncate text-[11px] text-muted-foreground"
                          title={subtitle || pkg.filename}
                        >
                          {subtitle || pkg.filename || '纯脚本软件包'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1">
                      <Badge pill tone="neutral">{pkg.category || '其他'}</Badge>
                      {platformTags.map((pa) => (
                        <Badge key={pa} pill tone="info">{pa}</Badge>
                      ))}
                      {pkg.artifacts && pkg.artifacts.length > 1 ? (
                        <Badge pill tone="neutral">{pkg.artifacts.length} 个包</Badge>
                      ) : (
                        <Badge pill tone="neutral">{formatPackageSize(pkg.size)}</Badge>
                      )}
                      {(pkg.installScripts?.length ?? 0) > 0 && (
                        <Badge pill tone="positive">{pkg.installScripts?.length} 套脚本</Badge>
                      )}
                      {pkg.autoInstallOnEnroll && <Badge pill tone="warning">注册自装</Badge>}
                      {pkg.autoInstallOnOnline && <Badge pill tone="warning">上线自装</Badge>}
                    </div>
                  </div>

                  <div
                    className="mt-3 flex items-center justify-between gap-2 border-t border-border-seam pt-2.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="text-[11px] text-muted-foreground">
                      {active ? (
                        <span className="font-medium text-primary">已在右侧编排</span>
                      ) : (
                        '点击卡片选入下发'
                      )}
                    </span>

                    <div className="flex items-center gap-1">
                      <Button
                        kind={active ? 'secondary' : 'primary'}
                        className="h-7 px-2.5 text-xs"
                        onClick={() => onSelectForDeploy(pkg)}
                      >
                        <Icon name="download" size={12} />
                        <span>下发</span>
                      </Button>
                      <Button
                        kind="quiet"
                        className="h-7 px-2 text-xs"
                        onClick={() => onEditPackage(pkg)}
                      >
                        编辑
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            kind="quiet"
                            size="icon"
                            className="size-7"
                            aria-label={`更多操作 ${pkg.name}`}
                          >
                            <Icon name="more" size={14} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {pkg.size > 0 && (
                            <DropdownMenuItem
                              disabled={reinspectPending}
                              onSelect={() => onReinspectPackage(pkg)}
                            >
                              <Icon name="refresh" size={13} />
                              <span>重新解析包信息</span>
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => onExportPackages([pkg.id])}>
                            <Icon name="export" size={13} />
                            <span>导出配置包</span>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => onDeletePackage(pkg)}
                          >
                            <Icon name="delete" size={13} />
                            <span>删除软件</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
