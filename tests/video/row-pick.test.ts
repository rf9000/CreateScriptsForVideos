import { describe, test, expect } from 'bun:test';
import { chooseRow, confirmRow, rowValueOf } from '../../src/video/row-pick.ts';
import type { RowFact } from '../../src/video/row-pick.ts';

const rows: RowFact[] = [
  { index: 0, current: false, cells: ['on', 'GIRO', 'Giro Bank'] },
  { index: 1, current: false, cells: ['on', 'PONTO-NEW', 'Ponto Demo Bank Account'] },
  { index: 2, current: false, cells: ['on', 'WWB-EUR', 'World Wide Bank'] },
  { index: 3, current: true, cells: ['on', 'WWB-USD', 'World Wide Bank'] },
];

describe('chooseRow', () => {
  test('finds the row and the cell that shows the value', () => {
    expect(chooseRow(rows, 'PONTO-NEW')).toEqual({ ok: true, row: 1, cell: 1 });
  });

  test('the cell is the one that matched, not the first cell of the row', () => {
    expect(chooseRow(rows, 'Ponto Demo Bank Account')).toEqual({ ok: true, row: 1, cell: 2 });
  });

  test('compares trimmed and without case', () => {
    expect(chooseRow(rows, '  ponto-new ')).toEqual({ ok: true, row: 1, cell: 1 });
  });

  test('a prefix of a cell is not a match', () => {
    expect(chooseRow(rows, 'WWB')).toEqual({ ok: false, error: 'row pick: no row shows "WWB" (4 rows read)' });
  });

  test('a number is compared as text: 10000 does not match 10,000', () => {
    const amounts: RowFact[] = [
      { index: 0, current: false, cells: ['10,000'] },
      { index: 1, current: false, cells: ['10000'] },
    ];
    expect(chooseRow(amounts, '10000')).toEqual({ ok: true, row: 1, cell: 0 });
  });

  test('two rows with the value fail instead of a guess', () => {
    expect(chooseRow(rows, 'World Wide Bank')).toEqual({ ok: false, error: 'row pick: 2 rows show "World Wide Bank"; name a value only one row has' });
  });

  test('the count in the message is the number of rows read while scrolling', () => {
    expect(chooseRow(rows, 'NOPE', 57)).toEqual({ ok: false, error: 'row pick: no row shows "NOPE" (57 rows read)' });
  });
});

describe('confirmRow', () => {
  test('after the click the current row must show the value', () => {
    const after = rows.map((r) => ({ ...r, current: r.index === 1 }));
    expect(confirmRow(after, 'PONTO-NEW')).toBeUndefined();
    expect(confirmRow(rows, 'PONTO-NEW')).toBe('row pick: the current row is "on|WWB-USD|World Wide Bank", not "PONTO-NEW"');
    expect(confirmRow(rows.map((r) => ({ ...r, current: false })), 'PONTO-NEW')).toBe('row pick: no row is current after the click');
  });

  test('the first cells skip empty cells', () => {
    const sparse: RowFact[] = [{ index: 0, current: true, cells: ['', 'on', ' ', 'A', 'B', 'C'] }];
    expect(confirmRow(sparse, 'X')).toBe('row pick: the current row is "on|A|B", not "X"');
  });
});

describe('rowValueOf', () => {
  test('reads the value form and leaves the relative form to the engine', () => {
    expect(rowValueOf({ type: 'set-current-row', targetRecord: { where: { value: 'PONTO-NEW' } } })).toBe('PONTO-NEW');
    expect(rowValueOf({ type: 'set-current-row', targetRecord: { where: { value: 10000 } } })).toBe('10000');
    expect(rowValueOf({ type: 'set-current-row', targetRecord: { relative: 1 } })).toBeUndefined();
    expect(rowValueOf({ type: 'input', targetRecord: { where: { value: 'x' } } })).toBeUndefined();
  });

  test('an empty value or a step that also has relative is not picked by the recorder', () => {
    expect(rowValueOf({ type: 'set-current-row', targetRecord: { where: { value: '  ' } } })).toBeUndefined();
    expect(rowValueOf({ type: 'set-current-row', targetRecord: { relative: 1, where: { value: 'PONTO-NEW' } } })).toBeUndefined();
  });
});
