import { Icon, type IconName } from '../../../components/ui';

const TOOL_ICON_NAMES: Record<string, IconName> = {
  canvas: 'appWindow',
  app_window: 'appWindow',
  shell: 'terminal',
  exec_command: 'terminal',
  batch_exec_command: 'terminal',
  read_file: 'fileEmpty',
  write_file: 'fileEdit',
  edit: 'fileEdit',
  edit_file: 'fileEdit',
  grep: 'search',
  glob: 'folderOpen',
  list_dir: 'folderOpen',
  list_files: 'folderOpen',
  list_devices: 'server',
  device_telemetry: 'activity',
  todo_write: 'rows',
  ask: 'helpCircle',
  web_fetch: 'globe',
  web_search: 'search',
  cua: 'appWindow',
  cua_call: 'appWindow',
  cua_list_tools: 'appWindow',
};

export function ToolIcon({
  name,
  className,
}: {
  name?: string;
  className?: string;
}) {
  const safe = typeof name === 'string' ? name : '';
  const key = safe.startsWith('cua_') ? 'cua_call' : safe;
  return <Icon name={TOOL_ICON_NAMES[key] ?? 'toolbox'} className={className} />;
}
