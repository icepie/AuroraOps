import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import readXlsxFile from 'read-excel-file/universal';
import {
  XLSX_MIME_TYPE,
  buildCsvContent,
  buildXlsxArrayBuffer,
  buildXlsxBlob,
  describeExportScope,
  normalizeXlsxFileName,
  sanitizeXlsxSheetName,
  type XlsxExportColumn,
} from '../src/components/patterns';

interface ExportSampleRow {
  name: string;
  count: number;
  ratio: number;
  code: string;
  formulaLike: string;
  active: boolean;
  reportedAt: Date | null;
  note: string | null;
}

describe('DataTable Excel (.xlsx) workbook generation & parsing', () => {
  it('generates a real parseable .xlsx workbook preserving Chinese text, typed numbers, booleans, dates, and literal formula-looking strings', async () => {
    const reportedAt = new Date(Date.UTC(2026, 11, 20, 8, 30, 0));
    const rows: ExportSampleRow[] = [
      {
        name: '华东机房-主控节点 A',
        count: 0,
        ratio: 98.75,
        code: '00123',
        formulaLike: '=SUM(A1:A10)',
        active: true,
        reportedAt,
        note: '第一行\n第二行 "引号"',
      },
      {
        name: '西南机房-边缘节点 B',
        count: 1024,
        ratio: -12.5,
        code: '13800138000',
        formulaLike: "+cmd|' /C calc'!A0",
        active: false,
        reportedAt: null,
        note: '-2+3',
      },
      {
        name: '备机节点 C',
        count: 42,
        ratio: 3.14159,
        code: '192.168.10.5',
        formulaLike: '@SUM(B1:B5)',
        active: true,
        reportedAt: null,
        note: '\t=1+1',
      },
    ];

    const columns: XlsxExportColumn<ExportSampleRow>[] = [
      { id: 'name', label: '设备名称', getValue: (r) => r.name },
      { id: 'count', label: '数量', getValue: (r) => r.count },
      { id: 'ratio', label: '负载指标', getValue: (r) => r.ratio },
      { id: 'code', label: '资产编码', getValue: (r) => r.code },
      { id: 'formulaLike', label: '原始文本', getValue: (r) => r.formulaLike },
      { id: 'active', label: '是否在线', getValue: (r) => r.active },
      { id: 'reportedAt', label: '上报时间', getValue: (r) => r.reportedAt },
      { id: 'note', label: '备注', getValue: (r) => r.note },
      {
        id: 'actions',
        label: '操作',
        getValue: () => '编辑',
        meta: { excludeFromExport: true },
      },
    ];

    const blob = await buildXlsxBlob(rows, columns, { sheetName: '设备目录' });
    expect(blob.type).toBe(XLSX_MIME_TYPE);
    expect(blob.size).toBeGreaterThan(500);

    const buffer = await blob.arrayBuffer();

    // 1. Open and parse with read-excel-file (independent OOXML parser, trim: false to verify leading whitespace)
    const sheets = await readXlsxFile(buffer, { trim: false });
    expect(sheets).toHaveLength(1);
    expect(sheets[0].sheet).toBe('设备目录');

    const data = sheets[0].data;
    expect(data).toHaveLength(4);
    expect(data[0]).toEqual([
      '设备名称',
      '数量',
      '负载指标',
      '资产编码',
      '原始文本',
      '是否在线',
      '上报时间',
      '备注',
    ]);
    // Excluded column must never appear
    expect(data[0]).not.toContain('操作');

    // Row 1: Chinese text, typed zero & float, leading-zero string, formula-looking string literal, boolean, Date, multiline quotes
    expect(data[1][0]).toBe('华东机房-主控节点 A');
    expect(data[1][1]).toBe(0);
    expect(typeof data[1][1]).toBe('number');
    expect(data[1][2]).toBe(98.75);
    expect(typeof data[1][2]).toBe('number');
    expect(data[1][3]).toBe('00123');
    expect(typeof data[1][3]).toBe('string');
    expect(data[1][4]).toBe('=SUM(A1:A10)');
    expect(typeof data[1][4]).toBe('string');
    expect(data[1][5]).toBe(true);
    expect(typeof data[1][5]).toBe('boolean');
    expect(data[1][6]).toBeInstanceOf(Date);
    expect((data[1][6] as Date).getTime()).toBe(reportedAt.getTime());
    expect(data[1][7]).toBe('第一行\n第二行 "引号"');

    // Row 2: negative float, phone-like string, +cmd formula-like literal, -2+3 literal
    expect(data[2][0]).toBe('西南机房-边缘节点 B');
    expect(data[2][1]).toBe(1024);
    expect(typeof data[2][1]).toBe('number');
    expect(data[2][2]).toBe(-12.5);
    expect(typeof data[2][2]).toBe('number');
    expect(data[2][3]).toBe('13800138000');
    expect(typeof data[2][3]).toBe('string');
    expect(data[2][4]).toBe("+cmd|' /C calc'!A0");
    expect(data[2][5]).toBe(false);
    expect(data[2][6]).toBeNull();
    expect(data[2][7]).toBe('-2+3');

    // Row 3: @SUM and tab-prefixed formula-looking strings stay exact literals
    expect(data[3][0]).toBe('备机节点 C');
    expect(data[3][1]).toBe(42);
    expect(data[3][2]).toBe(3.14159);
    expect(data[3][3]).toBe('192.168.10.5');
    expect(data[3][4]).toBe('@SUM(B1:B5)');
    expect(data[3][7]).toBe('\t=1+1');

    // 2. Inspect raw OOXML XML inside the ZIP container to guarantee zero <f> formula nodes
    const archive = unzipSync(new Uint8Array(buffer));
    expect(Object.keys(archive)).toEqual(
      expect.arrayContaining([
        '[Content_Types].xml',
        'xl/workbook.xml',
        'xl/sharedStrings.xml',
        'xl/worksheets/sheet1.xml',
      ]),
    );

    const sheetXml = strFromU8(archive['xl/worksheets/sheet1.xml']);
    const sharedStringsXml = strFromU8(archive['xl/sharedStrings.xml']);
    const workbookXml = strFromU8(archive['xl/workbook.xml']);

    // Formula-looking text MUST NOT emit OOXML <f> formula elements
    expect(sheetXml).not.toContain('<f>');
    expect(sheetXml).not.toContain('<f ');
    // Header row is frozen via sheetViews pane
    expect(sheetXml).toContain('ySplit="1"');
    // Numeric cells (B2=0, B3=1024, C3=-12.5) are written as numeric <v> values without t="s"
    expect(sheetXml).toMatch(/<c r="B2"[^>]*><v>0<\/v><\/c>/);
    expect(sheetXml).toMatch(/<c r="B3"[^>]*><v>1024<\/v><\/c>/);
    expect(sheetXml).toMatch(/<c r="C3"[^>]*><v>-12\.5<\/v><\/c>/);
    // Formula-looking strings live safely inside sharedStrings.xml as literal text
    expect(sharedStringsXml).toContain('=SUM(A1:A10)');
    expect(sharedStringsXml).toContain("+cmd|' /C calc'!A0");
    expect(sharedStringsXml).toContain('@SUM(B1:B5)');
    expect(sharedStringsXml).toContain('xml:space="preserve">\t=1+1</t>');
    expect(sharedStringsXml).toContain('华东机房-主控节点 A');
    expect(workbookXml).toContain('name="设备目录"');
  });

  it('honors column meta.exportValue and safely handles non-finite numbers and invalid dates', async () => {
    const buffer = await buildXlsxArrayBuffer(
      [
        { status: 1, metric: Number.NaN, limit: Number.POSITIVE_INFINITY, at: new Date('invalid') },
      ],
      [
        {
          id: 'status',
          label: '状态',
          getValue: (r) => r.status,
          meta: { exportValue: (r) => (r.status === 1 ? '启用' : '停用') },
        },
        { id: 'metric', label: '指标', getValue: (r) => r.metric },
        { id: 'limit', label: '上限', getValue: (r) => r.limit },
        { id: 'at', label: '时间', getValue: (r) => r.at },
      ],
      { sheetName: '硬件资产表格' },
    );

    const [sheet] = await readXlsxFile(buffer);
    expect(sheet.sheet).toBe('硬件资产表格');
    expect(sheet.data).toEqual([
      ['状态', '指标', '上限', '时间'],
      ['启用', 'NaN', 'Infinity', null],
    ]);
  });

  it('sanitizes Excel sheet names and normalizes .xlsx / .csv filenames', () => {
    expect(sanitizeXlsxSheetName("  '硬件/资产:[测试]*?'  ")).toBe('硬件 资产 测试');
    expect(sanitizeXlsxSheetName('')).toBe('数据');
    expect(sanitizeXlsxSheetName('a'.repeat(40))).toHaveLength(31);
    expect(normalizeXlsxFileName('auroraops-devices')).toBe('auroraops-devices.xlsx');
    expect(normalizeXlsxFileName('auroraops-devices.csv')).toBe('auroraops-devices.xlsx');
    expect(normalizeXlsxFileName('auroraops-devices.XLSX')).toBe('auroraops-devices.XLSX');
  });

  it('produces accurate scope labels for flat and tree modes', () => {
    const flat = describeExportScope({
      isTreeMode: false,
      exportTreeScope: 'expanded',
      rowCount: 12,
      columnCount: 5,
    });
    expect(flat.triggerLabel).toBe('导出当前页数据（Excel / CSV）');
    expect(flat.scopeSummary).toBe('范围：当前页 · 可见列 · 已授权数据（共 12 行，5 列）');

    const treeExpanded = describeExportScope({
      isTreeMode: true,
      exportTreeScope: 'expanded',
      rowCount: 3,
      columnCount: 4,
    });
    expect(treeExpanded.scopeSummary).toBe(
      '范围：当前页 · 当前已展开树形行 · 可见列 · 已授权数据（共 3 行，4 列）',
    );

    const treeAll = describeExportScope({
      isTreeMode: true,
      exportTreeScope: 'all',
      rowCount: 7,
      columnCount: 4,
    });
    expect(treeAll.scopeSummary).toBe(
      '范围：当前页 · 全部已加载树形行（含折叠子行） · 可见列 · 已授权数据（共 7 行，4 列）',
    );
  });

  it('keeps CSV export consistent with Date serialization and literal formula-looking text', () => {
    const csv = buildCsvContent(
      [{ name: '节点一', raw: '=1+1', count: 7 }],
      [
        { id: 'name', label: '名称', getValue: (r) => r.name },
        { id: 'raw', label: '表达式文本', getValue: (r) => r.raw },
        { id: 'count', label: '数量', getValue: (r) => r.count },
      ],
    );
    expect(csv).toBe('\uFEFF名称,表达式文本,数量\r\n节点一,=1+1,7');
  });
});
