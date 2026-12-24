/* Extension-based file icon resolution for right-panel file surfaces (tab
 * strip, preview header). Adapted from rdev's file-visuals.ts to AuroraOps'
 * icon names: markdown in a reports/ directory → chart, markdown → file,
 * html → appWindow, everything else → fileEdit. */
import type { IconName } from '../../../components/ui';

function fileName(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? path.slice(i + 1) || path : path;
}

function fileExtension(path: string): string {
  const name = fileName(path);
  const dotIndex = name.lastIndexOf('.');
  return dotIndex <= 0 ? '' : name.slice(dotIndex + 1).toLowerCase();
}

function hasPathDirectorySegment(path: string, segment: string): boolean {
  return path
    .toLowerCase()
    .split(/[\\/]/)
    .slice(0, -1)
    .includes(segment);
}

export function resolveFileIconName(path: string): IconName {
  const extension = fileExtension(path);
  const inReports = hasPathDirectorySegment(path, 'reports');
  const isMarkdown = extension === 'md' || extension === 'markdown';
  const isHtml = extension === 'html' || extension === 'htm';

  if (inReports && (isMarkdown || isHtml)) return 'chart';
  if (isMarkdown) return 'file';
  if (isHtml) return 'appWindow';
  return 'fileEdit';
}
