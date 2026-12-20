/* Barrel export for reusable admin page layout & CRUD pattern components. */
export { ConfirmDialog, type ConfirmDialogProps } from './ConfirmDialog';
export {
  DataTable,
  buildCsvContent,
  downloadCsvFile,
  type CsvExportColumn,
  type DataTableColumn,
  type DataTableColumnMeta,
  type DataTableDensity,
  type DataTableEmptyConfig,
  type DataTablePaginationConfig,
  type DataTableProps,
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
export { SingleSelect, type SingleSelectOption, type SingleSelectProps } from './SingleSelect';
