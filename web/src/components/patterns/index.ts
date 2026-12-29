/* Barrel export for reusable admin page layout & CRUD pattern components. */
export {
  DeliveryTargets,
  ServerFilePickerDialog,
  appendTargets,
  loadDeliveryDevices,
  useDeliveryDevices,
  type DeliveryTargetsProps,
  type ServerFileEntry,
  type ServerFilePickerDialogProps,
  type ServerStorageInfo,
} from './delivery';
export { ConfirmDialog, type ConfirmDialogProps } from './ConfirmDialog';
export { Drawer, type DrawerProps } from './Drawer';
export {
  DetailField,
  DetailSection,
  EntityDetailDrawer,
  type EntityDetailDrawerProps,
  type EntityDrawerTabItem,
} from './EntityDetailDrawer';
export { Failed, Unavailable, apiErrorMessage, useExpired } from './QueryFeedback';
export {
  DEVICE_DRAG_MIME,
  DeviceDepartmentFilter,
  DeviceRail,
  departmentChoices,
  useDeviceDepartments,
  useDeviceRailGroups,
  type DeviceRailItem,
  type DeviceRailProps,
} from './device-rail';
export {
  AdminDialog,
  FormActions,
  FormDialog,
  areDraftsDifferent,
  type FormActionsProps,
  type FormDialogProps,
} from './FormDialog';
export { IconPicker, type IconPickerProps } from './IconPicker';
export {
  DataTable,
  XLSX_MIME_TYPE,
  buildCsvContent,
  buildXlsxArrayBuffer,
  buildXlsxBlob,
  buildXlsxSheetData,
  describeExportScope,
  downloadCsvFile,
  downloadXlsxFile,
  normalizeXlsxFileName,
  resolveExportColumns,
  resolveExportRows,
  sanitizeXlsxSheetName,
  type CsvExportColumn,
  type DataTableColumn,
  type DataTableColumnMeta,
  type DataTableDensity,
  type DataTableEmptyConfig,
  type DataTableExportTreeScope,
  type DataTablePaginationConfig,
  type DataTableProps,
  type ExportScopeLabelOptions,
  type XlsxBuildOptions,
  type XlsxExportColumn,
} from './DataTable';
export {
  FilterBar,
  FilterDropdown,
  SearchField,
  type FilterOption,
  type SearchFieldProps,
} from './FilterBar';
export { FormField, type FormFieldProps } from './FormField';
export {
  PageContent,
  PageHeader,
  PageSection,
  PageShell,
  PageToolbar,
  type PageContentProps,
  type PageHeaderProps,
  type PageSectionProps,
} from './PageLayout';
export { PaginationBar, type PaginationBarProps } from './PaginationBar';
export { ScopeFilterSidebar, type ScopeFilterSidebarProps } from './ScopeFilterSidebar';
export {
  DEFAULT_DEVICE_FILTER_VALUE,
  DeviceFilterToolbar,
  DeviceScopeTreePanel,
  ONLINE_FILTER_LABELS,
  PLATFORM_FILTER_LABELS,
  filterScopeTree,
  findScopeLabel,
  toDepartmentTree,
  toLocationTree,
  useDeviceScopeFilter,
  type ActiveFilterChip,
  type DeviceFilterFeatures,
  type DeviceFilterToolbarProps,
  type DeviceFilterValue,
  type DeviceOnlineFilter,
  type DevicePlatformFilter,
  type ScopeTab,
  type ScopeTreeNode,
  type DeviceScopeTreePanelProps,
  type UseDeviceScopeFilterOptions,
} from './device-filter';
export { SingleSelect, type SingleSelectOption, type SingleSelectProps } from './SingleSelect';
export { PreviewDrawer, type PreviewDrawerProps, type PreviewDrawerMode } from './PreviewDrawer';
export {
  CompactKpiCard,
  DeviceQuickActions,
  DistributionBarCard,
  DualMeterVisual,
  EqualizerVisual,
  FloatingBatchBar,
  PaneHeader,
  SparklineVisual,
  SplitWorkspace,
  WorkspaceContextSwitcher,
  type CompactKpiCardProps,
  type DeviceQuickActionsProps,
  type DistributionBarCardProps,
  type DistributionSegment,
  type DualMeterItem,
  type FloatingBatchBarProps,
  type PaneHeaderProps,
  type SplitWorkspaceProps,
  type WorkspaceContextLink,
  type WorkspaceContextSwitcherProps,
} from './console';
