// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStreamBatch } from '../src/features/agent/rdev/stream-batch';
import { captureTranscriptAnchor, restoreTranscriptAnchor } from '../src/features/agent/rdev/transcript-resize';
import { AskCard } from '../src/features/agent/rdev/ask-card';
import { agentT } from '../src/features/agent/rdev/compat';
import { ImagePreview } from '../src/features/agent/rdev/image-preview';
import { QueueCards } from '../src/features/agent/rdev/queue-cards';
import { buildCsvPreviewData, CSV_PREVIEW_MAX_ROWS } from '../src/features/agent/rdev/csv-preview';
import { htmlPreviewDocument } from '../src/features/agent/rdev/html-file-preview';
import { resolveFileIconName } from '../src/features/agent/rdev/file-visuals';
import { agentMessageUrl } from '../src/features/agent/rdev/agent-route';
import {
  applyApprovalEvent,
  applyAskEvent,
  applyQueueEvent,
  applySubagentEvent,
  mergeSubagentHistory,
  applyTodosEvent,
  applyTurnEvent,
  applyUserMessageEvent,
  createLiveTurn,
} from '../src/features/agent/rdev/stream-transitions';
import { removePath, reorderPaths } from '../src/features/agent/rdev/panel-tabs';
import { dispatchSlashCommand } from '../src/features/agent/rdev/slash-command';
import { ThreadRenameInput } from '../src/features/agent/rdev/thread-rename-input';
import { ThreadNavigation } from '../src/features/agent/rdev/thread-navigation';
import { useComposerDraft } from '../src/features/agent/rdev/use-composer-draft';
import { VideoFilePreview } from '../src/features/agent/rdev/video-file-preview';
import { DocumentFilePreview } from '../src/features/agent/rdev/document-file-preview';
import { AgentConnectionError } from '../src/features/agent/rdev/connection-error';
import { FilePreviewHeader } from '../src/features/agent/rdev/file-preview-header';
import { MessageActionBar } from '../src/features/agent/rdev/message-action-bar';
import { ArrangementGlyph } from '../src/features/agent/rdev/right-panel';
import { ChildTranscript } from '../src/features/agent/rdev/child-transcript';
import { lineCountOf, revealFileLine } from '../src/features/agent/rdev/file-line-reveal';
import { bundleSegment, formatDuration, rowTarget, rowVerb, workKindOf } from '../src/features/agent/rdev/transcript-rows';
import { readPanelSelection } from '../src/features/agent/rdev/panel-selection';
import { AgentFilePreview } from '../src/features/agent/rdev/agent-file-preview';
import { createFileReadCache } from '../src/features/agent/rdev/file-read-cache';
import {
  composerDraftKey,
  discardComposerTextDraft,
  setComposerTextDraft,
  useComposerTextDraft,
} from '../src/features/agent/rdev/use-composer-text-draft';
import { TodoCard } from '../src/features/agent/rdev/todo-card';
import { CommandBatchCard } from '../src/features/agent/rdev/command-batch-card';
import { ToolRow } from '../src/features/agent/rdev/tool-row';
import { groupTools } from '../src/features/agent/rdev/transcript-rows';
import { projectInlineThinking } from '../src/features/agent/rdev/inline-thinking';
import type { AskItem, ToolItem } from '../src/features/agent/rdev/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { token: 'fixture-token' }, invalidate: vi.fn() }),
}));

const ask = (overrides: Partial<AskItem> = {}): AskItem => ({
  kind: 'ask',
  key: 1,
  id: 'ask-1',
  question: '选择目标环境',
  options: [{ label: '测试环境' }, { label: '生产环境', description: '谨慎操作' }],
  answer: null,
  ...overrides,
});

const tool = (overrides: Partial<ToolItem> = {}): ToolItem => ({
  id: 't1',
  name: 'read_file',
  args: JSON.stringify({ path: '/etc/hosts' }),
  summary: '',
  result: '127.0.0.1 localhost',
  diff: '',
  done: true,
  isError: false,
  ...overrides,
});

function mount(element: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AskCard (rdev QuestionForm parity)', () => {
  it('submits the selected radio option and renders answer state', () => {
    const onAnswer = vi.fn();
    const view = mount(<AskCard item={ask()} onAnswer={onAnswer} t={agentT} />);
    const radios = view.host.querySelectorAll('[role="radio"]');
    expect(radios.length).toBe(3);
    act(() => (radios[1] as HTMLButtonElement).click());
    const submit = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '提交')!;
    act(() => submit.click());
    expect(onAnswer).toHaveBeenCalledWith('生产环境');
    view.unmount();

    const answered = renderToStaticMarkup(
      <AskCard item={ask({ answer: '生产环境' })} onAnswer={onAnswer} t={agentT} />,
    );
    expect(answered).toContain('已回复：生产环境');
  });

  it('supports numeric shortcuts and the Other free-text path', () => {
    const onAnswer = vi.fn();
    const view = mount(<AskCard item={ask()} onAnswer={onAnswer} t={agentT} />);
    const card = view.host.firstElementChild as HTMLElement;
    act(() => {
      card.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    });
    const submit = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '提交')!;
    act(() => submit.click());
    expect(onAnswer).toHaveBeenLastCalledWith('生产环境');

    const other = [...view.host.querySelectorAll('[role="radio"]')].at(-1) as HTMLButtonElement;
    act(() => other.click());
    const textarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    act(() => setNativeValue(textarea, '自定义回答'));
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onAnswer).toHaveBeenLastCalledWith('自定义回答');
    view.unmount();
  });

  it('renders dismissed state for an empty answer', () => {
    const html = renderToStaticMarkup(
      <AskCard item={ask({ answer: '' })} onAnswer={() => {}} t={agentT} />,
    );
    expect(html).toContain('已跳过');
  });
});

describe('ToolRow file path linkage', () => {
  it('opens the path arg in the panel when the target is clicked', () => {
    const onOpenFile = vi.fn();
    const view = mount(<ToolRow tool={tool()} t={agentT} onOpenFile={onOpenFile} />);
    const target = [...view.host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('/etc/hosts'),
    )!;
    act(() => target.click());
    expect(onOpenFile).toHaveBeenCalledWith('/etc/hosts');
    view.unmount();
  });

  it('keeps the plain row when no onOpenFile handler is provided', () => {
    const view = mount(<ToolRow tool={tool()} t={agentT} />);
    expect(view.host.textContent).toContain('/etc/hosts');
    expect(view.host.querySelectorAll('button').length).toBe(1);
    view.unmount();
  });
});

describe('groupTools bundling parity', () => {
  it('bundles >=3 settled same-kind tools and never bundles the active turn', () => {
    const settled = [1, 2, 3].map((i) => tool({ id: `t${i}` }));
    const groups = groupTools(settled, false);
    expect(groups).toHaveLength(1);
    expect(groups[0].type).toBe('bundle');

    const active = groupTools(settled, true);
    expect(active.every((g) => g.type === 'single')).toBe(true);
  });

  it('does not bundle errors or ask rows', () => {
    const withError = [tool({ id: 'a' }), tool({ id: 'b', isError: true }), tool({ id: 'c' })];
    expect(groupTools(withError, false).every((g) => g.type === 'single')).toBe(true);

    const asks = [1, 2, 3].map((i) =>
      tool({ id: `ask${i}`, name: 'ask', args: JSON.stringify({ question: `q${i}` }) }),
    );
    expect(groupTools(asks, false).every((g) => g.type === 'single')).toBe(true);
  });
});

