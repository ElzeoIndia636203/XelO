import { readSheet } from 'read-excel-file/node';
import { describe, expect, it } from 'vitest';
import {
  buildPracticeSampleCsv,
  buildPracticeSampleXlsx,
  parseCsvRows,
  parsePracticeQuestionsFromRows,
} from '../../src/lib/logic/questionSheet';

describe('questionSheet CSV/Excel helpers', () => {
  it('builds a sample CSV and parses it back into valid practice questions', () => {
    const csv = buildPracticeSampleCsv('CO2');
    const rawRows = parseCsvRows(csv);
    expect(rawRows.length).toBe(3);

    const qs = parsePracticeQuestionsFromRows(rawRows, 'CO1');
    expect(qs).toHaveLength(2);
    expect(qs[0]?.title).toBe('Sum of Two Numbers');
    expect(qs[0]?.co_code).toBe('CO2');
    expect(qs[0]?.visible_tests).toHaveLength(2);
    expect(qs[0]?.hidden_tests).toHaveLength(2);
    expect(qs[0]?.references.c).toContain('scanf');
    expect(qs[1]?.difficulty).toBe('medium');
    expect(qs[1]?.visible_tests[0]?.input).toContain('2 9 1 5');
    expect(qs[1]?.references.c).toContain('printf');
  });

  it('skips incomplete rows without title/statement or test cases', () => {
    const qs = parsePracticeQuestionsFromRows(
      [
        ['title', 'statement', 'visible_input_1', 'visible_expected_1'],
        ['', 'No title', '1', '1'],
        ['No tests', 'Statement', '', ''],
        ['Valid', 'Stmt', '5', '25'],
      ],
      'CO1',
    );
    expect(qs).toHaveLength(1);
    expect(qs[0]?.title).toBe('Valid');
  });

  it('generates a valid formatted .xlsx workbook readable by read-excel-file', async () => {
    const bytes = buildPracticeSampleXlsx('CO3');
    const rawRows = await readSheet(Buffer.from(bytes));
    const qs = parsePracticeQuestionsFromRows(rawRows, 'CO1');
    expect(qs).toHaveLength(2);
    expect(qs[0]?.title).toBe('Sum of Two Numbers');
    expect(qs[0]?.co_code).toBe('CO3');
    expect(qs[0]?.references.c).toContain('scanf');
    expect(qs[1]?.title).toBe('Maximum in Array');
    expect(qs[1]?.references.c).toContain('printf');
  });
});
