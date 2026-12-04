export interface SheetTestCase {
  input: string;
  expected: string;
}

export interface ParsedSheetQuestion {
  title: string;
  statement: string;
  input_spec: string;
  output_spec: string;
  constraints: string;
  sample_input: string;
  sample_output: string;
  difficulty: 'easy' | 'medium' | 'hard';
  co_code: string;
  visible_tests: SheetTestCase[];
  hidden_tests: SheetTestCase[];
  references: Record<string, string>;
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (inQuotes) {
      if (ch === '"' && text.charAt(i + 1) === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text.charAt(i + 1) === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export async function readSpreadsheetRows(file: File): Promise<Array<Array<unknown>>> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv')) {
    return parseCsvRows(await file.text());
  }
  const { readSheet } = await import('read-excel-file/browser');
  return readSheet(file);
}

export function parsePracticeQuestionsFromRows(
  rawRows: Array<Array<unknown>>,
  defaultCo: string,
): ParsedSheetQuestion[] {
  if (rawRows.length < 2) return [];
  const headers = rawRows[0]!.map((h) => String(h ?? '').trim().toLowerCase().replace(/\s+/g, '_'));
  const headerIdx = new Map<string, number>();
  headers.forEach((h, idx) => {
    if (h) headerIdx.set(h, idx);
  });

  const getVal = (row: Array<unknown>, key: string): string => {
    const idx = headerIdx.get(key);
    if (idx === undefined) return '';
    return String(row.at(idx) ?? '').trim();
  };

  const out: ParsedSheetQuestion[] = [];
  for (const row of rawRows.slice(1)) {
    if (!row.some((c) => String(c ?? '').trim() !== '')) continue;
    const title = getVal(row, 'title');
    const statement = getVal(row, 'statement');
    if (!title || !statement) continue;

    const rawDiff = getVal(row, 'difficulty').toLowerCase();
    const difficulty: 'easy' | 'medium' | 'hard' =
      rawDiff === 'hard' ? 'hard' : rawDiff === 'medium' ? 'medium' : 'easy';

    const visible_tests: SheetTestCase[] = [];
    for (let k = 1; k <= 4; k += 1) {
      const inp = getVal(row, `visible_input_${k}`);
      const exp = getVal(row, `visible_expected_${k}`);
      if (exp !== '') visible_tests.push({ input: inp, expected: exp });
    }

    const hidden_tests: SheetTestCase[] = [];
    for (let k = 1; k <= 5; k += 1) {
      const inp = getVal(row, `hidden_input_${k}`);
      const exp = getVal(row, `hidden_expected_${k}`);
      if (exp !== '') hidden_tests.push({ input: inp, expected: exp });
    }

    if (visible_tests.length === 0 && hidden_tests.length === 0) continue;

    const references: Record<string, string> = {};
    for (const lg of ['c', 'cpp', 'java', 'python', 'rust', 'go']) {
      const code = getVal(row, `reference_${lg}`);
      if (code) references[lg] = code;
    }
    if (!references.c) {
      const fallbackRef = getVal(row, 'reference_solution');
      if (fallbackRef) references.c = fallbackRef;
    }

    out.push({
      title,
      statement,
      input_spec: getVal(row, 'input_spec'),
      output_spec: getVal(row, 'output_spec'),
      constraints: getVal(row, 'constraints'),
      sample_input: visible_tests[0]?.input ?? getVal(row, 'sample_input'),
      sample_output: visible_tests[0]?.expected ?? getVal(row, 'sample_output'),
      difficulty,
      co_code: getVal(row, 'co_code') || defaultCo || 'CO1',
      visible_tests,
      hidden_tests,
      references,
    });
  }
  return out;
}

export function buildPracticeSampleCsv(defaultCo = 'CO1'): string {
  const headers = [
    'title',
    'statement',
    'difficulty',
    'co_code',
    'visible_input_1',
    'visible_expected_1',
    'visible_input_2',
    'visible_expected_2',
    'hidden_input_1',
    'hidden_expected_1',
    'hidden_input_2',
    'hidden_expected_2',
    'reference_c',
  ];
  const rows = [
    [
      'Sum of Two Numbers',
      'Given two integers A and B, print their sum.',
      'easy',
      defaultCo,
      '3 5',
      '8',
      '10 20',
      '30',
      '100 250',
      '350',
      '-4 9',
      '5',
      '#include <stdio.h>\nint main(void) {\n  long long a, b;\n  if (scanf("%lld %lld", &a, &b) == 2) printf("%lld\\n", a + b);\n  return 0;\n}',
    ],
    [
      'Maximum in Array',
      'Given N followed by N integers, print the maximum element.',
      'medium',
      defaultCo,
      '4\n2 9 1 5',
      '9',
      '3\n-5 -2 -9',
      '-2',
      '5\n10 20 30 40 50',
      '50',
      '1\n42',
      '42',
      '#include <stdio.h>\nint main(void) {\n  int n; long long x, mx;\n  if (scanf("%d %lld", &n, &mx) != 2) return 0;\n  for (int i = 1; i < n; i++) { if (scanf("%lld", &x) == 1 && x > mx) mx = x; }\n  printf("%lld\\n", mx);\n  return 0;\n}',
    ],
  ];
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n';
}

function xmlEsc(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(idx0: number): string {
  let n = idx0 + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Generates a formatted .xlsx sample workbook with wide columns, wrapped text, bold headers,
 * and frozen header row so it opens cleanly in Excel and WPS Office.
 */
export function buildPracticeSampleXlsx(defaultCo = 'CO1'): Uint8Array {
  const rows = parseCsvRows(buildPracticeSampleCsv(defaultCo));
  const widths = [28, 48, 12, 10, 20, 20, 20, 20, 22, 20, 22, 20, 54];
  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const rowsXml = rows
    .map((r, rIdx) => {
      const styleIdx = rIdx === 0 ? 1 : 0;
      const ht = rIdx === 0 ? '24' : '90';
      const cells = r
        .map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${xmlEsc(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}" ht="${ht}" customHeight="1">${cells}</row>`;
    })
    .join('');

  const sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowsXml}</sheetData>` +
    '</worksheet>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0E5E52"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF4F1"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '</cellXfs></styleSheet>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="Practice Questions" sheetId="1" r:id="rId1"/></sheets>' +
    '</workbook>';

  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';

  const enc = new TextEncoder();
  return buildZipStore([
    { name: '[Content_Types].xml', data: enc.encode(contentTypesXml) },
    { name: '_rels/.rels', data: enc.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: enc.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(workbookRelsXml) },
    { name: 'xl/styles.xml', data: enc.encode(stylesXml) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheetXml) },
  ]);
}
