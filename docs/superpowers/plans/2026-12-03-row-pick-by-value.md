# Row Pick by Value Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The video recorder picks a list row by a value the row shows, so a recording never counts rows in a list it does not own.

**Architecture:** A `set-current-row` step with `targetRecord.where.value` is executed by the recorder itself with Playwright (read rows, click the matching one, confirm), not by Business Central's replay engine. The choice of the row from the rows read is a pure function with unit tests; the browser part is thin and was proven by a spike. Lint, the recording prompt and the Ponto recipe learn the new form.

**Tech Stack:** Bun, TypeScript, Playwright, Bun's test runner.

**Spec:** `docs/superpowers/specs/2026-12-03-row-pick-by-value-design.md`

## Global Constraints

- Work on a feature branch `feat/row-pick-by-value` cut from `main`. Commit per task. No push, merge or deploy.
- Commit messages end with the line `Claude-Session: https://claude.ai/code/session_01G2H5qSqFzQnHbvXgyW1Gbq`.
- Never run the project CLI (`bun src/cli/index.ts ...`, `bun run start`, `bun run once`). Verification is `bun test` and `bun run typecheck`.
- Never read `.env` files. Do not edit `.claude/skills/continia-*`.
- A `set-current-row` step with `relative` behaves exactly as before.
- Failure texts, verbatim: `row pick: no row shows "<value>" (<n> rows read)`; `row pick: <k> rows show "<value>"; name a value only one row has`; `row pick: no row is current after the click`; `row pick: the current row is "<first cells>", not "<value>"`.
- Match: one cell of the row shows exactly the value, compared trimmed and case-insensitive.
- Click point: right end of the matching cell, 8 px in from its right edge, vertical middle.
- Scroll limit: 40 pages.

## Review Focus

1. A value that is a prefix of another row's value (`WWB` and `WWB-USD`): only an exact cell match counts. (Task 1)
2. A row whose matching cell is empty text but another cell matches: the click goes to the cell that matched. (Task 1)
3. A numeric value in the recording (`value: 10000`): compared as text `10000`. (Task 1)
4. A step with both `relative` and `where`: lint reports it; the recorder is never asked to choose. (Task 1)
5. The same value on two rows that are on different scroll pages: the scan does not stop at the first match page and miss the second; state plainly in code and README if the builder limits the ambiguity check to the rows read up to the first match. (Task 1)

---

### Task 1: Recorder picks the row, lint knows the form

**Files:**
- Create: `src/video/row-pick.ts`
- Modify: `src/video/recorder.ts` (the step loop, before the engine plays the step), `src/video/recording.ts` (`lintRecording`), `README.md` (the video section: one short paragraph)
- Test: `tests/video/row-pick.test.ts`, `tests/video/recording.test.ts`

**Interfaces:**
- Produces, in `src/video/row-pick.ts`:

```ts
export type RowFact = { index: number; current: boolean; cells: string[] };
export type RowChoice = { ok: true; row: number; cell: number } | { ok: false; error: string };
/** The value a set-current-row step asks for, as text; undefined for a step the engine plays. */
export function rowValueOf(step: RecordingStep): string | undefined;
/** Pure: which of the rows read shows the value. `rowsRead` is the count for the message. */
export function chooseRow(rows: RowFact[], value: string, rowsRead?: number): RowChoice;
/** Pure: after the click, undefined when the current row shows the value, else the failure text. */
export function confirmRow(rows: RowFact[], value: string): string | undefined;
/** Browser part: read, scroll when needed, click, confirm. Returns the failure text or undefined. */
export async function pickRowByValue(page: Page, value: string, notes: string[]): Promise<string | undefined>;
```
  Failure texts carry the `row pick: ` prefix inside these functions.

- [ ] **Step 1: Read the spike** for the browser part that worked on a real page (do not copy it as is; it has no scrolling and no ambiguity check):
  `C:\Users\rf\AppData\Local\Temp\claude\441eeb7a626c87bb\703f491f-e472-4cfc-a551-97cb32a53b7d\scratchpad\spike-row\recorder.ts`, functions `gridRows` and `pickRowByValue`, and the block in the step loop marked `SPIKE`. Facts from the run: rows are `table.ms-nav-grid-data-table tbody tr`, the current row has `aria-selected="true"`, the first cell's text was `on` (a selection control), the matching `No.` cell held a link.