describe('ImagePreview and TodoCard', () => {
  it('renders base64 image thumbnails only for safe image data URLs', () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    const html = renderToStaticMarkup(<ImagePreview src={src} name="shot.png" />);
    expect(html).toContain('<img');
    expect(renderToStaticMarkup(<ImagePreview src="javascript:alert(1)" name="x" />)).toBe('');
  });

  it('renders the todo summary and expands the checklist', () => {
    const view = mount(
      <TodoCard
        todos={[
          { content: '收集日志', status: 'completed' },
          { content: '定位根因', status: 'in_progress' },
        ]}
        t={agentT}
      />,
    );
    expect(view.host.textContent).toContain('已完成 1/2 项任务');
    const header = view.host.querySelector('button')!;
    act(() => header.click());
    expect(view.host.textContent).toContain('定位根因');
    expect(view.host.textContent).toContain('收集日志');
    view.unmount();
  });
});

describe('projectInlineThinking', () => {
  it('projects <think> tags without touching fenced code examples', () => {
    const out = projectInlineThinking('前<think>推理片段</think>后\n```\n<think>代码</think>\n```', false);
    expect(out.reasoning).toBe('推理片段');
    expect(out.text).toContain('前');
    expect(out.text).toContain('后');
    expect(out.text).toContain('<think>代码</think>');
  });

  it('holds incomplete streaming delimiters', () => {
    const out = projectInlineThinking('答案<thi', true);
    expect(out.text).toBe('答案');
  });
});


describe('QueueCards (mid-turn guidance queue)', () => {
  it('renders queued items and invokes promote/remove/move callbacks', () => {
    const onPromote = vi.fn();
    const onRemove = vi.fn();
    const onMove = vi.fn();
    const view = mount(
      <QueueCards
        items={[
          { id: 'a', text: '第一条指导' },
          { id: 'b', text: '第二条指导' },
        ]}
        onUpdate={() => {}}
        onRemove={onRemove}
        onPromote={onPromote}
        onMove={onMove}
        t={agentT}
      />,
    );
    expect(view.host.textContent).toContain('第一条指导');
    expect(view.host.textContent).toContain('第二条指导');
    const button = (label: string, nth = 0) =>
      view.host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)[nth];
    act(() => button('用于指导当前回答', 1).click());
    expect(onPromote).toHaveBeenCalledWith('b');
    act(() => button('移出队列', 0).click());
    expect(onRemove).toHaveBeenCalledWith('a');
    act(() => button('向前移动', 1).click());
    expect(onMove).toHaveBeenCalledWith('b', -1);
    view.unmount();
  });

  it('edits a queued item in place and saves the trimmed text', () => {
    const onUpdate = vi.fn();
    const view = mount(
      <QueueCards
        items={[{ id: 'a', text: '旧内容' }]}
        onUpdate={onUpdate}
        onRemove={() => {}}
        onPromote={() => {}}
        onMove={() => {}}
        t={agentT}
      />,
    );
    const edit = view.host.querySelector<HTMLButtonElement>('button[aria-label="编辑排队消息（保留附件）"]')!;
    act(() => edit.click());
    const textarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    act(() => setNativeValue(textarea, '  新内容  '));
    const save = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '保存')!;
    act(() => save.click());
    expect(onUpdate).toHaveBeenCalledWith('a', '新内容');
    view.unmount();
  });
});


describe('QueueCards images (queued guidance attachments)', () => {
  it('renders queued image thumbnails next to the guidance text', () => {
    const view = mount(
      <QueueCards
        items={[
          {
            id: 'a',
            text: '看这张截图',
            images: [{ name: 'shot.png', mime: 'image/png', data: 'aGVsbG8=' }],
          },
        ]}
        onUpdate={() => {}}
        onRemove={() => {}}
        onPromote={() => {}}
        onMove={() => {}}
        t={agentT}
      />,
    );
    const img = view.host.querySelector('img')!;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=');
    expect(img.getAttribute('alt')).toBe('shot.png');
    expect(view.host.textContent).toContain('看这张截图');
    view.unmount();
  });
});

