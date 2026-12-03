/// <reference lib="dom" />
import type { Frame, Locator, Page } from 'playwright';
import { animateClick } from './cursor.ts';
import { awaitFrame } from './bc-session.ts';
import { whereValueOf } from './recording.ts';
import type { RecordingStep } from './recording.ts';

/**
 * A `set-current-row` step that names its row by a value (`targetRecord.where.value`) is done by
 * the recorder, the way a person does it: look for the row that shows the value, click it. BC's
 * replay engine only plays the `relative` form. Proven on a real BC 29 wizard list (all rows in
 * view); scrolling to a row outside the view is built but not yet proven on a real long list.
 */

export type RowFact = { index: number; current: boolean; cells: string[] };
export type RowChoice = { ok: true; row: number; cell: number } | { ok: false; error: string };

/** Pages of rows read before giving up on a value that no row shows. */
const MAX_PAGES = 40;
/** Click this far in from the cell's right edge: a link, when the cell holds one, covers the text at the left. */
const CLICK_INSET_PX = 8;
/** After the click, how long the current row may take to show the value, and how often it is read. */
const CONFIRM_LIMIT_MS = 3000;
const CONFIRM_INTERVAL_MS = 250;
const ROWS ='table.ms-nav-grid-data-table tbody tr';

const norm = (s: string) => s.trim().toLowerCase();
/** The cell shows exactly the value, trimmed and without case. */
const cellShows = (cell: string, value: string) => norm(cell) === norm(value);
const shows = (row: RowFact, value: string) => row.cells.some((c) => cellShows(c, value));

/** The value a set-current-row step asks for, as text; undefined for a step the engine plays. */
export function rowValueOf(step: RecordingStep): string | undefined {
  if (step.type !== 'set-current-row') return undefined;
  // A step with both forms is reported by lint; the engine plays (or rejects) it as before.
  const record = step['targetRecord'] as { relative?: unknown } | undefined;
  if (record?.relative !== undefined) return undefined;
  return whereValueOf(step);
}

/**
 * Pure: which of the rows read shows the value. A row matches when one of its cells shows exactly
 * the value, trimmed and without case: a prefix is no match, and a number is compared as text
 * ("10000" does not match "10,000"). `rowsRead` is the count for the message.
 */
export function chooseRow(rows: RowFact[], value: string, rowsRead = rows.length): RowChoice {
  const hits = rows
    .map((r) => ({ row: r.index, cell: r.cells.findIndex((c) => cellShows(c, value)) }))
    .filter((h) => h.cell >= 0);
  if (hits.length === 0) return { ok: false, error: `row pick: no row shows "${value}" (${rowsRead} rows read)` };
  if (hits.length > 1) return { ok: false, error: `row pick: ${hits.length} rows show "${value}"; name a value only one row has` };
  return { ok: true, row: hits[0]!.row, cell: hits[0]!.cell };
}

/** The first three non-empty cells, to name a row in a message. */
const firstCells = (r: RowFact) => r.cells.map((c) => c.trim()).filter(Boolean).slice(0, 3).join('|');

/** Pure: after the click, undefined when the current row shows the value, else the failure text. */
export function confirmRow(rows: RowFact[], value: string): string | undefined {
  const current = rows.find((r) => r.current);
  if (!current) return 'row pick: no row is current after the click';
  if (!shows(current, value)) return `row pick: the current row is "${firstCells(current)}", not "${value}"`;
  return undefined;
}

/** One line per read for the step's log: index, `*` on the current row, its first cells. */
const describeRead = (label: string, rows: RowFact[]) =>
  `${label}: ${rows.map((r) => `${r.index}${r.current ? '*' : ''}:${firstCells(r)}`).join(' ; ') || '(no rows)'}`;

