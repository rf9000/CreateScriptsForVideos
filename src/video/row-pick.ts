/// <reference lib="dom" />
import type { Frame, Locator, Page } from 'playwright';
import { animateClick, glideCursor } from './cursor.ts';
import { awaitFrame } from './bc-session.ts';
import { SCROLLERS } from './staging.ts';
import { whereValuesOf } from './recording.ts';
import type { RecordingStep } from './recording.ts';

/**
 * A `set-current-row` step that names its row by a value (`targetRecord.where.value`) is done by
 * the recorder, the way a person does it: look for the row that shows the value, click it. BC's
 * replay engine only plays the `relative` form. Proven on a real BC 29 wizard list (all rows in
 * view). When no row in view shows the value, the list is scrolled to its top and then down a page
 * at a time; that scrolling is built but not yet proven on a real long list.
 */

/** A visible grid row: `grid` is its table's position among the grid tables in scope, `index` its position in that table. */
export type RowFact = { grid: number; index: number; current: boolean; cells: string[] };
export type RowChoice =
  | { ok: true; grid: number; row: number; cell: number; current: boolean }
  | { ok: false; error: string };
/** What a pick did: the failure text (undefined on success), and whether the demo cursor moved to the row. */
export type RowPick = { error: string | undefined; cursor: boolean };

/** Pages of rows read before giving up on a value that no row shows. */
const MAX_PAGES = 40;
/** Scrolls to the top before the list is taken to be at its top. */
const MAX_TOP_SCROLLS = 8;
/** Click this far in from the cell's right edge: a link, when the cell holds one, covers the text at the left. */
const CLICK_INSET_PX = 8;
/** After the click, how long the current row may take to show the value, and how often it is read. */
const CONFIRM_LIMIT_MS = 3000;
const CONFIRM_INTERVAL_MS = 250;
/** After a scroll, a short pause for BC to start loading the rows that came into view (as staging does). */
const SCROLL_SETTLE_MS = 300;
const TABLES = 'table.ms-nav-grid-data-table';
const ROWS = 'tbody tr';

const norm = (s: string) => s.trim().toLowerCase();
/**
 * How a cell is compared with the value. `exact` keeps the case, `loose` ignores it. A list is
 * searched with `exact` first, all the way down, and with `loose` only when no row matched: the
 * currency `EUR` has the description "Euro", and a pick of the row `EURO` must not stop there
 * (item 83383).
 */
export type Match = 'exact' | 'loose';
/** The cell shows exactly the value, trimmed; without case when `match` is `loose`. */
const cellShows = (cell: string, value: string, match: Match = 'loose') =>
  match === 'exact' ? cell.trim() === value.trim() : norm(cell) === norm(value);
const shows = (row: RowFact, value: string, match: Match = 'loose') => row.cells.some((c) => cellShows(c, value, match));
/** The row shows every one of the values, each in a cell of its own or the same. */
const showsAll = (row: RowFact, values: string[], match: Match = 'loose') => values.every((v) => shows(row, v, match));
/** The values as they are named in a message. */
const named = (values: string[]) => values.map((v) => `"${v}"`).join(' and ');

/** The values a set-current-row step asks for, as text; undefined for a step the engine plays. */
export function rowValuesOf(step: RecordingStep): string[] | undefined {
  if (step.type !== 'set-current-row') return undefined;
  // A step with both forms is reported by lint; the engine plays (or rejects) it as before.
  const record = step['targetRecord'] as { relative?: unknown } | undefined;
  if (record?.relative !== undefined) return undefined;
  return whereValuesOf(step);
}

/**
 * The values as the recording was written, when the step's values were put in another language
 * (`where.sourceValue`, set by the localizing). A list can show the written text where the
 * language's caption was expected: a caption with no translation, a value that is a key and only
 * looks like a caption.
 */
export function sourceRowValuesOf(step: RecordingStep): string[] | undefined {
  return rowValuesOf(step) === undefined ? undefined : whereValuesOf(step, 'sourceValue');
}

/** The pick failed because no row shows the values (not because several do, or the browser failed). */
export const noRowShows = (error: string | undefined): boolean => error?.startsWith('row pick: no row shows') === true;

/**
 * Pure: which of the rows read shows the values, in any grid. A row matches when it shows every
 * value, each exactly in one of its cells, trimmed: a prefix is no match, and a number is compared
 * as text ("10000" does not match "10,000"). Rows that show the values in their own case win; the
 * case is ignored only when no row does. The cell clicked is the one that shows the first value.
 * `rowsRead` is the count for the message.
 */