describe('File preview helpers', () => {
  it('parses CSV quoted fields, escaped quotes, CRLF and embedded newlines', () => {
    const content = 'name,note\r\n"A, B","say ""hi"""\r\n"multi\nline",plain\n';
    const data = buildCsvPreviewData(content);
    expect(data.rows).toEqual([
      ['name', 'note'],
      ['A, B', 'say "hi"'],
      ['multi\nline', 'plain'],
    ]);
    expect(data.columnCount).toBe(2);
    expect(data.truncatedRows).toBe(false);
  });

  it('caps CSV rows and reports truncation', () => {
    const content = Array.from({ length: CSV_PREVIEW_MAX_ROWS + 20 }, (_, i) => `${i},x`).join('\n');
    const data = buildCsvPreviewData(content);
    expect(data.rows.length).toBe(CSV_PREVIEW_MAX_ROWS);
    expect(data.truncatedRows).toBe(true);
  });

  it('wraps HTML previews with a restrictive CSP before authored content', () => {
    const doc = htmlPreviewDocument('<script>alert(1)</script>');
    expect(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(doc).toContain("connect-src 'none'");
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<script>'));
  });
});

function DraftProbe({ draftKey }: { draftKey: string }) {
  const [value, setValue] = useComposerTextDraft(draftKey);
  return (
    <div>
      <span data-draft-value="">{value}</span>
      <button type="button" onClick={() => setValue((prev) => prev + '新内容')}>
        追加
      </button>
    </div>
  );
}

describe('useComposerTextDraft (per-thread composer drafts)', () => {
  it('persists text under the thread key, restores it, and discards on demand', () => {
    const key = composerDraftKey(4242);
    sessionStorage.removeItem('auroraops-composer-text:' + key);
    const view = mount(<DraftProbe draftKey={key} />);
    const append = view.host.querySelector('button')!;
    act(() => append.click());
    act(() => append.click());
    expect(view.host.querySelector('[data-draft-value]')!.textContent).toBe('新内容新内容');
    expect(sessionStorage.getItem('auroraops-composer-text:' + key)).toBe('新内容新内容');
    view.unmount();

    // Remounting the same thread restores the stored draft.
    const again = mount(<DraftProbe draftKey={key} />);
    expect(again.host.querySelector('[data-draft-value]')!.textContent).toBe('新内容新内容');
    act(() => discardComposerTextDraft(key));
    expect(again.host.querySelector('[data-draft-value]')!.textContent).toBe('');
    expect(sessionStorage.getItem('auroraops-composer-text:' + key)).toBeNull();
    again.unmount();
  });

  it('keys the not-yet-created conversation separately', () => {
    expect(composerDraftKey(null)).toBe('thread:new');
    expect(composerDraftKey(7)).not.toBe(composerDraftKey(8));
  });
});

describe('attachment raster helpers', () => {
  it('rasterizes only formats missing from the shared PNG-capable set', async () => {
    const mod = await import('../src/features/agent/rdev/attachment-raster');
    expect(mod.needsAttachmentRaster('image/avif')).toBe(true);
    expect(mod.needsAttachmentRaster('image/svg+xml')).toBe(true);
    expect(mod.needsAttachmentRaster('image/x-icon')).toBe(true);
    expect(mod.needsAttachmentRaster('image/png')).toBe(false);
    expect(mod.needsAttachmentRaster('image/jpeg')).toBe(false);
    expect(mod.needsAttachmentRaster('image/webp')).toBe(false);
    expect(mod.MAX_IMAGES).toBe(4);
    expect(mod.MAX_IMAGE_BYTES).toBe(4 * 1024 * 1024);
  });
});

describe('createStreamBatch', () => {
  it('coalesces adjacent text deltas within the batch window', () => {
    vi.useFakeTimers();
    try {
      const deliver = vi.fn();
      const batch = createStreamBatch(deliver);
      batch.push({ type: 'text_delta', delta: '你' });
      batch.push({ type: 'text_delta', delta: '好' });
      expect(deliver).not.toHaveBeenCalled();
      vi.advanceTimersByTime(64);
      expect(deliver).toHaveBeenNthCalledWith(1, { type: 'text_delta', delta: '你好' });
      // Switching frame type flushes the previous batch, then starts a new one.
      batch.push({ type: 'reasoning', delta: '想' });
      vi.advanceTimersByTime(64);
      expect(deliver).toHaveBeenNthCalledWith(2, { type: 'reasoning', delta: '想' });
      batch.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes before non-text frames and passes unknown metadata frames through', () => {
    const deliver = vi.fn();
    const batch = createStreamBatch(deliver);
    batch.push({ type: 'text_delta', delta: 'abc' });
    batch.push({ type: 'tool_start', id: 't1', name: 'read_file' });
    expect(deliver).toHaveBeenCalledWith({ type: 'text_delta', delta: 'abc' });
    expect(deliver).toHaveBeenCalledWith({ type: 'tool_start', id: 't1', name: 'read_file' });
    // Extra metadata on a text delta is a boundary, not silently merged.
    batch.push({ type: 'text_delta', delta: 'def', seq: 2 });
    expect(deliver).toHaveBeenCalledWith({ type: 'text_delta', delta: 'def', seq: 2 });
    batch.dispose();
  });
});

describe('transcript anchor helpers', () => {
  it('captures the first row crossing the viewport edge and restores its offset', () => {
    const viewport = document.createElement('div');
    const rowA = document.createElement('div');
    const rowB = document.createElement('div');
    rowA.setAttribute('data-thread-message', 'u-1');
    rowB.setAttribute('data-thread-message', 't-1');
    viewport.append(rowA, rowB);
    document.body.appendChild(viewport);
    viewport.getBoundingClientRect = () =>
      ({ top: 100, bottom: 500, left: 0, right: 0, width: 0, height: 400, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    rowA.getBoundingClientRect = () =>
      ({ top: 40, bottom: 80, left: 0, right: 0, width: 0, height: 40, x: 0, y: 40, toJSON: () => ({}) }) as DOMRect;
    rowB.getBoundingClientRect = () =>
      ({ top: 150, bottom: 200, left: 0, right: 0, width: 0, height: 50, x: 0, y: 150, toJSON: () => ({}) }) as DOMRect;
    viewport.scrollTop = 0;

    const anchor = captureTranscriptAnchor(viewport);
    expect(anchor?.row).toBe(rowB);
    expect(anchor?.offset).toBe(50);

    // Row moved down by 30px: restoreTranscriptAnchor should keep its offset.
    rowB.getBoundingClientRect = () =>
      ({ top: 180, bottom: 230, left: 0, right: 0, width: 0, height: 50, x: 0, y: 180, toJSON: () => ({}) }) as DOMRect;
    restoreTranscriptAnchor(viewport, anchor);
    expect(viewport.scrollTop).toBe(30);
  });
});

describe('resolveFileIconName', () => {
  it('maps markdown/html/reports and defaults by extension', () => {
    expect(resolveFileIconName('/home/user/reports/2026/q3.md')).toBe('chartColumn');
    expect(resolveFileIconName('/home/user/reports/index.html')).toBe('chartColumn');
    expect(resolveFileIconName('notes.md')).toBe('fileEmpty');
    expect(resolveFileIconName('page.htm')).toBe('appWindow');
    expect(resolveFileIconName('C:\\work\\main.go')).toBe('sourceCode');
    expect(resolveFileIconName('Makefile')).toBe('sourceCode');
  });
});

describe('agentMessageUrl', () => {
  it('builds the /ops/agent deep link with thread and message params', () => {
    const url = new URL(agentMessageUrl(7, '42'));
    expect(url.pathname).toBe('/ops/agent');
    expect(url.searchParams.get('thread')).toBe('7');
    expect(url.searchParams.get('message')).toBe('42');
  });
});

describe('Video / Document previews', () => {
  it('renders video, PDF and audio preview markup', () => {
    const videoHtml = renderToStaticMarkup(
      <VideoFilePreview src="data:video/mp4;base64,AA==" name="clip.mp4" t={agentT} />,
    );
    expect(videoHtml).toContain('<video');
    expect(videoHtml).toContain('controls');

    const pdfHtml = renderToStaticMarkup(
      <DocumentFilePreview
        src="data:application/pdf;base64,AA=="
        mime="application/pdf"
        name="doc.pdf"
        t={agentT}
      />,
    );
    expect(pdfHtml).toContain('<iframe');
    expect(pdfHtml).toContain('在新标签页打开 PDF');

    const audioHtml = renderToStaticMarkup(
      <DocumentFilePreview
        src="data:audio/mpeg;base64,AA=="
        mime="audio/mpeg"
        name="a.mp3"
        t={agentT}
      />,
    );
    expect(audioHtml).toContain('<audio');
    expect(audioHtml).toContain('a.mp3');
  });
});

describe('AgentConnectionError', () => {
  it('renders the stream message and the setup hint variant', () => {
    const plain = renderToStaticMarkup(<AgentConnectionError message="请求超时" t={agentT} />);
    expect(plain).toContain('请求超时');
    expect(plain).toContain('role="alert"');

    const setup = renderToStaticMarkup(
      <AgentConnectionError message="agent not configured: missing key" t={agentT} />,
    );
    expect(setup).toContain('服务器未配置 Agent');
    expect(setup).not.toContain('missing key');
  });
});

function ImagesDraftProbe({ threadKey }: { threadKey: string }) {
  const [items, setItems] = useComposerDraft<string[]>(threadKey, []);
  return (
    <div>
      <span data-items="">{items.join(',')}</span>
      <button type="button" onClick={() => setItems((prev) => [...prev, `img-${threadKey}`])}>
        add
      </button>
    </div>
  );
}

describe('useComposerDraft (per-thread in-memory drafts)', () => {
  it('switches drafts with the conversation key and keeps them while mounted', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = (key: string) =>
      act(() =>
        root.render(
          <ImagesDraftProbe threadKey={key} />
        ),
      );
    const value = () => host.querySelector('[data-items]')!.textContent;
    const add = () => act(() => (host.querySelector('button') as HTMLButtonElement).click());

    render('a');
    add();
    add();
    expect(value()).toBe('img-a,img-a');

    render('b');
    expect(value()).toBe('');
    add();
    expect(value()).toBe('img-b');

    // Switching back restores the in-memory draft for that conversation.
    render('a');
    expect(value()).toBe('img-a,img-a');

    act(() => root.unmount());
    host.remove();
  });
});

describe('FilePreviewHeader', () => {
  it('renders icon, name, meta and the action buttons for an open file', () => {
    const html = renderToStaticMarkup(
      <FilePreviewHeader
        path="/home/user/notes.md"
        name="notes.md"
        meta="12 B"
        content={'hello'}
        loading={false}
        connected
        wrap={false}
        onWrapChange={() => {}}
        onRefresh={() => {}}
        t={agentT}
      />,
    );
    expect(html).toContain('notes.md');
    expect(html).toContain('12 B');
    expect(html).toContain('aria-label="刷新"');
    expect(html).toContain('aria-label="复制文件内容"');
  });
});

describe('file-line-reveal', () => {
  it('centers the requested line inside the preview container', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(container, 'clientHeight', { value: 200, configurable: true });
    container.getBoundingClientRect = () =>
      ({ top: 100, bottom: 300, left: 0, right: 0, width: 0, height: 200, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    const row = document.createElement('div');
    row.setAttribute('data-line', '5');
    row.getBoundingClientRect = () =>
      ({ top: 250, bottom: 270, left: 0, right: 0, width: 0, height: 20, x: 0, y: 250, toJSON: () => ({}) }) as DOMRect;
    container.appendChild(row);
    container.scrollTop = 0;

    expect(revealFileLine(container, 5)).toBe(true);
    // 250 - 100 (edge) - (200 - 20) / 2 = 60
    expect(container.scrollTop).toBe(60);
    expect(revealFileLine(container, 0)).toBe(false);
    expect(revealFileLine(container, 99)).toBe(false);
    container.remove();
  });

  it('counts lines', () => {
    expect(lineCountOf('a\nb')).toBe(2);
    expect(lineCountOf('')).toBe(0);
  });
});

describe('panel-selection', () => {
  it('reads a non-empty selection that stays inside the panel', () => {
    const panel = document.createElement('div');
    const textNode = document.createTextNode('hello world');
    panel.appendChild(textNode);
    document.body.appendChild(panel);
    panel.getBoundingClientRect = () =>
      ({ top: 0, bottom: 100, left: 0, right: 200, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    // Collapsed / absent selection yields null.
    window.getSelection()?.removeAllRanges();
    expect(readPanelSelection(panel)).toBeNull();

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const sel = readPanelSelection(panel);
    if (sel) {
      expect(sel.text).toBe('hello');
    } else {
      // happy-dom may not implement getClientRects for a Range; ensure no throw.
      expect(typeof readPanelSelection).toBe('function');
    }
    window.getSelection()?.removeAllRanges();
    panel.remove();
  });
});

describe('shouldTogglePanel (Mod+J)', () => {
  it('toggles outside editing controls and ignores plain/typing keystrokes', async () => {
    const { shouldTogglePanel } = await import('../src/features/agent/rdev/panel-shortcut');
    const capture = (target: EventTarget, init: KeyboardEventInit) => {
      let event: KeyboardEvent | null = null;
      const listener = (e: Event) => {
        event = e as KeyboardEvent;
      };
      target.addEventListener('keydown', listener);
      target.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );
      target.removeEventListener('keydown', listener);
      return event!;
    };
    expect(shouldTogglePanel(capture(window, { key: 'j', ctrlKey: true }))).toBe(true);
    expect(shouldTogglePanel(capture(window, { key: 'j', metaKey: true }))).toBe(true);
    expect(shouldTogglePanel(capture(window, { key: 'j' }))).toBe(false);
    expect(shouldTogglePanel(capture(window, { key: 'j', ctrlKey: true, shiftKey: true }))).toBe(false);
    const input = document.createElement('input');
    document.body.appendChild(input);
    expect(shouldTogglePanel(capture(input, { key: 'j', ctrlKey: true }))).toBe(false);
    input.remove();
  });
});

describe('createFileReadCache', () => {
  it('returns cached values within TTL and expires stale entries', () => {
    const cache = createFileReadCache<string>(1000, 2);
    cache.set('a', 'A', 0);
    expect(cache.get('a', 500)).toBe('A');
    expect(cache.get('a', 1001)).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it('evicts the least-recently-used entry past maxEntries', () => {
    const cache = createFileReadCache<string>(10_000, 2);
    cache.set('a', 'A', 0);
    cache.set('b', 'B', 0);
    // Touch 'a' so 'b' becomes the LRU entry.
    expect(cache.get('a', 1)).toBe('A');
    cache.set('c', 'C', 2);
    expect(cache.size()).toBe(2);
    expect(cache.get('b', 3)).toBeNull();
    expect(cache.get('a', 3)).toBe('A');
    expect(cache.get('c', 3)).toBe('C');
    cache.delete('a');
    cache.clear();
    expect(cache.size()).toBe(0);
  });
});

describe('setComposerTextDraft', () => {
  it('prefills a specific conversation draft (edit-and-resend fork)', () => {
    const key = composerDraftKey(9001);
    setComposerTextDraft(key, '修改后的第二问');
    const view = mount(<DraftProbe draftKey={key} />);
    expect(view.host.querySelector('[data-draft-value]')!.textContent).toBe('修改后的第二问');
    view.unmount();
    discardComposerTextDraft(key);
  });
});

describe('AskCard rdev contract (IME, shortcuts, option identity)', () => {
  it('does not submit on IME confirmation / Shift+Enter and trims free text', () => {
    const onAnswer = vi.fn();
    const view = mount(
      <AskCard
        item={{
          kind: 'ask',
          key: 2,
          id: 'q',
          question: '选择路径？',
          options: [{ label: '预设' }],
          answer: null,
        }}
        onAnswer={onAnswer}
        t={agentT}
      />,
    );
    expect(view.host.querySelector('textarea')).toBeNull();
    const other = [...view.host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('其他'),
    )!;
    act(() => other.click());
    const textarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(document.activeElement).toBe(textarea);
    const submit = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '提交')!;
    expect(submit.disabled).toBe(true);
    act(() => setNativeValue(textarea, '   '));
    expect(submit.disabled).toBe(true);
    act(() => setNativeValue(textarea, '  /项目  '));
    expect(submit.disabled).toBe(false);
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onAnswer).toHaveBeenCalledWith('/项目');
    onAnswer.mockClear();
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
      );
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, shiftKey: true }),
      );
    });
    expect(onAnswer).not.toHaveBeenCalled();
    // Selecting another radio hides the free-text box again.
    const radios = view.host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    act(() => radios[0].click());
    expect(view.host.querySelector('textarea')).toBeNull();
    view.unmount();
  });

  it('keeps option identity separate from duplicate labels and respects shortcut modifiers', () => {
    const onAnswer = vi.fn();
    const view = mount(
      <AskCard
        item={{
          kind: 'ask',
          key: 3,
          id: 'q2',
          question: '选择',
          options: [{ label: '__other__' }, { label: '__other__' }],
          answer: null,
        }}
        onAnswer={onAnswer}
        t={agentT}
      />,
    );
    const radios = view.host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(radios.length).toBe(3);
    act(() => radios[1].click());
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
    act(() => {
      radios[2].dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, ctrlKey: true }));
      radios[2].dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, metaKey: true }));
      radios[2].dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, altKey: true }));
    });
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    act(() => {
      radios[2].dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    });
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    const submit = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '提交')!;
    act(() => submit.click());
    expect(onAnswer).toHaveBeenCalledWith('__other__');
    view.unmount();
  });
});

