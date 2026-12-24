/* Shared types and pure helpers for the remote FilesWorkspace module. */
import { detectFileExt, detectImageMime } from '../code-highlight';

export interface RemoteFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  mode: string;
}

export interface ListResp {
  path: string;
  parent: string;
  entries: RemoteFileEntry[];
}

export interface ReadResp {
  path: string;
  name: string;
  size: number;
  isText: boolean;
  modTime: string;
  data: string;
}

export interface OpenFileTab {
  path: string;
  name: string;
  size: number;
  isText: boolean;
  modTime: string;
  rawBase64: string;
  content: string;
  savedContent: string;
  imageMime: string | null;
}

export type FilePaneMode = 'source' | 'edit';
export type FileSortField = 'name' | 'size' | 'modTime';
export type FileSortDir = 'asc' | 'desc';

export interface UploadProgressState {
  total: number;
  completed: number;
  currentName: string;
}

export interface BreadcrumbSegment {
  label: string;
  path: string;
}

export type FileCategory =
  | 'folder'
  | 'image'
  | 'code'
  | 'config'
  | 'markdown'
  | 'archive'
  | 'script'
  | 'log'
  | 'generic';

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'go', 'rs', 'py', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'swift', 'vue', 'svelte',
  'html', 'htm', 'css', 'scss', 'less', 'sql',
]);

const CONFIG_EXTS = new Set([
  'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml',
  'properties', 'service', 'dockerfile', 'makefile', 'lock',
]);

const SCRIPT_EXTS = new Set(['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'deb', 'rpm']);
const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx', 'rst']);
const LOG_EXTS = new Set(['log', 'out', 'err', 'txt']);

export function classifyEntry(entry: Pick<RemoteFileEntry, 'name' | 'isDir'>): FileCategory {
  if (entry.isDir) return 'folder';
  if (detectImageMime(entry.name)) return 'image';
  const ext = detectFileExt(entry.name);
  if (CODE_EXTS.has(ext)) return 'code';
  if (CONFIG_EXTS.has(ext)) return 'config';
  if (SCRIPT_EXTS.has(ext)) return 'script';
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (LOG_EXTS.has(ext)) return 'log';
  return 'generic';
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

export function joinPath(base: string, name: string, sep: string): string {
  if (!base) return name;
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

/**
 * Split a POSIX or Windows path into clickable breadcrumb segments.
 * Examples:
 *  - `/home/md/Desktop` -> [{label:'/', path:'/'}, {label:'home', path:'/home'}, ...]
 *  - `C:\Users\Admin`   -> [{label:'C:\\', path:'C:\\'}, {label:'Users', path:'C:\\Users'}, ...]
 */
export function buildBreadcrumbs(path: string, sep: string): BreadcrumbSegment[] {
  const trimmed = path.trim();
  if (!trimmed) return [];

  // Windows drive letter path (e.g. C:\Users\Admin or C:/Users/Admin)
  const winDrive = /^([A-Za-z]:)[\\/]?(.*)$/.exec(trimmed);
  if (winDrive) {
    const driveRoot = `${winDrive[1]}${sep}`;
    const rest = winDrive[2] ? winDrive[2].split(/[\\/]+/).filter(Boolean) : [];
    const segs: BreadcrumbSegment[] = [{ label: driveRoot, path: driveRoot }];
    let acc = winDrive[1];
    for (const part of rest) {
      acc = `${acc}${sep}${part}`;
      segs.push({ label: part, path: acc });
    }
    return segs;
  }

  // POSIX absolute path
  if (trimmed.startsWith('/')) {
    const parts = trimmed.split('/').filter(Boolean);
    const segs: BreadcrumbSegment[] = [{ label: '/', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc = `${acc}/${part}`;
      segs.push({ label: part, path: acc });
    }
    return segs;
  }

  // Fallback relative path
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  const segs: BreadcrumbSegment[] = [];
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}${sep}${part}` : part;
    segs.push({ label: part, path: acc });
  }
  return segs;
}

export function isHiddenEntry(name: string): boolean {
  return name.startsWith('.') && name !== '.' && name !== '..';
}

export function sortEntries(
  entries: RemoteFileEntry[],
  field: FileSortField,
  dir: FileSortDir,
): RemoteFileEntry[] {
  const mul = dir === 'asc' ? 1 : -1;
  return entries.slice().sort((a, b) => {
    // Directories always come first
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (field === 'size') {
      const diff = a.size - b.size;
      if (diff !== 0) return diff * mul;
    } else if (field === 'modTime') {
      const cmp = a.modTime.localeCompare(b.modTime);
      if (cmp !== 0) return cmp * mul;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * mul;
  });
}

export function formatModTime(raw: string): string {
  if (!raw) return '—';
  const cleaned = raw.replace('T', ' ').replace(/\.\d+Z?$/, '').replace('Z', '');
  return cleaned;
}
