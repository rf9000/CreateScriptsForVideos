import type { Page } from 'playwright';
import { awaitFrame, errorText, play, startUrl } from './bc-session.ts';
import { readButtonCaption } from './dialog.ts';
import type { RecordingStep } from './recording.ts';
import { pickRowByValue } from './row-pick.ts';

/**
 * The region of the signed-in user: how Business Central writes numbers and dates. It is a setting
 * of its own, apart from the language: a localized demo environment shows its language with the
 * region of the United States (`1,234.56`, `12/4/2026`). A video in a language shows that
 * language's formats, so the region is set off camera before the recording starts.
 *
 * Every name used here is the same on every client: the page and field by their AL names, and the
 * region by its English name, which is what the list of regions shows in every language.
 */

/** My Settings, a Microsoft system page. */
const USER_SETTINGS_PAGE = 9204;
const SETTINGS = 'User Settings';
const REGIONS = 'Windows Languages';

/** `da-DK` -> `Danish (Denmark)`: the name the list of regions shows for a language tag. */
export function regionName(language: string): string | undefined {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }).of(language);
    return name && name !== language ? name : undefined;
  } catch {
    return undefined;
  }
}

const OPEN_LIST: RecordingStep[] = [
  { type: 'invoke', target: [{ page: SETTINGS }, { field: 'Region' }], invokeType: 'AssistEdit', description: 'Open the list of regions' },
  { type: 'page-shown', source: { page: REGIONS }, modal: true, runtimeId: 'regions', description: 'The list of regions was shown' },
];
const TAKE_ROW: RecordingStep[] = [
  { type: 'invoke', target: [{ page: REGIONS, runtimeRef: 'regions' }], invokeType: 'LookupOk', description: 'Take the region' },
];

/**
 * My Settings on the client the page is signed in to. Only what says which client it is stays in the
 * address: a bookmark or filter of the page that was open belongs to another table, and Business
 * Central refuses to open My Settings with it.
 */
export function settingsUrl(current: string): string {
  const url = new URL(current);
  for (const key of [...url.searchParams.keys()]) {
    if (!KEPT_PARAMETERS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  return startUrl(url.toString(), undefined, USER_SETTINGS_PAGE);
}

const KEPT_PARAMETERS = new Set(['company', 'tenant', 'profile']);

async function playSteps(page: Page, steps: RecordingStep[]): Promise<string | undefined> {
  for (const step of steps) {
    const result = await play(page, { description: 'set the region', steps: [step] });
    const error = errorText(result.error) ?? errorText(result.fileErrors);
    if (error) return error;
  }
  return undefined;
}

/**
 * Sets the region of the signed-in user to the one of `language`, on a page that is signed in.
 * Leaves the page on My Settings' address; the caller opens its own page next. Returns what it did,
 * or why it could not: a region that is not set costs the formats, never the recording.
 */
export async function setRegion(page: Page, language: string): Promise<{ changed: boolean; note: string }> {
  const name = regionName(language);
  if (!name) return { changed: false, note: `region not set: no region name for "${language}"` };
  try {
    await page.goto(settingsUrl(page.url()));
    let frame = await awaitFrame(page);
    // The field is read-only (it is set from the list), so its value is text or an input, by client build.
    const shown = await frame.locator('[controlname="Region"]').last()
      .evaluate((el) => [...Array.from(el.querySelectorAll('input'), (i) => i.value), ...((el as HTMLElement).innerText ?? '').split(/\r?\n/)])
      .catch(() => [] as string[]);
    if (shown.some((line) => line.trim() === name)) return { changed: false, note: `region is ${name}` };

    let error = await playSteps(page, OPEN_LIST);
    if (error) return { changed: false, note: `region not set: ${error}` };
    const picked = await pickRowByValue(page, name, []);
    if (picked.error) return { changed: false, note: `region not set: ${picked.error}` };
    error = await playSteps(page, TAKE_ROW);
    if (error) return { changed: false, note: `region not set: ${error}` };

    // My Settings keeps the change only when it is closed with OK, a button of the client itself.
    frame = await awaitFrame(page);
    const ok = await readButtonCaption(frame, 'OK');
    if (!ok) return { changed: false, note: 'region not set: My Settings has no OK button' };
    await frame.getByRole('button', { name: ok, exact: true }).filter({ visible: true }).last().click();
    // The client starts again with the new region.
    await page.waitForTimeout(2000);
    await awaitFrame(page);
    return { changed: true, note: `region set to ${name}` };
  } catch (err) {
    return { changed: false, note: `region not set: ${String(err).split('\n')[0]}` };
  }
}
