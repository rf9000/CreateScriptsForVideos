import type { Frame, Page } from 'playwright';
import { awaitFrame } from './bc-session.ts';
import { animateClick } from './cursor.ts';

/**
 * Answers Business Central's request for a file from the computer (AL `UploadIntoStream`, also
 * behind `File Management`'s `BLOBImport`). The step that triggers it returns at once; the web
 * client then shows a dialog of its own ("Drop a file here to upload, or click here to browse")
 * that holds a hidden file input. Giving the file to that input is what choosing it in the
 * browser's file window does: the dialog closes and the AL code goes on with the file.
 *
 * The dialog is found by its class, which is the same in every language. BC's page-scripting
 * engine has no step for it, so the recorder does this itself (see spikes/file-upload).
 */

/** The web client's own upload dialog. */
const UPLOAD_DIALOG = '.fileupload-dialog';
/** How long the dialog may take to open after the step that asks for the file. */
export const UPLOAD_DIALOG_WAIT_MS = 10_000;
/** How long Business Central may take to read the file and close the dialog. */
const UPLOAD_DONE_WAIT_MS = 60_000;
const POLL_MS = 250;

export type UploadAnswer = { error?: string; cursor: boolean };

async function dialogFrame(page: Page): Promise<Frame | undefined> {
  const frame = await awaitFrame(page).catch(() => undefined);
  for (const f of [...(frame ? [frame] : []), ...page.frames().filter((x) => x !== frame)]) {
    if ((await f.locator(UPLOAD_DIALOG).count().catch(() => 0)) > 0) return f;
  }
  return undefined;
}

/**
 * Gives `path` to the open upload dialog. `holdMs` says how long to leave the dialog on screen
 * first, so the viewer sees what is asked. Returns an error when no dialog opened or it stayed open.
 */
export async function giveFile(
  page: Page,
  path: string,
  name: string,
  notes: string[],
  holdMs: (seenAtMs: number) => number = () => 0,
): Promise<UploadAnswer> {
  const limit = Date.now() + UPLOAD_DIALOG_WAIT_MS;
  let frame = await dialogFrame(page);
  while (!frame && Date.now() < limit) {
    await page.waitForTimeout(POLL_MS);
    frame = await dialogFrame(page);
  }
  if (!frame) return { error: `no file was asked for: the upload dialog did not open for "${name}"`, cursor: false };
  const dialog = frame.locator(UPLOAD_DIALOG).last();
  const title = await dialog.evaluate((el) => ((el as HTMLElement).innerText ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '').catch(() => '');
  notes.push(`upload dialog "${title.slice(0, 120)}"`);
  const hold = holdMs(Date.now());
  if (hold > 0) {
    notes.push(`held ${hold} ms: the upload dialog had just opened`);
    await page.waitForTimeout(hold);
  }
  // The cursor goes to the place a user clicks to browse; the file window itself is never shown.
  let cursor = false;
  const zone = await dialog.locator('button, [role=button]').first().boundingBox().catch(() => null);
  if (zone) {
    await animateClick(page, zone.x + zone.width / 2, zone.y + zone.height / 2).catch(() => {});
    cursor = true;
  }
  const input = dialog.locator('input[type=file]').last();
  if ((await input.count().catch(() => 0)) === 0) return { error: 'the upload dialog has no file input', cursor };
  try {
    await input.setInputFiles(path);
  } catch (err) {
    return { error: `the file "${name}" could not be given: ${String(err).split('\n')[0]}`, cursor };
  }
  const done = Date.now() + UPLOAD_DONE_WAIT_MS;
  while (Date.now() < done) {
    await page.waitForTimeout(POLL_MS);
    if (!(await dialogFrame(page))) {
      notes.push(`gave the file "${name}"`);
      await awaitFrame(page).catch(() => {});
      return { cursor };
    }
  }
  return { error: `the upload dialog stayed open after the file "${name}" was given`, cursor };
}
