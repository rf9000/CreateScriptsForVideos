# Pick a list row by its value: design

Date: 2026-12-03
Status: approved (short design, small change)

## Intent

A recording must be able to pick the right row of a list by itself. Today the only way is
`set-current-row` with `relative: N`, "N rows from where the list opens", and the recording agent
has to guess that position. On item #88846 the guess was wrong: the "Set up Bank Account" wizard
lists every bank account of the demo company, the list opens on its last row, and "one row down"
stayed on `WWB-USD`. The recording's own `validate` step stopped it, so no wrong video was made,
but no video was made either.

A person does not count rows. A person looks for the value and clicks the row. The recorder
already controls the browser around each step, so it can do the same.

## What the spike proved (2026-12-03)

A throwaway recorder replayed the recording of #88846 against its environment `7179f22d-…`:

- The recorder read the 7 rows of the wizard's list, found `PONTO-NEW` on the third, clicked it,
  and that row became the current row. The engine's `validate` on `No.` then passed.
- The `No.` cell is a link in that list. A click at the right end of the cell selects the row and
  opens nothing.
- All 10 steps passed, through "Set up Ponto" to Finish on both wizards.

Not tested: a list long enough that the row is outside the view, and a value that two rows show.

## Goals

- A recording names the row it wants by a value the row shows. No row counting, no knowledge of
  where a list opens.
- A wrong or ambiguous pick stops the recording with a message that says what was on screen.

## Non-goals

- Walking the rows with the engine until the value matches. Only if clicking fails on a real page.
- Matching on a named column.

## Approaches

- **A. Find by value on screen, click the row. Chosen**, after the spike. Works for any list, looks
  like what a person does, and the cursor moves to the row in the video.
- **B. Walk rows with the engine until the value matches.** No click risk, but slow, the selection
  visibly steps through the list, and the engine's behaviour at the end of a list is unknown.
- **C. Filter the list part.** Already the rule for list pages. Wizard list parts often have no
  filter, so it is not general.

## Design

### Step form

```yaml
- type: set-current-row
  target:
    - page: CTS-CB MultiBankAccAssistSetup
    - part: SetupBankAccountList
    - page: CTS-CB SetupMultiBankAccList
    - repeater: BankAccountList
  targetRecord:
    where:
      value: PONTO-NEW
  description: Set current row in <caption>BankAccountList</caption>
```

The recorder does a step of this form itself. The engine is not asked to play it. A
`set-current-row` step with `relative` is played by the engine as before.

### How the recorder picks

1. Read the rows of the list that is on screen (in the open dialog when there is one): for each
   row the text of each cell (an input's value where the cell holds an input) and whether the row
   is the current one.
2. A row matches when one of its cells shows exactly the value, compared trimmed and without case.
3. No row matches: scroll the list down by one page of rows and read again, until a row matches or
   two reads in a row show the same rows (the end of the list), or 40 pages were read.
4. Exactly one row matches: move the demo cursor to the right end of the matching cell, click
   there, wait for Business Central to be idle, read the rows again, and confirm that the current
   row shows the value.

### Failures

Each fails the step, with the rows that were seen in the step's log:

- `row pick: no row shows "<value>" (<n> rows read)`
- `row pick: <k> rows show "<value>"; name a value only one row has`
- `row pick: no row is current after the click`
- `row pick: the current row is "<first cells>", not "<value>"`

### Rules for the recording agent (`prompts/recording.md`)

- `relative` is only for rows the recording itself created, such as the lines of a document it
  just made. Every other list part, a wizard's list included, is picked by value.
- The value must be one only that row shows: its key (`No.`, `Code`).
- A `validate` on the key field directly after the pick stays mandatory.

### Lint

`lintRecording` reports a `set-current-row` step that has neither `targetRecord.relative` (a
number) nor `targetRecord.where.value` (a non-empty string or a number), and one that has both.

### Ponto recipe

Recorder rules gain: pick the bank account in the "Set up Bank Account" list by value
(`PONTO-NEW`); the list holds every bank account of the company and opens on its last row.

## My calls

- Match on any cell of the row, not on a named column. Two matching rows fail instead of a guess.
- Click at the right end of the cell (8 px in), as in the spike.
- Scrolling for rows outside the view is built but stays unproven until a recording meets a long
  list; the code comment and the README say so.

## Left to the builder

- How the scroll is done (wheel on the grid, or scrolling the last read row into view).
- Where the pure parts live, as long as the choice of the row from the read rows is a pure,
  unit-tested function and the browser part is thin.
