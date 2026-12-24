import { describe, expect, it } from 'vitest';
import {
  buildBreadcrumbs,
  classifyEntry,
  formatModTime,
  isHiddenEntry,
  joinPath,
  sortEntries,
  type RemoteFileEntry,
} from '../src/features/devices/files/types';

describe('FilesWorkspace pure helpers', () => {
  it('builds clickable breadcrumbs for POSIX and Windows paths', () => {
    expect(buildBreadcrumbs('/home/md/Desktop', '/')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'md', path: '/home/md' },
      { label: 'Desktop', path: '/home/md/Desktop' },
    ]);

    expect(buildBreadcrumbs('/', '/')).toEqual([{ label: '/', path: '/' }]);

    expect(buildBreadcrumbs('C:\\Users\\Admin\\Logs', '\\')).toEqual([
      { label: 'C:\\', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'Admin', path: 'C:\\Users\\Admin' },
      { label: 'Logs', path: 'C:\\Users\\Admin\\Logs' },
    ]);
  });

  it('sorts directories first and supports name, size, and modTime ordering', () => {
    const entries: RemoteFileEntry[] = [
      { name: 'b.txt', path: '/b.txt', isDir: false, size: 200, modTime: '2026-01-02T10:00:00Z', mode: '-rw-r--r--' },
      { name: 'a.txt', path: '/a.txt', isDir: false, size: 500, modTime: '2026-01-03T10:00:00Z', mode: '-rw-r--r--' },
      { name: 'zeta', path: '/zeta', isDir: true, size: 0, modTime: '2026-01-01T10:00:00Z', mode: 'drwxr-xr-x' },
      { name: 'alpha', path: '/alpha', isDir: true, size: 0, modTime: '2026-01-04T10:00:00Z', mode: 'drwxr-xr-x' },
    ];

    expect(sortEntries(entries, 'name', 'asc').map((e) => e.name)).toEqual([
      'alpha',
      'zeta',
      'a.txt',
      'b.txt',
    ]);

    expect(sortEntries(entries, 'size', 'desc').map((e) => e.name)).toEqual([
      'zeta',
      'alpha',
      'a.txt',
      'b.txt',
    ]);

    expect(sortEntries(entries, 'modTime', 'desc').map((e) => e.name)).toEqual([
      'alpha',
      'zeta',
      'a.txt',
      'b.txt',
    ]);
  });

  it('classifies entries and identifies hidden dotfiles', () => {
    expect(classifyEntry({ name: 'src', isDir: true })).toBe('folder');
    expect(classifyEntry({ name: 'logo.png', isDir: false })).toBe('image');
    expect(classifyEntry({ name: 'main.go', isDir: false })).toBe('code');
    expect(classifyEntry({ name: 'config.yaml', isDir: false })).toBe('config');
    expect(classifyEntry({ name: 'deploy.sh', isDir: false })).toBe('script');
    expect(classifyEntry({ name: 'backup.tar.gz', isDir: false })).toBe('archive');
    expect(classifyEntry({ name: 'README.md', isDir: false })).toBe('markdown');
    expect(classifyEntry({ name: 'server.log', isDir: false })).toBe('log');

    expect(isHiddenEntry('.env')).toBe(true);
    expect(isHiddenEntry('.git')).toBe(true);
    expect(isHiddenEntry('..')).toBe(false);
    expect(isHiddenEntry('readme.txt')).toBe(false);
  });

  it('joins paths cleanly and formats ISO timestamps', () => {
    expect(joinPath('/home/md', 'test.txt', '/')).toBe('/home/md/test.txt');
    expect(joinPath('/', 'etc', '/')).toBe('/etc');
    expect(joinPath('C:\\', 'Windows', '\\')).toBe('C:\\Windows');
    expect(formatModTime('2026-12-24T08:15:30.123Z')).toBe('2026-12-24 08:15:30');
  });
});
