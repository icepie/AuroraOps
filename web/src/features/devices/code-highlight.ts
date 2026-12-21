/* RDev / get-bb/bb syntax highlighting helper powered by sugar-high. */
import { highlight, type LanguageName } from 'sugar-high';
import { lang } from 'sugar-high/lang';

const EXTRA_LANGUAGE_ALIASES: Record<string, LanguageName> = {
  console: 'shell',
  shellscript: 'shell',
  fish: 'shell',
  zsh: 'shell',
  bash: 'shell',
  sh: 'shell',
  env: 'shell',
  conf: 'shell',
  ini: 'shell',
  service: 'shell',
  h: 'c',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  cc: 'cpp',
  less: 'css',
  scss: 'css',
  yml: 'yaml',
  mjs: 'javascript',
  cjs: 'javascript',
  mts: 'typescript',
  cts: 'typescript',
  mod: 'go',
  sum: 'go',
};

const EXTENSION_LABEL: Record<string, string> = {
  go: 'Go',
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  rs: 'Rust',
  sh: 'Shell',
  bash: 'Bash',
  zsh: 'Zsh',
  fish: 'Fish',
  yaml: 'YAML',
  yml: 'YAML',
  json: 'JSON',
  toml: 'TOML',
  sql: 'SQL',
  css: 'CSS',
  scss: 'SCSS',
  html: 'HTML',
  htm: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  md: 'Markdown',
  markdown: 'Markdown',
  c: 'C',
  h: 'C Header',
  cpp: 'C++',
  hpp: 'C++ Header',
  java: 'Java',
  kt: 'Kotlin',
  rb: 'Ruby',
  php: 'PHP',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  conf: 'Config',
  ini: 'INI',
  service: 'Systemd',
  txt: 'Plain Text',
  log: 'Log',
};

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
};

const HIGHLIGHT_CACHE_MAX_ENTRIES = 128;
const HIGHLIGHT_CACHE_MAX_CHARS = 4_000_000;
const HIGHLIGHT_MAX_CODE_LENGTH = 160_000;

const highlightCache = new Map<string, string>();
let highlightCacheChars = 0;

export function detectFileExt(filename: string): string {
  const base = filename.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1) : '';
}

export function detectLanguageLabel(filename: string): string {
  const ext = detectFileExt(filename);
  return EXTENSION_LABEL[ext] ?? (ext ? ext.toUpperCase() : 'Text');
}

export function detectImageMime(filename: string): string | null {
  const ext = detectFileExt(filename);
  return IMAGE_MIME[ext] ?? null;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

export function highlightSourceCode(code: string, filename: string): string {
  if (code.length > HIGHLIGHT_MAX_CODE_LENGTH) {
    return escapeHtml(code)
      .split('\n')
      .map((line) => `<span class="sh__line">${line || ' '}</span>`)
      .join('\n');
  }
  const ext = detectFileExt(filename);
  const key = `${ext}:${code}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) {
    highlightCache.delete(key);
    highlightCache.set(key, cached);
    return cached;
  }
  let html: string;
  try {
    const resolved = ext ? (lang(ext) ?? EXTRA_LANGUAGE_ALIASES[ext]) : undefined;
    html = highlight(code, { lang: resolved });
  } catch {
    html = escapeHtml(code);
  }
  const entryChars = key.length + html.length;
  if (entryChars <= HIGHLIGHT_CACHE_MAX_CHARS) {
    highlightCache.set(key, html);
    highlightCacheChars += entryChars;
    for (const [oldestKey, oldestHtml] of highlightCache) {
      if (
        highlightCache.size <= HIGHLIGHT_CACHE_MAX_ENTRIES &&
        highlightCacheChars <= HIGHLIGHT_CACHE_MAX_CHARS
      ) {
        break;
      }
      highlightCache.delete(oldestKey);
      highlightCacheChars -= oldestKey.length + oldestHtml.length;
    }
  }
  return html;
}
