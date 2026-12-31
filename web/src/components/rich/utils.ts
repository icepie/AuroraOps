import AnsiToHtml from 'ansi-to-html';
import { highlight, type LanguageName } from 'sugar-high';
import { lang } from 'sugar-high/lang';
import { cn } from '../bb/utils';

export { cn };

export type RichTranslator = (key: string, params?: Record<string, string | number>) => string;
export type Translator = RichTranslator;

const RICH_ZH_DICT: Record<string, string> = {
  'agent.copyFileContents': '复制文件内容',
  'agent.copyPath': '复制路径 {label}',
  'agent.fileActions': '文件操作',
  'agent.fileViewMode': '文件显示方式',
  'agent.imageClose': '关闭图片预览',
  'agent.imageLoadFailed': '无法显示这张图片，请尝试重新加载。',
  'agent.imageNext': '下一张图片',
  'agent.imagePrevious': '上一张图片',
  'agent.imageRetry': '重新加载图片',
  'agent.toggleWrap': '切换换行',
  'agent.videoPlaybackFailed':
    '视频无法播放。请检查设备连接、更新设备客户端，并使用浏览器支持的视频格式，然后刷新重试。',
  'code.wrap': '切换自动换行',
  'common.copied': '已复制',
  'common.copy': '复制',
  'files.mediaFailed': '媒体加载失败',
  'files.pdfFallback': '在新标签页打开 PDF',
};

export function defaultRichT(key: string, params?: Record<string, string | number>): string {
  const tpl = RICH_ZH_DICT[key] ?? key;
  if (!params) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`,
  );
}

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
  0: 'var(--ansi-0)',
  1: 'var(--ansi-1)',
  2: 'var(--ansi-2)',
  3: 'var(--ansi-3)',
  4: 'var(--ansi-4)',
  5: 'var(--ansi-5)',
  6: 'var(--ansi-6)',
  7: 'var(--ansi-7)',
  8: 'var(--ansi-8)',
  9: 'var(--ansi-9)',
  10: 'var(--ansi-10)',
  11: 'var(--ansi-11)',
  12: 'var(--ansi-12)',
  13: 'var(--ansi-13)',
  14: 'var(--ansi-14)',
  15: 'var(--ansi-15)',
};

export function renderAnsiOutput(text: string): string {
  return new AnsiToHtml({
    fg: 'var(--foreground)',
    bg: 'transparent',
    colors: ansiColors,
    newline: true,
    escapeXML: true,
    stream: false,
  }).toHtml(text);
}
