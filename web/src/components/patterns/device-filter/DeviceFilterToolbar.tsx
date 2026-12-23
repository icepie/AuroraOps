/* Unified top device filter toolbar with active filter chips & one-click reset. */
import type { ReactNode } from 'react';
import { Button, Icon, cn } from '../../ui';
import { FilterBar, FilterDropdown, SearchField } from '../FilterBar';
import {
  ONLINE_FILTER_LABELS,
  PLATFORM_FILTER_LABELS,
  type ActiveFilterChip,
  type DeviceFilterFeatures,
  type DeviceFilterValue,
  type DeviceOnlineFilter,
  type DevicePlatformFilter,
} from './types';

export interface DeviceFilterToolbarProps {
  value: DeviceFilterValue;
  onChange: (patch: Partial<DeviceFilterValue>) => void;
  onReset: () => void;
  activeChips?: ActiveFilterChip[];
  features?: DeviceFilterFeatures;
  searchPlaceholder?: string;
  hasScopeCapability?: boolean;
  hasScopeSelection?: boolean;
  treeOpen?: boolean;
  onToggleTree?: () => void;
  extraSlot?: ReactNode;
  className?: string;
}

const ONLINE_OPTIONS = (Object.keys(ONLINE_FILTER_LABELS) as DeviceOnlineFilter[]).map((k) => ({
  value: k,
  label: ONLINE_FILTER_LABELS[k],
}));

const PLATFORM_OPTIONS = (Object.keys(PLATFORM_FILTER_LABELS) as DevicePlatformFilter[]).map(
  (k) => ({
    value: k,
    label: PLATFORM_FILTER_LABELS[k],
  }),
);

export function DeviceFilterToolbar({
  value,
  onChange,
  onReset,
  activeChips = [],
  features = { scopeToggle: true, keyword: true },
  searchPlaceholder = '搜索设备名、IP、序列号…',
  hasScopeCapability = false,
  hasScopeSelection = false,
  treeOpen = true,
  onToggleTree,
  extraSlot,
  className,
}: DeviceFilterToolbarProps) {
  return (
    <div className={cn('space-y-2', className)} data-device-filter-toolbar="">
      <FilterBar className="flex-wrap items-center gap-2">
        {features.scopeToggle && hasScopeCapability && onToggleTree && (
          <Button
            kind={hasScopeSelection && !treeOpen ? 'secondary' : 'quiet'}
            size="standard"
            aria-label={treeOpen ? '收起位置与部门树' : '展开位置与部门树'}
            aria-expanded={treeOpen}
            onClick={onToggleTree}
            className="gap-1.5"
          >
            <Icon name={treeOpen ? 'left' : 'rows'} size={13} />
            <span>范围树</span>
            {hasScopeSelection && !treeOpen && (
              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
            )}
          </Button>
        )}

        {features.keyword && (
          <SearchField
            value={value.keyword}
            onChange={(next) => onChange({ keyword: next })}
            placeholder={searchPlaceholder}
            className="min-w-[200px] flex-1 sm:max-w-xs"
          />
        )}

        {features.online && (
          <FilterDropdown
            label="在线状态"
            value={value.online}
            options={ONLINE_OPTIONS}
            onSelect={(next) => onChange({ online: next as DeviceOnlineFilter })}
          />
        )}

        {features.platform && (
          <FilterDropdown
            label="操作系统"
            value={value.platform}
            options={PLATFORM_OPTIONS}
            onSelect={(next) => onChange({ platform: next as DevicePlatformFilter })}
          />
        )}

        {extraSlot}
      </FilterBar>

      {activeChips.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5 text-xs"
          data-device-filter-chips=""
        >
          <span className="text-muted-foreground">已选筛选:</span>
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border-seam bg-background px-2.5 py-0.5 text-[11px] text-foreground transition-colors hover:bg-state-hover"
            >
              <span>{chip.label}</span>
              <Icon name="close" size={10} />
            </button>
          ))}
          <button
            type="button"
            onClick={onReset}
            className="ml-1 cursor-pointer text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            清空筛选
          </button>
        </div>
      )}
    </div>
  );
}