/** The grid rows of the open dialog when there is one, else of the page. */
async function readRows(frame: Frame): Promise<{ rows: Locator; facts: RowFact[] }> {
  const dialog = frame.locator('[role=dialog]:visible').last();
  const scope = (await dialog.count()) > 0 ? dialog : frame.locator('body');
  const rows = scope.locator(ROWS);
  const facts = await rows.evaluateAll((els) => els.map((tr, index) => ({
    index,
    current: tr.getAttribute('aria-selected') === 'true',
    // A cell's text is its input's value when it holds one (an editable cell), else what it shows.
    cells: Array.from(tr.querySelectorAll('td')).map((td) => {
      const input = td.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
      return (input ? input.value : (td as HTMLElement).innerText ?? '').trim();
    }),
  })));
  return { rows, facts };
}

/** Scroll the grid's scroll container (or the page) down by one view; BC loads the rows that come into view. */
async function scrollOnePage(rows: Locator): Promise<void> {
  await rows.first().evaluate((tr) => {
    let el: HTMLElement | null = tr.parentElement;
    while (el && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    const scroller = el ?? (document.scrollingElement as HTMLElement | null);
    scroller?.scrollBy(0, scroller.clientHeight);
  });
}

/** Browser part: read, scroll when needed, click, confirm. Returns the failure text or undefined. */
export async function pickRowByValue(page: Page, value: string, notes: string[]): Promise<string | undefined> {
  try {
    // Rows read, by their cells, for the count in the message (pages overlap after a scroll).
    const seen = new Set<string>();
    const signature = (rows: RowFact[]) => rows.map((r) => r.cells.join('\u0001')).join('\u0002');
    let read = await readRows(await awaitFrame(page));
    for (let pages = 1; ; ) {
      notes.push(describeRead(`rows read ${pages}`, read.facts));
      for (const r of read.facts) seen.add(r.cells.join('\u0001'));
      if (read.facts.some((r) => shows(r, value)) || read.facts.length === 0 || pages >= MAX_PAGES) break;
      const before = signature(read.facts);
      await scrollOnePage(read.rows);
      read = await readRows(await awaitFrame(page));
      pages++;
      // Two reads in a row with the same rows: the end of the list.
      if (signature(read.facts) === before) break;
    }
    // The loop stops at the first read with a match, and no earlier read had one, so checking this
    // read for a second match covers every row read so far. Rows further down the list, never
    // scrolled to, are not checked: a second row with the value there goes unnoticed.
    const choice = chooseRow(read.facts, value, seen.size);
    if (!choice.ok) return choice.error;

    const cell = read.rows.nth(choice.row).locator('td').nth(choice.cell);
    await cell.scrollIntoViewIfNeeded().catch(() => {});
    const box = await cell.boundingBox().catch(() => null);
    if (!box) return `row pick: the cell that shows "${value}" has no position on screen`;
    // The cell that matched, at its right end: a link in the cell (a No. drill-down) sits at the left.
    const x = box.x + box.width - CLICK_INSET_PX;
    const y = box.y + box.height / 2;
    await animateClick(page, x, y);
    await page.mouse.click(x, y);
    // BC can still report idle before it has handled the click, so one read is not the verdict:
    // read again every CONFIRM_INTERVAL_MS until the current row shows the value, and fail with the
    // last problem only when CONFIRM_LIMIT_MS has passed (the loop always reads at least once).
    const confirmStart = Date.now();
    for (let attempt = 1; ; attempt++) {
      const after = await readRows(await awaitFrame(page));
      notes.push(describeRead(`rows after the click ${attempt}`, after.facts));
      const problem = confirmRow(after.facts, value);
      if (!problem || Date.now() - confirmStart >= CONFIRM_LIMIT_MS) return problem;
      await page.waitForTimeout(CONFIRM_INTERVAL_MS);
    }
  } catch (err) {
    // A locator that times out or BC that never gets idle fails the step with a short reason.
    const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0];
    return `row pick: the browser failed: ${reason}`;
  }
}
