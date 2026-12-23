import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Button, Icon, appToast } from '../ui';
import { readTerminalFontFamily, readXtermTheme } from '../../features/devices/xterm-theme';

interface TerminalLogViewerProps {
  title?: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  running?: boolean;
  height?: number;
}

function buildAnsiContent(command?: string, stdout?: string, stderr?: string): string {
  const parts: string[] = [];
  if (command && command.trim()) {
    parts.push('\x1b[1;36m# 执行脚本 / Shell\x1b[0m');
    for (const line of command.trim().split('\n')) {
      parts.push(`\x1b[2;37m$ ${line}\x1b[0m`);
    }
    parts.push('\x1b[90m' + '─'.repeat(56) + '\x1b[0m');
  }
  if (stdout && stdout.trim()) {
    for (const line of stdout.split('\n')) {
      if (line.includes('✓')) {
        parts.push(`\x1b[32m${line}\x1b[0m`);
      } else if (line.includes('✗')) {
        parts.push(`\x1b[31m${line}\x1b[0m`);
      } else if (line.startsWith('[')) {
        parts.push(`\x1b[36m${line}\x1b[0m`);
      } else {
        parts.push(line);
      }
    }
  }
  if (stderr && stderr.trim()) {
    parts.push('\x1b[1;31m# stderr\x1b[0m');
    for (const line of stderr.split('\n')) {
      parts.push(`\x1b[31m${line}\x1b[0m`);
    }
  }
  if (parts.length === 0) {
    parts.push('\x1b[90m等待终端输出…\x1b[0m');
  }
  return parts.join('\r\n');
}

export function TerminalLogViewer({
  title = '执行终端日志',
  command,
  stdout,
  stderr,
  running = false,
  height = 200,
}: TerminalLogViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lastContentRef = useRef('');

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const term = new XTerm({
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: 'bar',
      convertEol: true,
      scrollback: 2000,
      fontSize: 12,
      lineHeight: 1.35,
      fontFamily: readTerminalFontFamily(),
      theme: readXtermTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      // ignore initial layout race
    }
    termRef.current = term;
    fitRef.current = fit;
    lastContentRef.current = '';

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      lastContentRef.current = '';
    };
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const next = buildAnsiContent(command, stdout, stderr);
    if (next === lastContentRef.current) return;
    if (lastContentRef.current && next.startsWith(lastContentRef.current)) {
      const delta = next.slice(lastContentRef.current.length);
      if (delta) term.write(delta);
    } else {
      term.reset();
      term.write(next);
    }
    lastContentRef.current = next;
    term.scrollToBottom();
  }, [command, stdout, stderr]);

  const copyPlain = () => {
    const raw = [command ? `# Script\n${command}` : '', stdout || '', stderr ? `# Stderr\n${stderr}` : '']
      .filter(Boolean)
      .join('\n\n');
    void navigator.clipboard?.writeText(raw);
    appToast.success('已复制终端日志');
  };

  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-border-seam bg-[#0d1117]">
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] text-neutral-300">
        <div className="flex items-center gap-2">
          <Icon name="terminal" size={12} className="text-emerald-400" />
          <span className="font-mono font-medium">{title}</span>
          {running && (
            <span className="inline-flex items-center gap-1 text-sky-400">
              <span className="size-1.5 animate-pulse rounded-full bg-sky-400" />
              实时输出
            </span>
          )}
        </div>
        <Button kind="quiet" className="h-6 px-2 text-[11px] text-neutral-300 hover:text-white" onClick={copyPlain}>
          <Icon name="copy" size={11} />
          <span>复制</span>
        </Button>
      </div>
      <div ref={hostRef} style={{ height }} className="w-full px-2 py-1.5" />
    </div>
  );
}
