import { describe, test, expect } from 'bun:test';
import { chooseRow, confirmRow, rowValueOf } from '../../src/video/row-pick.ts';
import type { RowFact } from '../../src/video/row-pick.ts';

const rows: RowFact[] = [
  { grid: 0, index: 0, current: false, cells: ['on', 'GIRO', 'Giro Bank'] },
  { grid: 0, index: 1, current: false, cells: ['on', 'PONTO-NEW', 'Ponto Demo Bank Account'] },
  { grid: 0, index: 2, current: false, cells: ['on', 'WWB-EUR', 'World Wide Bank'] },
  { grid: 0, index: 3, current: true, cells: ['on', 'WWB-USD', 'World Wide Bank'] },
];

/** A second grid in scope (the list behind a card, a second part), with its own current row. */
const twoGrids: RowFact[] = [
  { grid: 0, index: 0, current: false, cells: ['GIRO', 'Giro Bank'] },
  { grid: 0, index: 1, current: true, cells: ['WWB-USD', 'World Wide Bank'] },
  { grid: 1, index: 0, current: true, cells: ['10000', 'Bank fees'] },
  { grid: 1, index: 1, current: false, cells: ['PONTO-NEW', 'Ponto Demo Bank Account'] },
];

describe('chooseRow', () => {
  test('finds the row and the cell that shows the value', () => {
    expect(chooseRow(rows, 'PONTO-NEW')).toEqual({ ok: true, grid: 0, row: 1, cell: 1, current: false });
  });

  test('the cell is the one that matched, not the first cell of the row', () => {
    expect(chooseRow(rows, 'Ponto Demo Bank Account')).toEqual({ ok: true, grid: 0, row: 1, cell: 2, current: false });
  });

  test('compares trimmed and without case', () => {
    expect(chooseRow(rows, '  ponto-new ')).toEqual({ ok: true, grid: 0, row: 1, cell: 1, current: false });
  });

  test('a row that shows the value in its own case wins over one that differs in case (item 83383)', () => {
    const currencies: RowFact[] = [
      { grid: 0, index: 0, current: false, cells: ['EUR', 'Euro', 'Covered', ''] },
      { grid: 0, index: 1, current: false, cells: ['EURO', 'Euro (legacy code)', 'Published under another code', 'EUR'] },
    ];
    expect(chooseRow(currencies, 'EURO')).toEqual({ ok: true, grid: 0, row: 1, cell: 0, current: false });
    // Only the other-case row in view: still a match, the scan decides whether to look further first.
    expect(chooseRow(currencies.slice(0, 1), 'EURO')).toEqual({ ok: true, grid: 0, row: 0, cell: 1, current: false });
  });

  test('a prefix of a cell is not a match', () => {
    expect(chooseRow(rows, 'WWB')).toEqual({ ok: false, error: 'row pick: no row shows "WWB" (4 rows read)' });
  });

  test('a number is compared as text: 10000 does not match 10,000', () => {
    const amounts: RowFact[] = [
      { grid: 0, index: 0, current: false, cells: ['10,000'] },
      { grid: 0, index: 1, current: false, cells: ['10000'] },
    ];
    expect(chooseRow(amounts, '10000')).toEqual({ ok: true, grid: 0, row: 1, cell: 0, current: false });
  });

  test('two rows with the value fail instead of a guess', () => {
    expect(chooseRow(rows, 'World Wide Bank')).toEqual({ ok: false, error: 'row pick: 2 rows show "World Wide Bank"; name a value only one row has' });
  });

  test('the count in the message is the number of rows read while scrolling', () => {
    expect(chooseRow(rows, 'NOPE', 57)).toEqual({ ok: false, error: 'row pick: no row shows "NOPE" (57 rows read)' });
  });

  test('says when the matched row is already the current row', () => {
    expect(chooseRow(rows, 'WWB-USD')).toEqual({ ok: true, grid: 0, row: 3, cell: 1, current: true });
  });

  test('names the grid that holds the match', () => {
    expect(chooseRow(twoGrids, 'PONTO-NEW')).toEqual({ ok: true, grid: 1, row: 1, cell: 0, current: false });
  });

  test('a value that rows of two grids show is ambiguous', () => {
    const both: RowFact[] = [...twoGrids, { grid: 0, index: 2, current: false, cells: ['PONTO-NEW', 'Ponto'] }];
    expect(chooseRow(both, 'PONTO-NEW')).toEqual({ ok: false, error: 'row pick: 2 rows show "PONTO-NEW"; name a value only one row has' });
  });
});

describe('confirmRow', () => {
  test('after the click the current row must show the value', () => {
    const after = rows.map((r) => ({ ...r, current: r.index === 1 }));
    expect(confirmRow(after, 'PONTO-NEW', 0)).toBeUndefined();
    expect(confirmRow(rows, 'PONTO-NEW', 0)).toBe('row pick: the current row is "on|WWB-USD|World Wide Bank", not "PONTO-NEW"');
    expect(confirmRow(rows.map((r) => ({ ...r, current: false })), 'PONTO-NEW', 0)).toBe('row pick: no row is current after the click');
  });

  test('the first cells skip empty cells', () => {
    const sparse: RowFact[] = [{ grid: 0, index: 0, current: true, cells: ['', 'on', ' ', 'A', 'B', 'C'] }];
    expect(confirmRow(sparse, 'X', 0)).toBe('row pick: the current row is "on|A|B", not "X"');
  });

  test('judges the current row of the matched grid, not of another grid', () => {
    const after = twoGrids.map((r) => (r.grid === 1 ? { ...r, current: r.index === 1 } : r));
    expect(confirmRow(after, 'PONTO-NEW', 1)).toBeUndefined();
    // Grid 1 not yet moved: its own current row is the verdict, not grid 0's.
    expect(confirmRow(twoGrids, 'PONTO-NEW', 1)).toBe('row pick: the current row is "10000|Bank fees", not "PONTO-NEW"');
  });

  test('a current row in another grid does not count', () => {
    const none = twoGrids.map((r) => (r.grid === 1 ? { ...r, current: false } : r));
    expect(confirmRow(none, 'PONTO-NEW', 1)).toBe('row pick: no row is current after the click');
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
