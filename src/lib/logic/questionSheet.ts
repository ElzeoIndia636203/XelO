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
    ],
  ];
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n';
}