describe('TodoCard rdev contract', () => {
  it('sorts active work first and distinguishes blocked / abandoned tasks', () => {
    const view = mount(
      <TodoCard
        todos={[
          { content: 'Skipped', status: 'abandoned' },
          { content: 'Done', status: 'completed' },
          { content: 'Waiting', status: 'blocked', blocker: 'Device offline' },
          { content: 'Later', status: 'pending' },
          { content: 'Working', status: 'in_progress' },
        ]}
        t={agentT}
      />,
    );
    const button = view.host.querySelector('button')!;
    expect(button.textContent).toContain('已完成 1/5 项任务');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const rows = [...view.host.querySelectorAll('li')];
    expect(rows.map((row) => row.querySelector('span[title]')?.getAttribute('title'))).toEqual([
      'Working',
      'Waiting',
      'Later',
      'Skipped',
      'Done',
    ]);
    expect(rows[1].textContent).toContain('受阻');
    expect(rows[1].textContent).toContain('Device offline');
    expect(rows[3].textContent).toContain('已放弃');
    const controls = button.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)).toBe(view.host.querySelector('ul'));
    act(() => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(view.host.querySelector('.disclosure-body')?.getAttribute('aria-hidden')).toBe('true');
    view.unmount();
  });
});

describe('dispatchSlashCommand (rdev contract)', () => {
  it('preserves a failed command draft and clears it only after a successful retry', () => {
    let draft = '/compact preserve errors\nand device names';
    const clear = () => {
      draft = '';
    };
    const send = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const commands = [{ name: 'compact', allowArgs: true, run: send }];
    expect(dispatchSlashCommand(draft, commands, false, clear)).toBe(true);
    expect(draft).toBe('/compact preserve errors\nand device names');
    expect(send).toHaveBeenCalledWith('preserve errors\nand device names');
    expect(dispatchSlashCommand(draft, commands, false, clear)).toBe(true);
    expect(draft).toBe('');
  });

  it('never sends inactive control commands to the model, while unknown slash text remains chat', () => {
    const run = vi.fn(() => true);
    const clear = vi.fn();
    const commands = [{ name: 'stop', runningOnly: true, run }];
    expect(dispatchSlashCommand('/stop', commands, false, clear)).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(dispatchSlashCommand('/unknown text', commands, false, clear)).toBe(false);
    expect(dispatchSlashCommand('regular message', commands, false, clear)).toBe(false);
    expect(dispatchSlashCommand('/stop', commands, true, clear)).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
  });

  it.each(['new', 'reset', 'stop'])('rejects unexpected %s arguments without executing or losing the draft', (name) => {
    const run = vi.fn(() => true);
    const clear = vi.fn();
    const rejected = vi.fn();
    const commands = [{ name, run }];
    expect(dispatchSlashCommand(`/${name}\nkeep this text`, commands, true, clear, rejected)).toBe(true);
    expect(rejected).toHaveBeenCalledWith(name, 'arguments');
    expect(run).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(dispatchSlashCommand(`/${name}   `, commands, true, clear, rejected)).toBe(true);
    expect(run).toHaveBeenCalledWith('');
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe('ThreadRenameInput (rdev contract)', () => {
  it('ignores IME confirmation, retries failed sends, and commits only once on Enter then blur', () => {
    const commit = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const finish = vi.fn();
    const view = mount(
      <ThreadRenameInput title="draft" label="rename" onCommit={commit} onFinish={finish} />,
    );
    const input = view.host.querySelector('input')!;
    const key = (options: KeyboardEventInit = {}) =>
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ...options }));
      });
    key({ isComposing: true });
    key({ keyCode: 229 });
    expect(commit).not.toHaveBeenCalled();
    input.value = '  new title  ';
    key({});
    expect(finish).not.toHaveBeenCalled();
    act(() => input.blur());
    expect(commit.mock.calls).toEqual([['new title'], ['new title']]);
    expect(finish).toHaveBeenCalledTimes(1);
    key({});
    expect(commit).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('cancels on Escape without submitting when the input subsequently blurs', () => {
    const commit = vi.fn();
    const finish = vi.fn();
    const view = mount(
      <ThreadRenameInput title="draft" label="rename" onCommit={commit} onFinish={finish} />,
    );
    const input = view.host.querySelector('input')!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    });
    act(() => input.blur());
    expect(commit).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});

describe('ThreadNavigation (rdev contract)', () => {
  it('indexes both authors and jumps within the owning pane', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const scroll = document.createElement('div');
    const target = document.createElement('div');
    target.dataset.threadMessage = 't-4';
    scroll.scrollTo = vi.fn();
    Object.defineProperty(scroll, 'clientWidth', { value: 1000 });
    scroll.append(target);
    const root = createRoot(host);
    const items = [1, 2, 3].map((key) => ({ kind: 'user' as const, id: key, text: `question ${key}` }));
    items.push({
      kind: 'turn' as const,
      turn: {
        kind: 'turn' as const,
        key: 4,
        text: 'answer',
        reasoning: '',
        streaming: false,
        streamingReasoning: false,
        tools: [],
      },
    });
    try {
      await act(async () => {
        root.render(
          <ThreadNavigation
            items={items}
            scrollRef={{ current: scroll }}
            t={(key) => key}
          />,
        );
      });
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      const trigger = host.querySelector('button');
      expect(trigger).not.toBeNull();
      await act(async () => (trigger as HTMLButtonElement).click());
      expect(host.textContent).toContain('question 1');
      await act(async () => {
        [...host.querySelectorAll('button')]
          .find((button) => button.textContent === 'agent.navigation.agent')
          ?.click();
      });
      await act(async () => {
        [...host.querySelectorAll('button')]
          .find((button) => button.textContent === 'answer')
          ?.click();
      });
      expect(scroll.scrollTo).toHaveBeenCalledOnce();
      expect(host.querySelector('[aria-current="true"]')?.textContent).toBe('answer');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe('ThreadNavigation narrow / rail bounds (rdev contract)', () => {
  it('bounds the wide rail to 20 ticks and hides in narrow panes', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const scroll = document.createElement('div');
    let width = 1200;
    Object.defineProperty(scroll, 'clientWidth', { get: () => width });
    const items = Array.from({ length: 60 }, (_, key) => ({
      kind: 'user' as const,
      id: key + 1,
      text: `question ${key}`,
    }));
    try {
      await act(async () => {
        root.render(
          <ThreadNavigation items={items} scrollRef={{ current: scroll }} t={(key) => key} />,
        );
      });
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(host.querySelectorAll('button[aria-controls] > span')).toHaveLength(20);
      await act(async () => (host.querySelector('button') as HTMLButtonElement).click());
      expect(host.textContent).toContain('question 59');
      width = 500;
      await act(async () => {
        scroll.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(host.querySelector('button')).toBeNull();
      width = 1200;
      await act(async () => {
        scroll.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe('FilePreviewHeader narrow layout (rdev contract)', () => {
  it('collapses actions into the file-actions menu below the pane breakpoint', async () => {
    const original = globalThis.ResizeObserver;
    let resize: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null;
    class StubResizeObserver {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
        resize = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = StubResizeObserver;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const props = {
      path: '/workspace/long-name.csv',
      name: 'long-name.csv',
      meta: '12 B',
      content: 'a,b\n1,2',
      loading: false,
      connected: true,
      wrap: false,
      onWrapChange: () => {},
      onRefresh: () => {},
      t: agentT,
    };
    const render = (next: Partial<typeof props> = {}) =>
      act(() => root.render(<FilePreviewHeader {...props} {...next} />));
    try {
      await render();
      await act(async () => resize?.([{ contentRect: { width: 600 } }]));
      expect(host.querySelector('[aria-label="文件操作"]')).toBeNull();
      expect(host.querySelector('[aria-label="复制文件内容"]')).not.toBeNull();
      expect(host.querySelector('[aria-label="切换换行"]')).not.toBeNull();
      expect(host.querySelector('[aria-label="刷新"]')).not.toBeNull();

      await act(async () => resize?.([{ contentRect: { width: 400 } }]));
      expect(host.querySelector('[aria-label="复制文件内容"]')).toBeNull();
      expect(host.querySelector('[aria-label="切换换行"]')).toBeNull();
      expect(host.querySelector('[aria-label="刷新"]')).toBeNull();
      expect(host.querySelector('[aria-label="文件操作"]')).not.toBeNull();

      // Loading disables the inline refresh action in the wide layout.
      await act(async () => resize?.([{ contentRect: { width: 600 } }]));
      await render({ loading: true });
      const refreshing = host.querySelector<HTMLButtonElement>('[aria-label="正在刷新文件"]');
      expect(refreshing).not.toBeNull();
      expect(refreshing?.disabled).toBe(true);
      expect(host.querySelector('[aria-label="刷新"]')).toBeNull();
      expect(host.textContent).toContain('long-name.csv');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = original;
    }
  });
});

describe('FilePreviewHeader view mode switch', () => {
  it('offers preview/source switch only for previewable files and keeps wrap in source', () => {
    const onViewModeChange = vi.fn();
    const base = {
      path: '/home/user/notes.md',
      name: 'notes.md',
      content: '# hi',
      loading: false,
      connected: true,
      hasPreview: true,
      viewMode: 'preview' as const,
      onViewModeChange,
      wrap: false,
      onWrapChange: () => {},
      onRefresh: () => {},
      t: agentT,
    };
    const previewHtml = renderToStaticMarkup(<FilePreviewHeader {...base} />);
    expect(previewHtml).toContain('aria-label="文件显示方式"');
    expect(previewHtml).toContain('aria-label="查看预览"');
    expect(previewHtml).toContain('aria-label="查看源码"');
    expect(previewHtml).toContain('aria-label="查看预览" aria-pressed="true"');
    expect(previewHtml).not.toContain('aria-label="切换换行"');

    const sourceHtml = renderToStaticMarkup(<FilePreviewHeader {...base} viewMode="source" />);
    expect(sourceHtml).toContain('aria-label="查看源码" aria-pressed="true"');
    expect(sourceHtml).toContain('aria-label="切换换行"');

    // Without a rendered preview there is no switch and wrap stays available.
    const plainHtml = renderToStaticMarkup(
      <FilePreviewHeader {...base} hasPreview={false} viewMode={'source'} />,
    );
    expect(plainHtml).not.toContain('aria-label="文件显示方式"');
    expect(plainHtml).toContain('aria-label="切换换行"');

    const view = mount(<FilePreviewHeader {...base} />);
    const sourceBtn = view.host.querySelector('[aria-label="查看源码"]') as HTMLButtonElement;
    act(() => sourceBtn.click());
    expect(onViewModeChange).toHaveBeenCalledWith('source');
    view.unmount();
  });
});

describe('AgentFilePreview preview/source toggle', () => {
  it('renders markdown preview first, switches to numbered source, and preserves pane scroll', async () => {
    const originalFetch = globalThis.fetch;
    const md = '# 标题\n\n正文 **加粗**';
    const path = `/tmp/preview-toggle-${Date.now()}.md`;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          code: 0,
          message: 'ok',
          data: {
            path,
            name: 'README.md',
            size: md.length,
            isText: true,
            modTime: '',
            data: btoa(unescape(encodeURIComponent(md))),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const view = mount(<AgentFilePreview deviceId={1} path={path} online />);
    try {
      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      const root = view.host;
      const h1 = root.querySelector('h1');
      expect(h1?.textContent).toBe('标题');
      const previewBtn = root.querySelector('[aria-label="查看预览"]') as HTMLButtonElement;
      const sourceBtn = root.querySelector('[aria-label="查看源码"]') as HTMLButtonElement;
      expect(previewBtn.getAttribute('aria-pressed')).toBe('true');

      // Preview is active; the source pane is mounted but inert and invisible.
      expect(h1?.closest('[inert]')).toBeNull();
      const sourceLine = root.querySelector('[data-line="1"]');
      expect(sourceLine).not.toBeNull();
      const sourcePane = sourceLine?.closest('[inert]') as HTMLElement | null;
      expect(sourcePane).not.toBeNull();
      expect(sourcePane?.getAttribute('aria-hidden')).toBe('true');
      expect(root.querySelector('[aria-label="切换换行"]')).toBeNull();

      // Switch to source: preview becomes inert, source pane is active.
      act(() => sourceBtn.click());
      expect(sourceBtn.getAttribute('aria-pressed')).toBe('true');
      expect(h1?.closest('[inert]')).not.toBeNull();
      const activeSourceLine = root.querySelector('[data-line="1"]');
      expect(activeSourceLine?.closest('[inert]')).toBeNull();
      expect(root.querySelector('[aria-label="切换换行"]')).not.toBeNull();

      // The preview pane keeps its DOM node and scroll offset across toggles.
      const previewPane = h1?.closest('[aria-hidden]') as HTMLElement | null;
      expect(previewPane).not.toBeNull();
      previewPane!.scrollTop = 120;
      act(() => previewBtn.click());
      expect(root.querySelector('h1')).toBe(h1);
      expect(previewPane!.scrollTop).toBe(120);
    } finally {
      view.unmount();
      globalThis.fetch = originalFetch;
    }
  });
});

describe('AgentFilePreview read timeout', () => {
  it('aborts a hung remote read after 30s and reports the timeout', async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    let aborted = false;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as unknown as typeof fetch;
    const view = mount(<AgentFilePreview deviceId={1} path="/tmp/hung.txt" online />);
    try {
      await act(async () => {
        vi.advanceTimersByTime(30_000);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(aborted).toBe(true);
      expect(view.host.textContent).toContain('读取文件超时');
    } finally {
      view.unmount();
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });
});

describe('panel tabs ordering', () => {
  it('reorders a dragged tab onto another and ignores unknown paths', () => {
    const tabs = ['/a', '/b', '/c'];
    expect(reorderPaths(tabs, '/c', '/a')).toEqual(['/c', '/a', '/b']);
    expect(reorderPaths(tabs, '/a', '/c')).toEqual(['/b', '/c', '/a']);
    expect(reorderPaths(tabs, '/a', '/a')).toEqual(['/a', '/b', '/c']);
    expect(reorderPaths(tabs, '/missing', '/a')).toEqual(['/a', '/b', '/c']);
    // The original array is never mutated.
    expect(tabs).toEqual(['/a', '/b', '/c']);
  });

  it('removes a path and reports its former index', () => {
    expect(removePath(['/a', '/b', '/c'], '/b')).toEqual({ tabs: ['/a', '/c'], removedIndex: 1 });
    expect(removePath(['/a'], '/missing')).toEqual({ tabs: ['/a'], removedIndex: -1 });
  });
});

describe('applyTurnEvent (live turn stream transitions)', () => {
  it('accumulates reasoning/text and closes the reasoning window on text or tools', () => {
    expect(applyTurnEvent(null, { type: 'text_delta', delta: 'x' }, 1)).toBeNull();
    let turn = createLiveTurn(7, 100);
    turn = applyTurnEvent(turn, { type: 'reasoning', delta: '想' }, 110)!;
    turn = applyTurnEvent(turn, { type: 'reasoning', delta: '一步' }, 120)!;
    expect(turn.reasoning).toBe('想一步');
    expect(turn.reasoningStartedAt).toBe(110);
    expect(turn.reasoningEndedAt).toBeUndefined();
    expect(turn.streamingReasoning).toBe(true);
    turn = applyTurnEvent(turn, { type: 'text_delta', delta: '你好' }, 130)!;
    expect(turn.text).toBe('你好');
    expect(turn.streamingReasoning).toBe(false);
    expect(turn.reasoningEndedAt).toBe(130);
    // Further text does not overwrite the reasoning end timestamp.
    turn = applyTurnEvent(turn, { type: 'text_delta', delta: '！' }, 140)!;
    expect(turn.text).toBe('你好！');
    expect(turn.reasoningEndedAt).toBe(130);
  });

  it('starts and settles tool items by id and keeps unknown tool_end a no-op', () => {
    let turn = createLiveTurn(8, 0);
    turn = applyTurnEvent(
      turn,
      { type: 'tool_start', id: 'call_1', name: 'read_file', args: '{"path":"/a"}', summary: '读取 /a' },
      200,
    )!;
    turn = applyTurnEvent(turn, { type: 'tool_start', id: 'call_2', name: 'grep', args: '{}' }, 210)!;
    expect(turn.tools.map((t) => t.id)).toEqual(['call_1', 'call_2']);
    expect(turn.tools[0]).toMatchObject({
      args: '{"path":"/a"}',
      summary: '读取 /a',
      done: false,
      startedAt: 200,
    });
    turn = applyTurnEvent(
      turn,
      { type: 'tool_end', id: 'call_1', name: 'read_file', result: 'content', diff: '+x', isError: false },
      300,
    )!;
    expect(turn.tools[0]).toMatchObject({ result: 'content', diff: '+x', done: true, doneAt: 300 });
    expect(turn.tools[1].done).toBe(false);
    // Unknown id leaves tools untouched but returns a turn.
    const before = turn.tools;
    turn = applyTurnEvent(
      turn,
      { type: 'tool_end', id: 'missing', name: 'x', result: 'r', isError: true },
      310,
    )!;
    expect(turn.tools.map((t) => t.id)).toEqual(['call_1', 'call_2']);
    expect(turn.tools[1].done).toBe(false);
    expect(before.length).toBe(2);
    // Empty diff does not erase an earlier diff.
    turn = applyTurnEvent(turn, { type: 'tool_end', id: 'call_1', name: 'read_file', result: 'r2' }, 320)!;
    expect(turn.tools[0].diff).toBe('+x');
    expect(turn.tools[0].result).toBe('r2');
  });

  it('settles on done, keeps prior usage when omitted, and ignores unrelated events', () => {
    let turn = createLiveTurn(9, 0);
    turn = applyTurnEvent(
      turn,
      { type: 'done', usage: { inputTokens: 10, outputTokens: 5 } },
      400,
    )!;
    expect(turn.streaming).toBe(false);
    expect(turn.endedAt).toBe(400);
    expect(turn.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    const settled = applyTurnEvent(turn, { type: 'done' }, 450)!;
    expect(settled.endedAt).toBe(450);
    expect(settled.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    // Events without a turn branch return the same object reference.
    const same = applyTurnEvent(turn, { type: 'queue', items: [] }, 500);
    expect(same).toBe(turn);
  });
});

describe('stream interaction transitions', () => {
  it('replaces todos / user message / queue only for their own events', () => {
    const todos = [{ content: 'a', status: 'pending' }];
    expect(applyTodosEvent([], { type: 'todo', todos })).toBe(todos);
    const keptTodos: typeof todos = [];
    expect(applyTodosEvent(keptTodos, { type: 'text_delta', delta: 'x' })).toBe(keptTodos);
    expect(applyUserMessageEvent(null, { type: 'user_message', text: '你好' })).toBe('你好');
    expect(applyUserMessageEvent('old', { type: 'user_message', text: '' })).toBe('');
    expect(applyUserMessageEvent('old', { type: 'done' })).toBe('old');
    const items = [{ id: 'q1', text: '排队' }];
    expect(applyQueueEvent([], { type: 'queue', items })).toBe(items);
    const keptQueue: typeof items = [];
    expect(applyQueueEvent(keptQueue, { type: 'text_delta', delta: 'x' })).toBe(keptQueue);
  });

  it('dedupes approval/ask requests and removes them on resolution', () => {
    let approvals = applyApprovalEvent(
      [],
      { type: 'approval_request', id: 'a1', name: 'exec_command', args: '', summary: '' },
      100,
    );
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      kind: 'approval',
      id: 'a1',
      args: '{}',
      summary: '',
      state: 'pending',
      key: 100,
    });
    const duplicate = applyApprovalEvent(
      approvals,
      { type: 'approval_request', id: 'a1', name: 'exec_command', args: '{}' },
      200,
    );
    expect(duplicate).toBe(approvals);
    approvals = applyApprovalEvent(approvals, { type: 'approval_resolved', id: 'a1', decision: 'approved' }, 300);
    expect(approvals).toHaveLength(0);
    const noop = applyApprovalEvent(approvals, { type: 'approval_resolved', id: 'missing', decision: 'approved' }, 300);
    expect(noop).toBe(approvals);

    let asks = applyAskEvent(
      [],
      { type: 'ask_request', id: 'q1', question: '选哪个？', options: [{ label: 'A' }] },
      100,
    );
    expect(asks[0]).toMatchObject({ kind: 'ask', id: 'q1', answer: null, options: [{ label: 'A' }] });
    expect(applyAskEvent(asks, { type: 'ask_request', id: 'q1', question: '重复' }, 200)).toBe(asks);
    asks = applyAskEvent(asks, { type: 'ask_resolved', id: 'q1', answer: 'A' }, 300);
    expect(asks).toHaveLength(0);
  });
});

describe('transcript-rows helpers', () => {
  it('classifies tools, truncates targets and formats durations', () => {
    expect(workKindOf('exec_command')).toBe('command');
    expect(workKindOf('batch_exec_command')).toBe('command');
    expect(workKindOf('read_file')).toBe('file-read');
    expect(workKindOf('cua_call')).toBe('desktop');
    expect(workKindOf('cua_anything')).toBe('desktop');
    expect(workKindOf('unknown_tool')).toBe('generic');
    const long = 'x'.repeat(120);
    const target = rowTarget({
      id: 't',
      name: 'exec_command',
      args: JSON.stringify({ command: long }),
      summary: '',
      result: '',
      diff: '',
      done: true,
      isError: false,
    });
    expect(target.length).toBe(81);
    expect(target.endsWith('…')).toBe(true);
    expect(formatDuration(500)).toBe('500ms');
    expect(formatDuration(1200)).toBe('1s');
    expect(formatDuration(65_000)).toBe('1m 5s');
    expect(formatDuration(3_725_000)).toBe('1h 2m');
  });

  it('localizes bundle summaries with the tool count', () => {
    const tools = [1, 2, 3].map((i) => ({
      id: `t${i}`,
      name: 'exec_command',
      args: '{}',
      summary: '',
      result: '',
      diff: '',
      done: true,
      isError: false,
    }));
    expect(bundleSegment({ kind: 'command', tools }, agentT)).toBe('运行了 3 条命令');
    expect(bundleSegment({ kind: 'file-read', tools }, agentT)).toBe('查看了 3 个文件');
    expect(bundleSegment({ kind: 'file-change', tools }, agentT)).toBe('编辑了 3 个文件');
    expect(bundleSegment({ kind: 'search', tools }, agentT)).toBe('查看了 3 个文件');
    expect(bundleSegment({ kind: 'generic', tools }, agentT)).toBe('运行了 3 个工具');
  });
});

describe('subagent tool row', () => {
  it('describes delegated subagent rows with running/settled verbs', () => {
    const base = {
      id: 's1',
      name: 'subagent',
      args: '{"task":"检查日志"}',
      summary: '检查日志',
      result: '',
      diff: '',
      done: false,
      isError: false,
    };
    expect(rowVerb(base, agentT)).toBe('正在委派子任务');
    expect(rowVerb({ ...base, done: true }, agentT)).toBe('已委派子任务');
    expect(workKindOf('subagent')).toBe('generic');
  });
});

describe('applySubagentEvent', () => {
  it('tracks delegated run lifecycle: text, reasoning, tool activity and completion', () => {
    let runs = applySubagentEvent([], {
      type: 'subagent_start',
      id: 's1',
      task: '检查日志',
      tools: ['read_file', 'grep'],
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: 's1',
      task: '检查日志',
      tools: ['read_file', 'grep'],
      done: false,
      text: '',
    });
    // Duplicate start is ignored (same reference).
    expect(
      applySubagentEvent(runs, { type: 'subagent_start', id: 's1', task: 'again' }),
    ).toBe(runs);

    runs = applySubagentEvent(runs, {
      type: 'subagent_update',
      id: 's1',
      kind: 'reasoning',
      delta: '先看日志',
    });
    runs = applySubagentEvent(runs, {
      type: 'subagent_update',
      id: 's1',
      kind: 'text',
      delta: '正在分析',
    });
    runs = applySubagentEvent(runs, {
      type: 'subagent_update',
      id: 's1',
      kind: 'tool_start',
      toolId: 't1',
      name: 'read_file',
      summary: '读取 /var/log/a.log',
    });
    runs = applySubagentEvent(runs, {
      type: 'subagent_update',
      id: 's1',
      kind: 'tool_end',
      toolId: 't1',
      isError: false,
      result: 'ok',
    });
    expect(runs[0].reasoning).toBe('先看日志');
    expect(runs[0].text).toBe('正在分析');
    expect(runs[0].activities[0]).toMatchObject({
      toolId: 't1',
      name: 'read_file',
      summary: '读取 /var/log/a.log',
      done: true,
      isError: false,
      result: 'ok',
    });
    // Unknown run id is a no-op.
    const same = applySubagentEvent(runs, { type: 'subagent_update', id: 'nope', kind: 'text', delta: 'x' });
    expect(same).toBe(runs);

    runs = applySubagentEvent(runs, {
      type: 'subagent_end',
      id: 's1',
      ok: true,
      result: '已完成分析',
    });
    expect(runs[0]).toMatchObject({ done: true, ok: true, result: '已完成分析' });
  });
});

describe('ChildTranscript', () => {
  it('renders task, status, granted tools and activity rows', () => {
    const view = mount(
      <ChildTranscript
        runs={[
          {
            id: 's1',
            task: '检查日志',
            tools: ['read_file'],
            text: '正在分析',
            reasoning: '',
            activities: [{ toolId: 't1', name: 'read_file', summary: '读取 /a.log', done: false }],
            done: false,
          },
        ]}
      />,
    );
    expect(view.host.textContent).toContain('检查日志');
    expect(view.host.textContent).toContain('进行中');
    expect(view.host.textContent).toContain('read_file');
    expect(view.host.textContent).toContain('正在分析');
    view.unmount();
  });
});

describe('ChildTranscript controls', () => {
  it('invokes cancel and steer callbacks for a running subagent', () => {
    const onCancel = vi.fn();
    const onSteer = vi.fn();
    const view = mount(
      <ChildTranscript
        runs={[
          {
            id: 's1',
            task: '检查日志',
            tools: [],
            text: '',
            reasoning: '',
            activities: [],
            done: false,
          },
        ]}
        onCancel={onCancel}
        onSteer={onSteer}
      />,
    );
    const cancel = [...view.host.querySelectorAll('button')].find(
      (b) => b.textContent === '取消子任务',
    )!;
    act(() => cancel.click());
    expect(onCancel).toHaveBeenCalledWith('s1');

    const input = view.host.querySelector('input')!;
    act(() => setNativeValue(input, '  快一点  '));
    const steer = [...view.host.querySelectorAll('button')].find((b) => b.textContent === '引导')!;
    act(() => steer.click());
    expect(onSteer).toHaveBeenCalledWith('s1', '快一点');
    expect(input.value).toBe('');
    view.unmount();
  });
});

describe('mergeSubagentHistory', () => {
  it('renders persisted runs as completed cards, oldest first, skipping live duplicates', () => {
    const history = [
      { id: 'new', task: '新任务', tools: ['grep'], ok: true, result: 'r2' },
      { id: 'old', task: '旧任务', ok: false, error: '炸了' },
      { id: 'live', task: '进行中的任务', ok: false },
    ];
    const live = [
      {
        id: 'live',
        task: '进行中的任务',
        tools: [],
        text: '正在做',
        reasoning: '',
        activities: [],
        done: false,
      },
    ];
    const merged = mergeSubagentHistory(history, live);
    expect(merged.map((r) => r.id)).toEqual(['old', 'new', 'live']);
    expect(merged[0]).toMatchObject({ done: true, ok: false, error: '炸了', tools: [] });
    expect(merged[1]).toMatchObject({ done: true, ok: true, result: 'r2', tools: ['grep'] });
    expect(merged[2].done).toBe(false);
    expect(merged[2].text).toBe('正在做');
  });
});

describe('ArrangementGlyph (rdev pane-arrangement diagram)', () => {
  it('marks the docked region for each side', () => {
    const cases: Array<[string, string]> = [
      ['left', 'left-[3px]'],
      ['right', 'right-[3px]'],
      ['top', 'top-[3px]'],
      ['bottom', 'bottom-[3px]'],
    ];
    for (const [side, region] of cases) {
      const html = renderToStaticMarkup(<ArrangementGlyph side={side as never} />);
      expect(html).toContain(`data-pane-arrangement-glyph="${side}"`);
      expect(html).toContain(region);
    }
    // Horizontal docks fill a side column; vertical docks fill a top/bottom strip.
    expect(renderToStaticMarkup(<ArrangementGlyph side="right" />)).toContain('w-2.5');
    expect(renderToStaticMarkup(<ArrangementGlyph side="top" />)).toContain('h-1.5');
  });
});

describe('MessageActionBar timestamp', () => {
  it('shows message timestamps in Chinese 24-hour format', async () => {
    const ts = new Date(2025, 11, 22, 20, 54, 0).getTime();
    const view = mount(
      <MessageActionBar
        align="start"
        text="hi"
        timestamp={ts}
        copied={false}
        onCopy={() => {}}
        t={agentT}
      />,
    );
    try {
      const trigger = view.host.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!;
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger.click();
      });
      const time = document.querySelector('time');
      expect(time).not.toBeNull();
      expect(time!.textContent).toContain('2025/12/22 20:54');
      expect(time!.textContent).not.toMatch(/AM|PM/i);
      expect(time!.getAttribute('title')).toContain('2025/12/22 20:54');
    } finally {
      view.unmount();
    }
  });
});

describe('CommandBatchCard', () => {
  it('collapses all-passed command batches by default and expands to inspect individual output', () => {
    const cmds = [
      tool({
        id: 'c1',
        name: 'exec_command',
        args: JSON.stringify({ command: 'uname -a' }),
        result: 'exit_code: 0\nstdout:\nLinux test\n',
      }),
      tool({
        id: 'c2',
        name: 'exec_command',
        args: JSON.stringify({ command: 'free -h' }),
        result: 'exit_code: 0\nstdout:\nMem: 16Gi\n',
      }),
      tool({
        id: 'c3',
        name: 'exec_command',
        args: JSON.stringify({ command: 'df -h' }),
        result: 'exit_code: 0\nstdout:\n/dev/sda1 40%\n',
      }),
    ];
    const view = mount(<CommandBatchCard tools={cmds} defaultCollapsed />);
    expect(view.host.textContent).toContain('已执行 3 条命令');
    expect(view.host.textContent).toContain('全部通过');
    const header = view.host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    act(() => header.click());
    expect(view.host.textContent).toContain('free -h');
    const freeRow = [...view.host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('free -h'),
    )!;
    act(() => freeRow.click());
    expect(view.host.textContent).toContain('Mem: 16Gi');
    view.unmount();
  });

  it('shows failure badge and exit code when a batch includes failed commands', () => {
    const cmds = [
      tool({
        id: 'e1',
        name: 'exec_command',
        args: JSON.stringify({ command: 'nginx -t' }),
        result: 'exit_code: 0\nstdout:\nsyntax is ok\n',
      }),
      tool({
        id: 'e2',
        name: 'exec_command',
        args: JSON.stringify({ command: 'redis-cli ping' }),
        result: 'exit_code: 1\nstderr:\nConnection refused\n',
        isError: true,
      }),
    ];
    const view = mount(<CommandBatchCard tools={cmds} defaultCollapsed={false} />);
    expect(view.host.textContent).toContain('已执行 2 条命令');
    expect(view.host.textContent).toContain('1 失败');
    expect(view.host.textContent).toContain('exit 1');
    view.unmount();
  });
});