export function chooseRow(rows: RowFact[], value: string | string[], rowsRead = rows.length): RowChoice {
  const values = typeof value === 'string' ? [value] : value;
  const hitsFor = (match: Match) => rows
    .filter((r) => showsAll(r, values, match))
    .map((r) => ({ r, cell: r.cells.findIndex((c) => cellShows(c, values[0]!, match)) }));
  const exact = hitsFor('exact');
  const hits = exact.length > 0 ? exact : hitsFor('loose');
  if (hits.length === 0) return { ok: false, error: `row pick: no row shows ${named(values)} (${rowsRead} rows read)` };
  if (hits.length > 1) {
    return { ok: false, error: `row pick: ${hits.length} rows show ${named(values)}; name a value only one row has, or a list of values that only one row has together` };
  }
  const { r, cell } = hits[0]!;
  return { ok: true, grid: r.grid, row: r.index, cell, current: r.current };
}

/** The first three non-empty cells, to name a row in a message. */
const firstCells = (r: RowFact) => r.cells.map((c) => c.trim()).filter(Boolean).slice(0, 3).join('|');

/** Pure: after the click, undefined when the current row of the matched grid shows the values, else the failure text. */
export function confirmRow(rows: RowFact[], value: string | string[], grid: number): string | undefined {
  const values = typeof value === 'string' ? [value] : value;
  const current = rows.find((r) => r.grid === grid && r.current);
  if (!current) return 'row pick: no row is current after the click';
  if (!showsAll(current, values)) return `row pick: the current row is "${firstCells(current)}", not ${named(values)}`;
  return undefined;
}

/** One line per read for the step's log: index (with its grid when not the first), `*` on the current row, its first cells. */
const describeRead = (label: string, rows: RowFact[]) =>
  `${label}: ${rows.map((r) => `${r.grid ? `g${r.grid}/` : ''}${r.index}${r.current ? '*' : ''}:${firstCells(r)}`).join(' ; ') || '(no rows)'}`;

/**
 * The visible grid rows of the open dialog when there is one, else of the page. Outside a dialog
 * BC keeps the page behind an open card in the DOM; its hidden grids and rows are not read.
 */
async function readRows(frame: Frame): Promise<{ tables: Locator; facts: RowFact[] }> {
  const dialog = frame.locator('[role=dialog]:visible').last();
  const scope = (await dialog.count()) > 0 ? dialog : frame.locator('body');
  const tables = scope.locator(TABLES);
  const facts = await tables.evaluateAll((els, rowSel) => {
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    return els.flatMap((table, grid) => !visible(table) ? [] : Array.from(table.querySelectorAll(rowSel)).flatMap((tr, index) => !visible(tr) ? [] : [{
      grid,
      index,
      current: tr.getAttribute('aria-selected') === 'true',
      // A cell's text is its input's value when it holds one (an editable cell), else what it shows.
      cells: Array.from(tr.querySelectorAll('td')).map((td) => {
        const input = td.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
        return (input ? input.value : (td as HTMLElement).innerText ?? '').trim();
      }),
    }]));
  }, ROWS);
  return { tables, facts };
}

/**
 * Scroll the grid to its top, or down by one view; BC loads the rows that come into view. The
 * grid's own scroller (as staging finds it) is preferred, else the nearest scrolling ancestor, else
 * the page. Returns whether the scroller moved.
 */
async function scrollGrid(table: Locator, to: 'top' | 'down'): Promise<boolean> {
  return table.evaluate((tableEl, { to, scrollers }) => {
    const canScroll = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;
    const ancestor = (accept: (el: HTMLElement) => boolean) => {
      let el: HTMLElement | null = tableEl.parentElement;
      while (el && !accept(el)) el = el.parentElement;
      return el;
    };
    const scroller =
      ancestor((el) => el.matches(scrollers) && canScroll(el)) ??
      ancestor((el) => canScroll(el) && /auto|scroll/.test(getComputedStyle(el).overflowY)) ??
      (document.scrollingElement as HTMLElement | null);
    if (!scroller) return false;
    const before = scroller.scrollTop;
    if (to === 'top') scroller.scrollTop = 0;
    else scroller.scrollBy(0, scroller.clientHeight);
    return scroller.scrollTop !== before;
  }, { to, scrollers: SCROLLERS });
}

/** Read after a scroll: a short pause for BC to start loading, then wait for it to be idle. */
async function readAfterScroll(page: Page): Promise<{ tables: Locator; facts: RowFact[] }> {
  await page.waitForTimeout(SCROLL_SETTLE_MS);
  return readRows(await awaitFrame(page));
}

