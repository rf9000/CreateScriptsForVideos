import { chromium } from 'playwright';
import type { Locator, Page } from 'playwright';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { animateClick, injectCursor } from './cursor.ts';
import { dismissTeachingTips, expandPages, findTarget, stage, typeVisibly, visibility } from './staging.ts';
import { awaitFrame, errorText, openSession, play } from './bc-session.ts';
import type { PlayResult } from './bc-session.ts';
import { noRowShows, pickRowByValue, rowValuesOf, sourceRowValuesOf } from './row-pick.ts';
import { answerDialog, formsText, readForms } from './dialog.ts';
import { dialogStepOf, FILES_DIR, prepareRecording, uploadStepOf } from './recording.ts';
import { giveFile } from './upload.ts';
import { shownNumber } from './formats.ts';
import { setRegion } from './region.ts';
import { SOURCE_LANGUAGE } from './translations.ts';
import type { Recording, RecordingStep, StagingHints } from './recording.ts';

/**
 * Records a demo one step at a time. BC's replay engine executes each step;
 * before it runs, the staging layer makes the target visible, the cursor glides
 * to it and text values are typed visibly. After each step the recorder holds
 * for the step's narration. Ported from spikes/replay-video/harness.ts.
 */

export type StepLog = {
  index: number;
  type: string;
  error?: string;
  cursor: 'found' | 'missing' | 'n/a';
  visibleBefore?: string;
  visibleAfter?: string;
  /** What the field shows after an input step, to spot values that didn't stick. */
  valueAfter?: string;
  /** The field shows something other than the recording typed. */
  valueMismatch?: boolean;
  staging: string[];
  typed: boolean;
  /** Where the time went: framing the shot, BC's replay, and the read-back afterwards. */
  phaseMs?: { staging: number; play: number; after: number };
  /** For a target in a grid: its row, cell position and the grid's horizontal scroll. */
  gridTarget?: Record<string, unknown>;
  /** Time spent waiting for an input's field to become editable (e.g. after the field it depends on). */
  editableWaitMs?: number;
  /** Time spent waiting for the previous narration before this step. */
  waitMs?: number;
  ms: number;
};

/**
 * Cap for each Playwright action while framing a step. Staging only polishes the shot; a field
 * it can't find (scrolled out, hidden) must not freeze the video for Playwright's 30 s default.
 */
export const STAGING_ACTION_TIMEOUT_MS = 2500;
/** Longest wait for an input's field to become editable before the step runs anyway. */
export const EDITABLE_WAIT_MS = 3000;

export type RecordOptions = {
  recording: Recording;
  hints: StagingHints;
  /** Narration clip length per step index (ms); drives the pacing. */
  holds: Map<number, number>;
  url: string;
  user: string;
  password: string;
  outDir: string;
  headed: boolean;
  /**
   * The language the recording was put in (see localize.ts), when it is not the one it was written
   * in: the user's region is set to it off camera, and shown values are read by it.
   */
  language?: string;
  /**
   * Per step that checks an enum or option field: the number the field stores for the expected
   * value (see localize.ts). A check that fails on the caption is made again with the number.
   */
  storedNumbers?: Map<number, number>;
  /** The folder of the files the recording's upload steps give. Default: `files` beside the video folder. */
  filesDir?: string;
};

export type RecordResult = {
  ok: boolean;
  videoPath?: string;
  failedStep?: number;
  error?: string;
  timing: { trimStartMs: number; steps: Array<{ stepIndex: number; startMs: number; endMs: number }> };
  steps: StepLog[];
};