- [ ] **Step 2: Write the failing tests** in `tests/video/row-pick.test.ts`:

```ts
const rows: RowFact[] = [
  { index: 0, current: false, cells: ['on', 'GIRO', 'Giro Bank'] },
  { index: 1, current: false, cells: ['on', 'PONTO-NEW', 'Ponto Demo Bank Account'] },
  { index: 2, current: false, cells: ['on', 'WWB-EUR', 'World Wide Bank'] },
  { index: 3, current: true, cells: ['on', 'WWB-USD', 'World Wide Bank'] },
];
test('finds the row and the cell that shows the value', () => {
  expect(chooseRow(rows, 'PONTO-NEW')).toEqual({ ok: true, row: 1, cell: 1 });
});
test('compares trimmed and without case', () => {
  expect(chooseRow(rows, '  ponto-new ')).toEqual({ ok: true, row: 1, cell: 1 });
});
test('a prefix of a cell is not a match', () => {
  expect(chooseRow(rows, 'WWB')).toEqual({ ok: false, error: 'row pick: no row shows "WWB" (4 rows read)' });
});
test('two rows with the value fail instead of a guess', () => {
  expect(chooseRow(rows, 'World Wide Bank')).toEqual({ ok: false, error: 'row pick: 2 rows show "World Wide Bank"; name a value only one row has' });
});
test('the count in the message is the number of rows read while scrolling', () => {
  expect(chooseRow(rows, 'NOPE', 57)).toEqual({ ok: false, error: 'row pick: no row shows "NOPE" (57 rows read)' });
});
test('after the click the current row must show the value', () => {
  const after = rows.map((r) => ({ ...r, current: r.index === 1 }));
  expect(confirmRow(after, 'PONTO-NEW')).toBeUndefined();
  expect(confirmRow(rows, 'PONTO-NEW')).toBe('row pick: the current row is "on|WWB-USD|World Wide Bank", not "PONTO-NEW"');
  expect(confirmRow(rows.map((r) => ({ ...r, current: false })), 'PONTO-NEW')).toBe('row pick: no row is current after the click');
});
test('rowValueOf reads the value form and leaves the relative form to the engine', () => {
  expect(rowValueOf({ type: 'set-current-row', targetRecord: { where: { value: 'PONTO-NEW' } } })).toBe('PONTO-NEW');
  expect(rowValueOf({ type: 'set-current-row', targetRecord: { where: { value: 10000 } } })).toBe('10000');
  expect(rowValueOf({ type: 'set-current-row', targetRecord: { relative: 1 } })).toBeUndefined();
  expect(rowValueOf({ type: 'input', targetRecord: { where: { value: 'x' } } })).toBeUndefined();
});
```
  And in `tests/video/recording.test.ts`, for `lintRecording` (build each recording with the file's existing helper so only the row step differs, and include a `validate` step so the "no validate" rule stays quiet):

```ts
test('a row pick by value is accepted', ...);            // where.value 'PONTO-NEW' -> no problem about the step
test('a row pick by count is accepted', ...);            // relative: -6 -> no problem about the step
test('a row pick with neither form is reported', ...);   // 'step 1: set-current-row needs targetRecord.relative or targetRecord.where.value'
test('a row pick with both forms is reported', ...);     // 'step 1: set-current-row has both relative and where; use one'
test('an empty value is reported', ...);                 // where.value '' -> the "needs" message
```

- [ ] **Step 3: Run** `bun test tests/video/row-pick.test.ts tests/video/recording.test.ts`. Expected: FAIL (module not found; lint tests fail on the missing messages).

- [ ] **Step 4: Implement.**
  - `row-pick.ts`: the pure functions as the tests fix them. In `confirmRow` the "first cells" are the first three non-empty cells joined with `|`. `pickRowByValue`: read rows in the open dialog when there is one, else the page body, in the Business Central frame (`awaitFrame` from `bc-session.ts`); cell text is an input's or textarea's value when the cell holds one, else its inner text, trimmed. When nothing matches, scroll the grid one page down and read again, until a match, or two reads in a row show the same rows, or 40 pages. The ambiguity check covers the rows read so far when the first match appears; say so in a comment. Then `animateClick` (from `cursor.ts`) and `page.mouse.click` at the click point, `awaitFrame`, read again, `confirmRow`. Push one line per read to `notes` (index, a `*` for the current row, first three non-empty cells), so a failed step's log shows what was on screen.
  - `recorder.ts`: in the step loop, when `rowValueOf(step)` is defined, call `pickRowByValue` after the staging block and do not call `play` for that step; a returned text becomes `entry.error`. Nothing else in the loop changes.
  - `recording.ts`: the two lint messages.
  - `README.md`: in the section that describes the video recording, one paragraph: rows are picked by value, the recorder does that step itself, and scrolling to a row outside the view is built but not yet proven on a real long list.

- [ ] **Step 5: Run** `bun test && bun run typecheck`. Expected: all PASS, typecheck clean.

- [ ] **Step 6: Commit** `feat(video): pick a list row by the value it shows`.

---

### Task 2: Recording prompt and Ponto recipe

**Files:**
- Modify: `prompts/recording.md`, `.claude/skills/demo-external-services/recipes/ponto-assisted-setup.md`
- Test: `tests/services/demo-recipes.test.ts` (one assertion)

- [ ] **Step 1: Write the failing test** in `tests/services/demo-recipes.test.ts`:

```ts
test('the Ponto recipe tells the recorder to pick the bank account by value', () => {
  const ponto = loadRecipes().find((r) => r.name === 'ponto-assisted-setup')!;
  expect(ponto.recorderRules).toContain('PONTO-NEW');
  expect(ponto.recorderRules).toMatch(/by value/i);
});
```

- [ ] **Step 2: Run** `bun test tests/services/demo-recipes.test.ts`. Expected: the new test FAILS.

- [ ] **Step 3: `prompts/recording.md`.**
  - In the YAML examples, next to the `set-current-row` example with `relative`, add the value form from the spec (same target, `targetRecord: where: value: <key value>`), with a comment that the recorder finds the row that shows the value and clicks it.
  - Replace the rule that allows `relative` for "lists whose rows the demo fully owns: a wizard's list part, the lines of a document the recording created" with the spec's three rules: `relative` only for rows the recording itself created (the lines of a document it just made); every other list part, a wizard's list included, is picked by value; the value is the row's key and only that row shows it. Keep the sentence that `notes` say which row was meant. State the reason in one sentence: a list part can open on any row (the "Set up Bank Account" list opens on its last), so a count from the current row is a guess.
  - The existing rule to `validate` a key field after reaching a record applies to a row picked by value too; say so where that rule stands.
  - Do not change any other rule.

- [ ] **Step 4: Recipe.** In `## Recorder rules` of `ponto-assisted-setup.md` add: in the "Set up Bank Account" wizard, pick the bank account by value (`set-current-row` with `targetRecord.where.value: PONTO-NEW`), then `validate` `No.`; the list holds every bank account of the company and opens on its last row, so do not count rows. In `## Where the flow starts` add one sentence that the wizard's second step lists every bank account and the account must be picked there. Under the front matter's `proven:` line add nothing; instead append to the recipe's `## Variants` or a fitting place one dated line: `2026-12-03: replayed by the recorder to Finish on item 88846's environment, with the row picked by value.`

- [ ] **Step 5: Run** `bun test && bun run typecheck`. Expected: all PASS.

- [ ] **Step 6: Commit** `docs(video): tell the recording stage to pick rows by value`.

---

## After the plan (already agreed with the user: plan, build, deploy, fresh run)

- Merge to `main`, push, deploy to the VM.
- Fresh run of #88846 (paid, about $1): expected a video that walks "Set up Ponto" to Finish, comment with the seam line.
- Then cleanup: spike environment `24d6b398-…`, `/app/.state/spike` and `/app/.state/spike-row` in the agent container, the used environment `7179f22d-…` is left to the pruner or the user.
