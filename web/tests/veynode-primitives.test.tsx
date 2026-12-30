// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HighlightText,
  RollingNumber,
  TooltipProvider,
  VeynodeLoadingLine,
  VeynodeSpark,
  VeynodeSpinner,
  clearRollingNumberHistory,
} from '../src/components/ui';
import { DataTable, type DataTableColumn } from '../src/components/patterns';
import { SidebarRailFlyout } from '../src/app/SidebarRailFlyout';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  clearRollingNumberHistory();
  document.body.innerHTML = '';
});

describe('Veynode UI primitives', () => {
  it('renders RollingNumber with accessible full value, digit reels, and static fallback for non-numeric text', () => {
    const numHtml = renderToStaticMarkup(<RollingNumber value="98.4%" syncKey="test:pct" />);
    expect(numHtml).toContain('data-slot="rolling-number"');
    expect(numHtml).toContain('aria-label="98.4%"');
    expect(numHtml).toContain('a-digit-reel');
    expect(numHtml).toContain('class="sr-only">98.4%</span>');

    const dashHtml = renderToStaticMarkup(<RollingNumber value="—" />);
    expect(dashHtml).toContain('—');
    expect(dashHtml).not.toContain('a-digit-reel');
  });

  it('renders VeynodeSpark, VeynodeSpinner, and VeynodeLoadingLine with running trace attributes', () => {
    const sparkHtml = renderToStaticMarkup(<VeynodeSpark size={18} />);
    expect(sparkHtml).toContain('data-slot="trace-spark"');
    expect(sparkHtml).toContain('data-running="true"');
    expect(sparkHtml).toContain('veynode-spark-strip');

    const spinnerHtml = renderToStaticMarkup(<VeynodeSpinner label="正在保存" />);
    expect(spinnerHtml).toContain('data-slot="spinner"');
    expect(spinnerHtml).toContain('aria-label="正在保存"');

    const lineHtml = renderToStaticMarkup(<VeynodeLoadingLine label="同步终端列表…" />);
    expect(lineHtml).toContain('data-slot="trace-line"');
    expect(lineHtml).toContain('data-status="running"');
    expect(lineHtml).toContain('data-slot="trace-title"');
    expect(lineHtml).toContain('同步终端列表…');
  });

  it('safely highlights matched search tokens without HTML injection', () => {
    const html = renderToStaticMarkup(<HighlightText text="Kylin-PC-01 (192.168.1.10)" query="kylin 192.168" />);
    expect(html).toContain('<mark class="a-highlight">Kylin</mark>');
    expect(html).toContain('<mark class="a-highlight">192.168</mark>');

    const xssHtml = renderToStaticMarkup(<HighlightText text="<script>alert(1)</script>" query="script" />);
    expect(xssHtml).not.toContain('<script>');
    expect(xssHtml).toContain('<mark class="a-highlight">script</mark>');
  });

  it('renders DataTable mobile card markup alongside responsive desktop table', () => {
    type RowItem = { id: string; host: string; status: string; ip: string };
    const rows: RowItem[] = [
      { id: '1', host: 'Kylin-Node-1', status: '在线', ip: '10.0.0.12' },
    ];
    const cols: DataTableColumn<RowItem>[] = [
      { id: 'host', accessorKey: 'host', header: '主机', meta: { label: '主机', mobilePrimary: true } },
      { id: 'status', accessorKey: 'status', header: '状态', meta: { label: '状态', mobileBadge: true } },
      { id: 'ip', accessorKey: 'ip', header: 'IP', meta: { label: 'IP', mono: true } },
    ];

    const html = renderToStaticMarkup(
      <DataTable data={rows} columns={cols} getRowId={(r) => r.id} mobileView="cards" hideToolbar />,
    );
    expect(html).toContain('data-slot="datatable-mobile-cards"');
    expect(html).toContain('Kylin-Node-1');
    expect(html).toContain('10.0.0.12');
  });

  it('opens SidebarRailFlyout popover and navigates on item click', async () => {
    const onNavigate = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <TooltipProvider>
          <SidebarRailFlyout
            title="远程运维"
            icon="terminal"
            active
            onNavigate={onNavigate}
            items={[
              { key: '/ops/desktop', path: '/ops/desktop', title: '远程桌面', active: true },
              { key: '/ops/terminal', path: '/ops/terminal', title: '远程终端', active: false },
            ]}
          />
        </TooltipProvider>,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="远程运维"]')!;
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger.click();
    });

    const terminalBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('远程终端'),
    );
    expect(terminalBtn).toBeTruthy();

    await act(async () => {
      terminalBtn!.click();
    });
    expect(onNavigate).toHaveBeenCalledWith('/ops/terminal');

    await act(async () => {
      root.unmount();
    });
  });
});