/** Short pause after a visible step so the eye can follow. */
const AFTER_STEP_PAUSE_MS = 700;
/** Breath between two narration clips. */
const NARRATION_GAP_MS = 400;
/** A page that opens stays on screen at least this long before the step that closes it plays. */
export const MIN_PAGE_OPEN_MS = 3000;
/** Hold on the final state after the last narration. */
const END_TAIL_MS = 1500;
/** Quiet start on the first page, so the first narrated words don't land on the video's first frame. */
export const LEAD_IN_MS = 500;
const TYPE_DELAY_MS = 70;
/** The engine's answer to an input step on a field that cannot be edited ("Cannot input value into field because it is read-only."). */
export const READ_ONLY_INPUT = /cannot input value .*read-only/i;
const PASSIVE = new Set(['page-shown', 'page-closed', 'validate', 'wait']);

/** One step as its own recording; only the first slice carries start, or BC navigates back. */
export function sliceFor(rec: Recording, index: number): Recording {
  return {
    name: rec.name,
    description: `${rec.description} — step ${index}`,
    ...(index === 0 && rec.start ? { start: rec.start } : {}),
    steps: [rec.steps[index]!],
  };
}

/** Run cosmetic staging; a failure is noted on the step and swallowed. */
/** "50" vs "50.00", "Fixed Amount" vs "fixed amount": the same value as BC shows it. */
export function sameValue(shown: string, typed: unknown, language: string = SOURCE_LANGUAGE): boolean {
  const a = shown.trim().toLowerCase();
  const b = String(typed ?? '').trim().toLowerCase();
  if (a === b) return true;
  // A date: the same day, month and year, whatever sign the region puts between them.
  const date = (s: string) => (/^\d{1,4}([./-])\d{1,2}\1\d{1,4}$/.test(s) ? s.split(/[./-]/).map(Number).join(' ') : undefined);
  if (date(a) !== undefined && date(b) !== undefined) return date(a) === date(b);
  // "021000021" is a code, not a number: read as one, a dropped first digit would compare equal.
  const code = (s: string) => /^-?0\d/.test(s);
  if (code(a) || code(b)) return false;
  // Numbers are read the way the region of the client writes them: "1.234,56" for da-DK.
  const num = (s: string) => shownNumber(s, language);
  return a !== '' && b !== '' && !Number.isNaN(num(a)) && num(a) === num(b);
}

/** Row and cell facts for a grid target, to see which row staging picked and whether it is in view. */
async function describeGridTarget(target: Locator): Promise<Record<string, unknown> | undefined> {
  return target.evaluate((el) => {
    const row = el.closest('tr, [role=row]');
    const cell = el.closest('td, [role=gridcell]') ?? el;
    const grid = el.closest('.ms-nav-grid-horizontal-container');
    const scroller = grid ? Array.from(grid.querySelectorAll('div')).find((d) => d.scrollWidth - d.clientWidth > 10) : undefined;
    const box = cell.getBoundingClientRect();
    const view = scroller?.getBoundingClientRect();
    const attrs = (e: Element | null) => (e ? Object.fromEntries(Array.from(e.attributes).filter((a) => /^(class|aria-|data-|tabindex)/.test(a.name)).map((a) => [a.name, a.value.slice(0, 120)])) : null);
    return {
      row: attrs(row),
      rowIndexInBody: row?.parentElement ? Array.from(row.parentElement.children).indexOf(row) : -1,
      rowsInBody: row?.parentElement?.children.length ?? 0,
      cell: { x: Math.round(box.x), w: Math.round(box.width), y: Math.round(box.y) },
      gridView: view ? { x: Math.round(view.x), w: Math.round(view.width) } : null,
      scrollLeft: scroller?.scrollLeft ?? null,
      scrollWidth: scroller?.scrollWidth ?? null,
      focusedInRow: !!row && row.contains(document.activeElement),
    };
  }).catch(() => undefined);
}