/** Browser part: read, scroll when needed, click (unless the row is already current), confirm. */
export async function pickRowByValue(page: Page, value: string | string[], notes: string[]): Promise<RowPick> {
  const values = typeof value === 'string' ? [value] : value;
  let cursor = false;
  try {
    // Rows read, by their grid and cells, for the count in the message (pages overlap after a scroll).
    const seen = new Set<string>();
    const key = (r: RowFact) => `${r.grid}\u0003${r.cells.join('\u0001')}`;
    const signature = (rows: RowFact[]) => rows.map(key).join('\u0002');
    let pages = 1;
    const record = (label: string, rows: RowFact[]) => {
      notes.push(describeRead(label, rows));
      for (const r of rows) seen.add(key(r));
    };
    // The first read never scrolls: a row in view is picked as it stands.
    let read = await readRows(await awaitFrame(page));
    record(`rows read ${pages}`, read.facts);
    // The list is scanned for the value in its own case first, and without case only when the
    // whole list has no such row.
    for (const match of ['exact', 'loose'] as const) {
      const found = (rows: RowFact[]) => rows.some((r) => showsAll(r, values, match));
      if (found(read.facts) || read.facts.length === 0) break;
      if (match === 'loose') notes.push('no row shows the value in its own case; scanning again without case');
      // A list can open on any row (the "Set up Bank Account" list opens on its last), so the scan
      // starts at the top of the list and goes down from there.
      const grid = read.facts[0]!.grid;
      const limit = pages + MAX_PAGES;
      // One scroll to the top is not always the top: BC loads the rows above and the view ends up
      // below them (item 83383: a list of 161 rows opened on its last row, and the first scroll
      // stopped 13 rows short). Scroll again until the scroller no longer moves and the rows stay.
      for (let attempt = 0; attempt < MAX_TOP_SCROLLS; attempt++) {
        const before = signature(read.facts);
        const moved = await scrollGrid(read.tables.nth(grid), 'top');
        read = await readAfterScroll(page);
        if (!moved && signature(read.facts) === before) break;
        pages++;
        record(`rows read at the top ${pages}`, read.facts);
      }
      while (!found(read.facts) && read.facts.length > 0 && pages < limit) {
        const before = signature(read.facts);
        await scrollGrid(read.tables.nth(grid), 'down');
        read = await readAfterScroll(page);
        pages++;
        record(`rows read ${pages}`, read.facts);
        // Two reads in a row with the same rows: the end of the list.
        if (signature(read.facts) === before) break;
      }
      if (found(read.facts)) break;
    }
    // The scan stops at the first read with a match, and no earlier read had one, so checking this
    // read for a second match covers every row read so far. Rows further down the list, never
    // scrolled to, are not checked: a second row with the value there goes unnoticed.
    const choice = chooseRow(read.facts, values, seen.size);
    if (!choice.ok) return { error: choice.error, cursor };

    const cell = read.tables.nth(choice.grid).locator(ROWS).nth(choice.row).locator('td').nth(choice.cell);
    await cell.scrollIntoViewIfNeeded().catch(() => {});
    const box = await cell.boundingBox().catch(() => null);
    if (!box) return { error: `row pick: the cell that shows "${values[0]}" has no position on screen`, cursor };
    // The cell that matched, at its right end: a link in the cell (a No. drill-down) sits at the left.
    const x = box.x + box.width - CLICK_INSET_PX;
    const y = box.y + box.height / 2;
    if (choice.current) {
      // A click on the current row's editable cell can open a lookup or start editing: point, don't click.
      await glideCursor(page, x, y);
      notes.push('already current');
      return { error: undefined, cursor: true };
    }
    await animateClick(page, x, y);
    cursor = true;
    await page.mouse.click(x, y);
    // BC can still report idle before it has handled the click, so one read is not the verdict:
    // read again every CONFIRM_INTERVAL_MS until the current row of the matched grid shows the
    // value, and fail with the last problem only when CONFIRM_LIMIT_MS has passed (the loop always
    // reads at least once).
    const confirmStart = Date.now();
    for (let attempt = 1; ; attempt++) {
      const after = await readRows(await awaitFrame(page));
      notes.push(describeRead(`rows after the click ${attempt}`, after.facts));
      const problem = confirmRow(after.facts, values, choice.grid);
      if (!problem || Date.now() - confirmStart >= CONFIRM_LIMIT_MS) return { error: problem, cursor };
      await page.waitForTimeout(CONFIRM_INTERVAL_MS);
    }
  } catch (err) {
    // A locator that times out or BC that never gets idle fails the step with a short reason.
    const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0];
    return { error: `row pick: the browser failed: ${reason}`, cursor };
  }
}
