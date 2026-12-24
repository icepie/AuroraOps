// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../src/components/ui';
import { ChatWorkspacePage } from '../src/features/chat/ChatWorkspacePage';
import { listConversations, listMessages } from '../src/features/chat/api';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../src/state/session', () => ({
  useSession: () => ({ session: { id: 1, token: 'fixture-token' } }),
}));
vi.mock('../src/state/access', () => ({
  useAccess: () => ({
    can: (path: string) => path === '/opsLocation/option',
    canRoute: () => false,
  }),
}));
vi.mock('../src/api/operations', () => ({
  getLocationOptions: async () => ({ list: [] }),
  getDevice: async () => ({}),
}));
vi.mock('../src/features/admin/data', () => ({
  departments: async () => ({ list: [] }),
}));

const baseMessage = {
  id: 1,
  deviceId: 7,
  departmentId: 0,
  direction: 's2c' as const,
  msgType: 'text' as const,
  senderType: 'client' as const,
  senderId: 0,
  senderName: '终端',
  content: '',
  level: 'info' as const,
  requireAck: false,
  deliveryState: 'acked' as const,
  attachmentId: 0,
  createdAt: '2026-12-24T12:00:00Z',
};

vi.mock('../src/features/chat/api', () => ({
  openChatWS: () => () => {},
  markChatRead: async () => {},
  handleSupportAction: async () => ({}),
  sendChatMessage: async () => ({}),
  uploadChatAttachment: async () => ({ id: 1 }),
  clearChatConversation: async () => ({}),
  fetchAttachmentBlob: async () => new Blob(['x'], { type: 'image/png' }),
  listConversations: async () => ({
    list: [
      {
        deviceId: 7, deviceName: '麒麟终端', hostname: 'kylin-host', ip: '10.0.0.7',
        osName: 'Kylin', online: true, locationId: 0, departmentId: 2,
        unreadCount: 0, pendingSupportCount: 1,
      },
    ],
  }),
  listMessages: async () => ({
    list: [
      {
        ...baseMessage, id: 0, createdAt: '2025-12-22T12:00:00Z',
        content: '更早的消息',
      },
      { ...baseMessage, id: 1, content: '**加粗** 链接 [示例](https://example.com)' },
      {
        ...baseMessage, id: 2, msgType: 'image' as const,
        content: '',
        attachment: {
          id: 9, fileName: 'shot.png', mimeType: 'image/png', sizeBytes: 1200,
          isImage: true, adminUrl: '/admin/opsChat/attachment/9', clientUrl: '',
        },
      },
      {
        ...baseMessage, id: 3, msgType: 'support_request' as const,
        content: '**紧急** 需要协助', supportStatus: 'pending' as const, supportKind: 'terminal' as const,
      },
    ],
  }),
}));

afterEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  vi.restoreAllMocks();
});

async function flush() {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
}

it('reuses agent message, image preview and back-to-bottom components on the chat page', async () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn(() => 'blob:mock-shot');
  URL.revokeObjectURL = vi.fn();

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  try {
    await Promise.all([
      client.prefetchQuery({ queryKey: ['ops-chat-conversations'], queryFn: () => listConversations('fixture-token') }),
      client.prefetchQuery({ queryKey: ['ops-chat-messages', 7], queryFn: () => listMessages('fixture-token', 7) }),
    ]);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/ops/chat?deviceId=7']}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <ChatWorkspacePage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    await flush();

    // Day dividers and clocks are localized to Chinese regardless of the browser locale.
    expect(host.textContent).toContain('2025年12月22日');
    expect(host.textContent).toContain('周一');
    expect(host.textContent).not.toMatch(/December|Tuesday|\bTue\b/);
    expect(host.textContent).not.toMatch(/\b(AM|PM)\b/);
    expect(host.textContent).toMatch(/\b\d{2}:\d{2}\b/);

    // Message text is rendered through the agent Markdown component (bold + link).
    const strongs = [...host.querySelectorAll('strong')].map((el) => el.textContent);
    expect(strongs).toContain('加粗');
    expect(strongs).toContain('紧急');
    const link = host.querySelector('a[href="https://example.com"]');
    expect(link).not.toBeNull();

    // Image attachment reuses the agent ImagePreview (thumbnail button + portal lightbox).
    const thumb = host.querySelector<HTMLButtonElement>('button[aria-label="shot.png"]');
    expect(thumb).not.toBeNull();
    expect(thumb!.querySelector('img')?.getAttribute('src')).toBe('blob:mock-shot');
    expect(thumb!.querySelector('img')?.getAttribute('loading')).toBe('lazy');

    await act(async () => { thumb!.click(); });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="shot.png"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('button[aria-label="放大"]')).not.toBeNull();
    expect(dialog!.querySelector('button[aria-label="缩小"]')).not.toBeNull();
    // Escape closes the lightbox (agent preview keyboard contract).
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"][aria-label="shot.png"]')).toBeNull();

    // Scroll-to-bottom reuses the agent floating button and reveals when scrolled up.
    const scroller = host.querySelector<HTMLElement>('.ao-pane-stream')!;
    const back = host.querySelector<HTMLButtonElement>('button[aria-label="滚动到底部"]')!;
    expect(back).not.toBeNull();
    expect(back.className).toContain('invisible');
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
    scroller.scrollTop = 0;
    await act(async () => { scroller.dispatchEvent(new Event('scroll')); });
    expect(back.className).not.toContain('invisible');
    await act(async () => { back.click(); });
    expect(back.className).toContain('invisible');

    // Composer draft uses the agent per-conversation draft hook (sessionStorage persisted).
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, '草稿内容');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sessionStorage.getItem('auroraops-composer-text:chat:7')).toBe('草稿内容');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});
