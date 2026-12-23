import AnsiToHtml from 'ansi-to-html';
import { highlight, type LanguageName } from 'sugar-high';
import { lang } from 'sugar-high/lang';
import { cn } from '../../../components/bb/utils';
import type { Translator } from './types';

export { cn };

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const el = document.createElement('textarea');
  el.value = text;
  el.style.position = 'fixed';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  document.execCommand('copy');
  document.body.removeChild(el);
}

const EXTRA_LANGUAGE_ALIASES: Record<string, LanguageName> = {
  console: 'shell',
  shellscript: 'shell',
  h: 'c',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  less: 'css',
};

const highlightCache = new Map<string, string>();
let highlightCacheChars = 0;

export function highlightMarkdownCode({
  code,
  language,
}: {
  code: string;
  language: string | null;
}): string {
  if (code.length > 128_000) {
    return code.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
  }
  const key = language === null ? `:${code}` : `${language.length}:${language}:${code}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) return cached;
  const resolved = language === null ? undefined : (lang(language) ?? EXTRA_LANGUAGE_ALIASES[language]);
  const html = highlight(code, { lang: resolved });
  const entryChars = key.length + html.length;
  if (entryChars <= 4_000_000) {
    highlightCache.set(key, html);
    highlightCacheChars += entryChars;
    for (const [oldK, oldV] of highlightCache) {
      if (highlightCache.size <= 128 && highlightCacheChars <= 4_000_000) break;
      highlightCache.delete(oldK);
      highlightCacheChars -= oldK.length + oldV.length;
    }
  }
  return html;
}

const ansiColors: Record<number, string> = {
  0: '#27272a',
  1: '#ef4444',
  2: '#22c55e',
  3: '#eab308',
  4: '#3b82f6',
  5: '#a855f7',
  6: '#06b6d4',
  7: '#e4e4e7',
  8: '#71717a',
  9: '#f87171',
  10: '#4ade80',
  11: '#facc15',
  12: '#60a5fa',
  13: '#c084fc',
  14: '#22d3ee',
  15: '#fafafa',
};

export function renderAnsiOutput(text: string): string {
  return new AnsiToHtml({
    fg: 'var(--muted-foreground)',
    bg: 'transparent',
    colors: ansiColors,
    newline: true,
    escapeXML: true,
    stream: false,
  }).toHtml(text);
}

const ZH_DICT: Record<string, string> = {
  'common.copy': '复制',
  'code.wrap': '切换自动换行',
  'agent.thinking': '正在思考',
  'agent.thought': '已思考',
  'agent.showMore': '展开更多',
  'agent.showLess': '收起',
  'agent.copyMessage': '复制消息',
  'agent.messageActions': '更多操作',
  'agent.addToChat': '引用到输入框',
  'agent.copyMessageLink': '复制消息链接',
  'agent.forkMessage': '从此处分支对话',
  'agent.editForkMessage': '编辑并重发',
  'agent.todosDone': '已完成 {done}/{total} 项任务',
  'agent.todoBlocked': '受阻',
  'agent.todoAbandoned': '已放弃',
  'agent.contextWindowUsed': '上下文窗口已使用 {pct}%',
  'agent.estimatedContext': '上下文占用',
  'agent.usageUsed': '已用 {pct}%',
  'agent.usageLeft': '剩余 {pct}%',
  'agent.cmd.compact': '压缩上下文',
  'agent.workedFor': '耗时 {duration}',
  'agent.rowRunning': '正在执行',
  'agent.rowRan': '已执行',
  'agent.rowReading': '正在读取',
  'agent.rowRead': '已读取',
  'agent.rowWriting': '正在写入',
  'agent.rowWrote': '已写入',
  'agent.rowEditing': '正在编辑',
  'agent.rowEdited': '已编辑',
  'agent.rowListing': '正在列出',
  'agent.rowListed': '已列出',
  'agent.rowSearching': '正在搜索',
  'agent.rowSearched': '已搜索',
  'agent.rowUpdatedTodos': '更新了任务清单',
  'agent.rowAsking': '正在询问',
  'agent.rowAsked': '已询问',
  'agent.rowRunningTool': '正在调用',
  'agent.rowRanTool': '已调用',
  'agent.bundleCommand': '执行了 {count} 条命令',
  'agent.bundleRead': '读取了 {count} 个文件',
  'agent.bundleChange': '修改了 {count} 个文件',
  'agent.bundleSearch': '探索了 {count} 处目录/搜索',
  'agent.bundleGeneric': '调用了 {count} 次工具',
  'agent.approve': '允许执行',
  'agent.approveAlways': '本次执行全部允许',
  'agent.deny': '拒绝',
  'agent.approved': '已允许',
  'agent.alwaysApproved': '总是允许',
  'agent.denied': '已拒绝',
  'agent.toolArgs': '工具参数',
  'agent.alwaysAllow': '总是允许',
  'agent.submit': '提交回答',
  'agent.dismiss': '跳过',
};

export const agentT: Translator = (key, vars) => {
  let out = ZH_DICT[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
};
