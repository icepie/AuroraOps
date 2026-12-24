/* Remote directory browser for the right panel: pick a file on the selected
 * device to open in a preview tab. Adapted from rdev's remote-path-browser.tsx;
 * the directory data comes from AuroraOps' existing /opsDevice/files APIs. */
import { useEffect, useRef, useState } from 'react';
import { createApiClient } from '../../../api/client';
import { Button, Feedback, Icon, Input, PanelLoadingSkeleton } from '../../../components/ui';
import { useSession } from '../../../state/session';
import { cn } from './compat';

interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

interface DirListing {
  path: string;
  parent: string;
  entries: DirEntry[];
}

const request = () => createApiClient(window.location.href);

export function RemotePathBrowser({
  deviceId,
  online = true,
  onPickFile,
}: {
  deviceId: number | null;
  online?: boolean;
  onPickFile: (path: string) => void;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const [current, setCurrent] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [pathInput, setPathInput] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const seqRef = useRef(0);

  const navigate = (path: string) => {
    if (!token || !deviceId) return;
    const seq = ++seqRef.current;
    setStatus('loading');
    setError('');
    request()<DirListing>('/opsDevice/files/list', {
      token,
      query: { id: String(deviceId), path },
    })
      .then((res) => {
        if (seq !== seqRef.current) return;
        setCurrent(res.path);
        setParent(res.parent || '');
        setEntries(Array.isArray(res.entries) ? res.entries : []);
        setPathInput(res.path);
        setStatus('ready');
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : '读取远程目录失败');
        setStatus('error');
      });
  };

  useEffect(() => {
    if (!token || !deviceId) {
      setStatus('error');
      setError('暂无可用设备');
      return;
    }
    let cancelled = false;
    const seq = ++seqRef.current;
    setStatus('loading');
    request()<{ home: string }>('/opsDevice/files/home', {
      token,
      query: { id: String(deviceId) },
    })
      .then((res) => {
        if (cancelled || seqRef.current !== seq) return;
        navigate(res.home || '/');
      })
      .catch((err) => {
        if (cancelled || seqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : '读取远程目录失败');
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, deviceId]);

  const sorted = [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          kind="quiet"
          size="icon"
          aria-label="上级目录"
          title="上级目录"
          disabled={!parent || status === 'loading' || !online}
          onClick={() => parent && navigate(parent)}
        >
          <Icon name="arrowUp" size={14} />
        </Button>
        <Input
          value={pathInput}
          aria-label="远程路径"
          placeholder="输入远程绝对路径"
          className="h-8 min-w-0 flex-1 font-mono text-xs"
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && pathInput.trim()) {
              e.preventDefault();
              navigate(pathInput.trim());
            }
          }}
        />
        <Button
          kind="secondary"
          className="h-8 shrink-0 px-2.5 text-xs"
          disabled={!pathInput.trim() || status === 'loading' || !online}
          onClick={() => navigate(pathInput.trim())}
        >
          前往
        </Button>
      </div>
      <div className="text-2xs truncate text-muted-foreground" title={current}>
        当前目录：<span className="font-mono">{current || '—'}</span>
      </div>

      <div className="min-h-0 max-h-[55vh] flex-1 overflow-y-auto rounded-lg border border-border bg-card">
        {!online ? (
          <div className="p-4">
            <Feedback title="设备离线">设备当前离线，无法浏览远程文件。</Feedback>
          </div>
        ) : status === 'loading' ? (
          <PanelLoadingSkeleton compact label="正在读取远程目录…" />
        ) : status === 'error' ? (
          <div className="p-4">
            <Feedback title="读取远程目录失败">{error}</Feedback>
          </div>
        ) : sorted.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">空目录</div>
        ) : (
          <ul role="listbox" aria-label="远程文件列表" className="py-1">
            {sorted.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    if (entry.isDir) navigate(entry.path);
                    else onPickFile(entry.path);
                  }}
                  className={cn(
                    'flex min-h-8 w-full cursor-pointer items-center gap-2 px-3 text-left text-xs transition-colors hover:bg-state-hover',
                    entry.isDir ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon
                    name={entry.isDir ? 'folder' : 'file'}
                    className={cn('size-3.5 shrink-0', entry.isDir && 'text-timeline-accent')}
                  />
                  <span className="min-w-0 flex-1 truncate" title={entry.path}>
                    {entry.name}
                  </span>
                  {entry.isDir && (
                    <Icon name="chevronRight" className="size-3 shrink-0 text-subtle-foreground" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