export async function stageSafely<T>(fn: () => Promise<T>, notes: string[]): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    notes.push(`staging failed: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** start.pageId opens the demo's first page directly (BC's engine does not navigate to start pages). */
function startPageId(rec: Recording): number | string | undefined {
  const id = rec.start?.['pageId'];
  return typeof id === 'number' || typeof id === 'string' ? id : undefined;
}

/**
 * Pacing is driven by when the running narration ends, not by fixed holds: a
 * narrated step waits only until the previous clip has finished; unnarrated
 * steps play on under the voice.
 */
export function waitBeforeStep(narrated: boolean, nowMs: number, narrationEndsAtMs: number): number {
  return narrated ? Math.max(0, narrationEndsAtMs + NARRATION_GAP_MS - nowMs) : 0;
}

/** Visible steps get a short pause; page-shown/validate/wait are invisible and get none. */
export function pauseAfterStep(type: string): number {
  return PASSIVE.has(type) ? 0 : AFTER_STEP_PAUSE_MS;
}

/**
 * The page a step makes go away: the `runtimeId` of the `page-closed` marker that follows it
 * (before the next visible step), or the page a `close-page` step names. Undefined for a step
 * that closes nothing. A lookup's OK, a picker's Choose, a consent's "I accept" and a card's close
 * all read the same here: the recording says which page left, not how.
 */
export function pageClosedBy(steps: RecordingStep[], index: number): string | undefined {
  const step = steps[index];
  if (!step || PASSIVE.has(step.type)) return undefined;
  for (let i = index + 1; i < steps.length && PASSIVE.has(steps[i]!.type); i++) {
    const next = steps[i]!;
    if (next.type === 'page-closed' && typeof next.runtimeId === 'string') return next.runtimeId;
  }
  if (step.type !== 'close-page') return undefined;
  const ref = step.target?.find((t) => typeof t['runtimeRef'] === 'string')?.['runtimeRef'];
  return typeof ref === 'string' ? ref : undefined;
}

/**
 * How long to hold before a step that closes a page, so the page has been on screen for
 * MIN_PAGE_OPEN_MS. A page that opens and is gone within a second reads as a flicker: the viewer
 * cannot tell what it was, even when it only served to pick a value.
 */
export function waitBeforeClose(shownAtMs: number | undefined, nowMs: number): number {
  return shownAtMs === undefined ? 0 : Math.max(0, shownAtMs + MIN_PAGE_OPEN_MS - nowMs);
}

/** After the last step: let the last narration finish, then hold briefly on the result. */
export function waitAtEnd(nowMs: number, narrationEndsAtMs: number): number {
  return Math.max(0, narrationEndsAtMs - nowMs) + END_TAIL_MS;
}

async function dumpFrames(page: Page, path: string): Promise<void> {
  const parts: string[] = [];
  for (const [i, frame] of page.frames().entries()) {
    const text = await frame.locator('body').innerText({ timeout: 2000 }).catch(() => '');
    const buttons: string[] = await frame.getByRole('button').allInnerTexts().catch(() => []);
    const dialogs = await frame.locator('[role=dialog],[role=alertdialog]').count().catch(() => 0);
    // Icon buttons (expand, close) have no text, only an aria-label or title.
    const icons = await frame.locator('[role=dialog] button').evaluateAll((els) =>
      els.map((e) => e.getAttribute('aria-label') ?? e.getAttribute('title') ?? '').filter(Boolean)).catch(() => [] as string[]);
    if (icons.length) buttons.push(`[dialog icons: ${icons.join(', ')}]`);
    parts.push(`=== frame ${i} ${frame.url()}\ndialogs: ${dialogs}\nbuttons: ${buttons.map((b) => b.trim()).filter(Boolean).join(' | ')}\n${text.slice(0, 4000)}`);
  }
  // The pages and dialogs as BC's engine sees them: the names and buttons a step can target.
  const forms = await awaitFrame(page, 5000).then(readForms).then(formsText).catch((err) => `not read: ${String(err).split('\n')[0]}`);
  parts.push(`=== open pages and dialogs, bottom to top\n${forms}`);
  writeFileSync(path, parts.join('\n\n'));
}

export type PrepareLog = { steps: number; played: number; ms: number; error?: string };

/**
 * Plays the prepare steps off camera, one at a time like the steps on camera. They only move slow
 * one-time work out of the picture, so a step that fails stops the rest and is noted, never thrown:
 * the video is still recorded, only slower.
 */
export async function playPrepare(
  page: Page,
  prepare: Recording,
  log: PrepareLog,
  playStep: (page: Page, rec: Recording) => Promise<PlayResult> = play,
): Promise<void> {
  const t0 = Date.now();
  for (let index = 0; index < prepare.steps.length; index++) {
    try {
      const result = await playStep(page, sliceFor(prepare, index));
      log.error = errorText(result.error) ?? errorText(result.fileErrors);
    } catch (err) {
      log.error = `recorder: ${String(err)}`;
    }
    if (log.error) {
      log.error = `prepare step ${index}: ${log.error}`;
      break;
    }
    log.played = index + 1;
  }
  log.ms = Date.now() - t0;
  console.log(`  Prepare: ${log.played}/${log.steps} step(s) off camera in ${log.ms} ms${log.error ? ` — ${log.error}` : ''}`);
}

export async function recordDemo(opts: RecordOptions): Promise<RecordResult> {
  mkdirSync(join(opts.outDir, 'shots'), { recursive: true });
  const browser = await chromium.launch({ headless: !opts.headed });
  const steps: StepLog[] = [];
  // Names of icon-only buttons on the last page, so a missed Expand button shows its real name.
  let iconButtons: string[] = [];
  const timing: RecordResult['timing'] = { trimStartMs: 0, steps: [] };
  let failedStep: number | undefined;
  let error: string | undefined;
  let videoPath: string | undefined;
  const prepare = prepareRecording(opts.recording);
  const language = opts.language ?? SOURCE_LANGUAGE;
  const prepareLog: PrepareLog | undefined = prepare ? { steps: prepare.steps.length, played: 0, ms: 0 } : undefined;
  try {
    const profile = typeof opts.recording.start?.['profile'] === 'string' ? (opts.recording.start['profile'] as string) : undefined;
    const { context, page, videoStartedAt } = await openSession(browser, {
      url: opts.url, profile, pageId: startPageId(opts.recording), user: opts.user, password: opts.password, videoDir: opts.outDir,
      prepare: prepare && prepareLog ? (authPage) => playPrepare(authPage, prepare, prepareLog) : undefined,
      beforeStart: language !== SOURCE_LANGUAGE
        ? async (authPage) => console.log(`  ${language}: ${(await setRegion(authPage, language)).note}`)
        : undefined,
    });
    const videoStart = videoStartedAt;
    await injectCursor(page);
    page.setDefaultTimeout(STAGING_ACTION_TIMEOUT_MS);
    // Teaching tips ("About bank accounts") pop up shortly after a page loads; close them while
    // the video is still in the part that gets trimmed.
    await page.waitForTimeout(1500);
    await dismissTeachingTips(await awaitFrame(page)).catch(() => 0);
    // A start page that opens as a dialog (a wizard) is maximized before the video begins.
    if ((await expandPages(await awaitFrame(page)).catch(() => 0)) > 0) await awaitFrame(page).catch(() => {});
    await page.waitForTimeout(500);
    // Everything before the first step (loading, login landing) is trimmed from the final video.
    timing.trimStartMs = Date.now() - videoStart;
    await page.waitForTimeout(LEAD_IN_MS);

    let narrationEndsAt = 0;
    // When each page opened (by its runtimeId, ms since the video started), for the hold before it closes.
    const shownAt = new Map<string, number>();
    // When the last visible step ended: a dialog it opened has been on screen since then.
    let lastVisibleEndedAt = 0;
    for (const [index, step] of opts.recording.steps.entries()) {
      const t0 = Date.now();
      const passive = PASSIVE.has(step.type);
      const entry: StepLog = { index, type: step.type, cursor: passive ? 'n/a' : 'missing', staging: [], typed: false, ms: 0 };
      try {
        // The narration starts with the step's visuals (cursor, typing), not after them.
        const clip = opts.holds.get(index);
        if (step.type === 'page-shown' && typeof step.runtimeId === 'string') shownAt.set(step.runtimeId, Date.now() - videoStart);
        const closing = pageClosedBy(opts.recording.steps, index);
        const hold = waitBeforeClose(closing === undefined ? undefined : shownAt.get(closing), Date.now() - videoStart);
        if (hold > 0) entry.staging.push(`held ${hold} ms: the page it closes had just opened`);
        const wait = Math.max(hold, waitBeforeStep(clip !== undefined, Date.now() - videoStart, narrationEndsAt));
        entry.waitMs = wait;
        if (wait > 0) await page.waitForTimeout(wait);
        const stepStart = Date.now() - videoStart;
        if (clip !== undefined) narrationEndsAt = stepStart + clip;
        const frame = await awaitFrame(page);
        let typedTarget: Locator | undefined;
        if (step.type === 'input') {
          // A field that depends on the previous input (Amount after Split By) becomes editable only
          // when BC has processed that input; typing earlier is dropped without an error. Waited
          // before staging, so the visible typing lands in an editable field too.
          const t1 = Date.now();
          const field = await findTarget(frame, step).catch(() => undefined);
          while (field && Date.now() - t1 < EDITABLE_WAIT_MS && !(await field.isEditable({ timeout: 500 }).catch(() => false))) {
            await page.waitForTimeout(200);
          }
          entry.editableWaitMs = Date.now() - t1;
        }
        // A row named by a value it shows is picked by the recorder (look, click), not by the engine.
        const rowValue = rowValuesOf(step);
        // A Confirm, StrMenu or Message is answered by the recorder: it has no name the engine could be given.
        const dialog = dialogStepOf(step);
        // A file Business Central asks for is given by the recorder: the engine has no step for it.
        const upload = uploadStepOf(step);
        const tStaging = Date.now();
        if (!passive && !dialog && !upload) {
          // Staging only frames the shot; if it fails, the step still runs.
          await stageSafely(async () => {
            const tips = await dismissTeachingTips(frame);
            if (tips) entry.staging.push(`closed ${tips} tip(s)`);
            // Dialogs that open later (a second wizard) are maximized too.
            if (await expandPages(frame)) {
              entry.staging.push('expanded page');
              await awaitFrame(page).catch(() => {});
            }
            const staged = await stage(page, frame, step, opts.hints, () => awaitFrame(page).catch(() => {}));
            const target: Locator | undefined = staged.target;
            const r = staged.report;
            entry.staging.push(
              ...r.expanded.map((c) => `expand ${c}`),
              ...r.collapsedBack.map((c) => `collapse ${c}`),
              ...r.showMore.map((c) => `show more ${c}`),
              ...r.scrolled.map((c) => `scroll ${c}`),
              ...(r.revealed ? ['reveal'] : []),
            );
            entry.visibleBefore = await visibility(target);
            if (target && step.target?.some((t) => t['repeater'])) entry.gridTarget = await describeGridTarget(target);
            const box = target ? await target.boundingBox().catch(() => null) : null;
            // A row pick by value moves the cursor to its own row: a click shown here, on the row
            // that is current before the pick, would point at the wrong row.
            if (box && rowValue === undefined) {
              // On fields, rest the cursor near the right end so it doesn't cover the typed text.
              const onField = step.target?.some((t) => t['field']) && box.width > 60;
              await animateClick(page, onField ? box.x + box.width - 28 : box.x + box.width / 2, box.y + box.height / 2);
              entry.cursor = 'found';
            }
            // Grid cells (lines) are left to BC's engine: a value typed there and blurred only shows,
            // it isn't saved, and the next step on the row wipes it (Fixed Amount 50 -> empty).
            const inGrid = step.target?.some((t) => t['repeater']) ?? false;
            if (target && !inGrid) entry.typed = await typeVisibly(target, step, TYPE_DELAY_MS).catch(() => false);
            if (entry.typed) typedTarget = target;
          }, entry.staging);
        }

        // A value typed visibly is committed the way a user does it, by leaving the field (blur, not
        // Tab, so the current row stays). If it stuck, BC's engine must not write the same field again:
        // two writers raced, and the client's pending edit could win with an empty value.
        const tPlay = Date.now();
        let committedByTyping = false;
        if (typedTarget) {
          await typedTarget.evaluate((el) => (el as HTMLElement).blur()).catch(() => {});
          await awaitFrame(page).catch(() => {});
          const shown = await typedTarget.inputValue().catch(() => undefined);
          committedByTyping = shown !== undefined && sameValue(shown, step.value, language);
          entry.staging.push(committedByTyping ? 'typed and committed' : `typed, but the field shows "${shown ?? '?'}"; engine plays the step`);
        }
        if (rowValue !== undefined) {
          let pick = await pickRowByValue(page, rowValue, entry.staging);
          // Values put in the video's language that no row shows: the list may show them as written.
          const written = sourceRowValuesOf(step);
          if (noRowShows(pick.error) && written) {
            entry.staging.push(`${pick.error}; looking for the values as written`);
            pick = await pickRowByValue(page, written, entry.staging);
          }
          entry.error = pick.error;
          if (pick.cursor) entry.cursor = 'found';
        }
        if (dialog) {
          // Held from the end of the step that opened it, so it is never answered within a second.
          const answer = await answerDialog(page, dialog, entry.staging, (nowMs) => waitBeforeClose(lastVisibleEndedAt, nowMs - videoStart));
          entry.error = answer.error;
          if (answer.cursor) entry.cursor = 'found';
        }
        if (upload) {
          const filesDir = opts.filesDir ?? join(opts.outDir, '..', FILES_DIR);
          const answer = await giveFile(page, join(filesDir, upload.file), upload.file, entry.staging, (nowMs) => waitBeforeClose(lastVisibleEndedAt, nowMs - videoStart));
          entry.error = answer.error;
          if (answer.cursor) entry.cursor = 'found';
        }
        const enginePlaysStep = !committedByTyping && rowValue === undefined && !dialog && !upload;
        if (enginePlaysStep) {
          try {
            const result = await play(page, sliceFor(opts.recording, index));
            entry.error = errorText(result.error) ?? errorText(result.fileErrors);
            // The engine reads some enum and option fields as the number they store. The same
            // check with that number says whether the value is the expected one.
            const stored = opts.storedNumbers?.get(index);
            if (entry.error && step.type === 'validate' && stored !== undefined) {
              const again = await play(page, { ...sliceFor(opts.recording, index), steps: [{ ...step, value: stored }] });
              const second = errorText(again.error) ?? errorText(again.fileErrors);
              if (!second) {
                entry.staging.push(`value checked as its stored number ${stored}`);
                delete entry.error;
              } else {
                entry.staging.push(`checked again as the stored number ${stored}: ${second}`);
              }
            }
            // A field that cannot be typed into may already hold the value: a new record opened
            // from a list filtered on that field gets it from the filter and locks it. The same
            // step as a check says whether the value is there; then nothing is left to enter.
            if (entry.error && step.type === 'input' && READ_ONLY_INPUT.test(entry.error)) {
              const check = await play(page, { ...sliceFor(opts.recording, index), steps: [{ ...step, type: 'validate', operation: '=' }] });
              const second = errorText(check.error) ?? errorText(check.fileErrors);
              if (!second) {
                entry.staging.push('the field is read-only and already shows the value');
                delete entry.error;
              } else {
                entry.staging.push(`the field is read-only; checked for the value: ${second}`);
              }
            }
          } catch (err) {
            entry.error = `recorder: ${String(err)}`;
          }
        }
        const tAfter = Date.now();
        await awaitFrame(page).catch(() => {});
        // A page this step opened is widened at once. Left to the next step's staging, it stayed
        // small through that step's narration wait (item 88846: "Set up Ponto" for about 10 s).
        if (!entry.error) {
          const opened = await awaitFrame(page).then(expandPages).catch(() => 0);
          if (opened > 0) {
            entry.staging.push('expanded page after the step');
            await awaitFrame(page).catch(() => {});
          }
        }
        if (!entry.error && !passive && step.type !== 'navigate' && step.type !== 'invoke') {
          const after = await findTarget(await awaitFrame(page), step).catch(() => undefined);
          entry.visibleAfter = await visibility(after);
          if (after && step.type === 'input') {
            // A dropdown (enum field) shows its selected option; innerText would list every option.
            entry.valueAfter = await after
              .evaluate((el) => {
                // The target of an option field is its container; the dropdown is inside it.
                const select = el instanceof HTMLSelectElement ? el : el.querySelector('select');
                return select ? select.options[select.selectedIndex]?.text ?? '' : undefined;
              })
              .then((selected) => selected ?? after.inputValue())
              .catch(() => after.innerText())
              .catch(() => undefined);
            if (entry.valueAfter !== undefined) entry.valueMismatch = !sameValue(entry.valueAfter, step.value, language);
          }
        }
        entry.phaseMs = { staging: tPlay - tStaging, play: tAfter - tPlay, after: Date.now() - tAfter };
        await page.screenshot({ path: join(opts.outDir, 'shots', `step-${String(index).padStart(2, '0')}.png`) });
        // A failed step also keeps each frame's visible text and buttons, to diagnose without the image.
        if (entry.error) await dumpFrames(page, join(opts.outDir, 'shots', `step-${String(index).padStart(2, '0')}.txt`)).catch(() => {});
        const pause = pauseAfterStep(step.type);
        if (!entry.error && pause > 0) await page.waitForTimeout(pause);
        if (!passive) lastVisibleEndedAt = Date.now() - videoStart;
        timing.steps.push({ stepIndex: index, startMs: stepStart, endMs: Date.now() - videoStart });
      } catch (err) {
        // Anything else that breaks inside a step (BC never idle, page closed) fails that step.
        entry.error = entry.error ?? `recorder: ${String(err)}`;
      }
      entry.ms = Date.now() - t0;
      steps.push(entry);
      if (entry.error) {
        failedStep = index;
        error = entry.error;
        break;
      }
    }
    if (!error) await page.waitForTimeout(waitAtEnd(Date.now() - videoStart, narrationEndsAt));
    // Buttons in the page header and action bar (top 260 px, the FactBox toggle included), with every name BC gives them.
    iconButtons = await (await awaitFrame(page).catch(() => page.mainFrame())).locator('button:visible, [role=button]:visible').evaluateAll((els) =>
      els.filter((e) => e.getBoundingClientRect().top < 260).map((e) =>
        [e.getAttribute('aria-label'), e.getAttribute('title'), (e.textContent ?? '').trim()].filter(Boolean).join(' / ')).filter(Boolean),
    ).catch(() => [] as string[]);
    await page.close();
    videoPath = await page.video()?.path();
    await context.close();
  } catch (err) {
    error = error ?? `recorder: ${String(err)}`;
  } finally {
    await browser.close();
  }
  // Per-step timings and staging notes, for diagnosing pauses and flicker without the video.
  try {
    writeFileSync(join(opts.outDir, 'steps.json'), JSON.stringify({ trimStartMs: timing.trimStartMs, failedStep, error, prepare: prepareLog, iconButtons, steps }, null, 2));
  } catch {
    // diagnostics only
  }
  return { ok: error === undefined, videoPath, failedStep, error, timing, steps };
}
