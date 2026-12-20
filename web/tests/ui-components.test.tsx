import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AlertBanner,
  BBBadge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  DataTableWrap,
  DescriptionGrid,
  DescriptionItem,
  EmptyState,
  InteractiveDotField,
  MetricCard,
  Progress,
  SkeletonMetricCard,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '../src/components/bb';
import {
  buildCsvContent,
  ConfirmDialog,
  DataTable,
  FilterBar,
  FormField,
  PageContent,
  PageHeader,
  PageShell,
  PaginationBar,
  SearchField,
  type DataTableColumn,
} from '../src/components/patterns';

vi.mock('@radix-ui/react-dialog', async (load) => ({
  ...await load<typeof import('@radix-ui/react-dialog')>(),
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));

describe('Reusable BB primitives & admin patterns', () => {
  it('renders MetricCard, Progress and DescriptionGrid with accessible semantics', () => {
    const html = renderToStaticMarkup(
      <>
        <MetricCard title="CPU" value="24.5%" subtitle="8 核心" footerLabel="核心数" footerValue="8 核">
          <Progress value={24.5} showLabel label="CPU 使用率" />
        </MetricCard>
        <DescriptionGrid columns={4}>
          <DescriptionItem label="主机名" value="node-01" mono />
          <DescriptionItem label="架构" value="linux/amd64" />
        </DescriptionGrid>
      </>,
    );
    expect(html).toContain('CPU');
    expect(html).toContain('24.5%');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="24.5"');
    expect(html).toContain('node-01');
    expect(html).toContain('linux/amd64');
  });

  it('renders Tabs, AlertBanner, EmptyState, Skeleton and Textarea cleanly', () => {
    const html = renderToStaticMarkup(
      <>
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">选项 A</TabsTrigger>
            <TabsTrigger value="b">选项 B</TabsTrigger>
          </TabsList>
          <TabsContent value="a">面板 A 内容</TabsContent>
          <TabsContent value="b">面板 B 内容</TabsContent>
        </Tabs>
        <AlertBanner tone="warning" title="连接提示">正在恢复连接</AlertBanner>
        <EmptyState title="暂无记录" description="请新建一条记录" />
        <SkeletonMetricCard />
        <InteractiveDotField />
        <Textarea aria-label="说明" defaultValue="测试说明" />
      </>,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('面板 A 内容');
    expect(html).not.toContain('面板 B 内容');
    expect(html).toContain('连接提示');
    expect(html).toContain('暂无记录');
    expect(html).toContain('<canvas');
    expect(html).toContain('测试说明');
  });

  it('renders unified PageShell, FilterBar, DataTable, PaginationBar, FormField and ConfirmDialog', () => {
    const html = renderToStaticMarkup(
      <PageShell>
        <PageHeader title="测试模块" subtitle="模块说明" count="12 条" />
        <PageContent size="wide">
          <FilterBar>
            <SearchField value="abc" onChange={() => {}} placeholder="关键字…" />
          </FilterBar>
          <Card>
            <CardHeader><CardTitle>列表</CardTitle></CardHeader>
            <CardContent>
              <DataTableWrap>
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>名称</TableHead><TableHead>状态</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell>示例项</TableCell>
                      <TableCell><BBBadge dot variant="pill" tone="positive">正常</BBBadge></TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </DataTableWrap>
            </CardContent>
          </Card>
          <PaginationBar page={2} pageCount={5} totalCount={96} onPageChange={() => {}} />
          <FormField label="端口" htmlFor="port" required error="端口无效">
            <input id="port" defaultValue="99999" />
          </FormField>
          <ConfirmDialog
            title="确认删除"
            description="删除后无法恢复"
            confirmText="删除"
            destructive
            onCancel={() => {}}
            onConfirm={() => {}}
          />
        </PageContent>
      </PageShell>,
    );
    expect(html).toContain('测试模块');
    expect(html).toContain('12 条');
    expect(html).toContain('示例项');
    expect(html).toContain('共 96 条 · 第 2 / 5 页');
    expect(html).toContain('端口无效');
    expect(html).toContain('确认删除');
    expect(html).toContain('button--destructive');
  });

  it('renders Checkbox and modern DataTable with sorting, pinning, selection, tree rows, empty state and pagination', () => {
    type DemoRow = { id: string; name: string; score: number; children?: DemoRow[] };
    const rows: DemoRow[] = [
      { id: '1', name: '节点 Alpha', score: 92, children: [{ id: '1-1', name: '子节点 A1', score: 80 }] },
      { id: '2', name: '节点 Beta', score: 65 },
    ];
    const columns: DataTableColumn<DemoRow>[] = [
      { id: 'name', accessorKey: 'name', header: '名称', enableHiding: false, meta: { label: '名称', pin: 'left' } },
      { id: 'score', accessorKey: 'score', header: '评分', meta: { label: '评分', align: 'right', mono: true } },
      { id: 'actions', header: '操作', enableSorting: false, enableHiding: false, meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true }, cell: () => <span>编辑</span> },
    ];

    const html = renderToStaticMarkup(
      <>
        <Checkbox indeterminate aria-label="半选测试" />
        <DataTable
          data={rows}
          columns={columns}
          getRowId={(r) => r.id}
          getSubRows={(r) => r.children}
          defaultExpanded
          selectable
          searchable
          enableColumnResizing
          exportFileName="demo-export"
          pagination={{ page: 1, pageCount: 3, totalCount: 55, onPageChange: () => {} }}
          ariaLabel="示例数据表格"
        />
        <DataTable
          data={[]}
          columns={columns}
          empty={{ title: '暂无节点', description: '请先添加节点' }}
          hideToolbar
        />
      </>,
    );

    expect(html).toContain('aria-checked="mixed"');
    expect(html).toContain('<caption class="sr-only">示例数据表格</caption>');
    expect(html).toContain('aria-label="示例数据表格（可横向滚动）"');
    expect(html).toContain('节点 Alpha');
    expect(html).toContain('子节点 A1');
    expect(html).toContain('节点 Beta');
    expect(html).toContain('aria-label="全选当前页"');
    expect(html).toContain('aria-label="导出当前页数据（Excel / CSV）"');
    expect(html).toContain('aria-label="收起子行"');
    expect(html).toContain('aria-label="拖拽调整列宽"');
    expect(html).toContain('共 55 条 · 第 1 / 3 页');
    expect(html).toContain('暂无节点');
  });

  it('builds UTF-8 BOM CSV content with proper quoting, escaping and excludeFromExport', () => {
    const csv = buildCsvContent(
      [
        { name: 'node, "01"', note: 'line1\nline2', count: 42 },
        { name: 'plain', note: null, count: 0 },
      ],
      [
        { id: 'name', label: '名称', getValue: (r) => r.name },
        { id: 'note', label: '备注', getValue: (r) => r.note },
        { id: 'count', label: '数量', getValue: (r) => r.count },
        { id: 'actions', label: '操作', getValue: () => '编辑', meta: { excludeFromExport: true } },
      ],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('名称,备注,数量\r\n');
    expect(csv).not.toContain('操作');
    expect(csv).toContain('"node, ""01""","line1\nline2",42\r\n');
    expect(csv).toContain('plain,,0');
  });
});
