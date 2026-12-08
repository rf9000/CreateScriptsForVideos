/**
 * Spike: can the recorder answer Business Central's "choose a file" dialog (AL `UploadIntoStream`)?
 * Opens a page whose field asks for a file, triggers the upload, and reports what the web client
 * shows and which way of giving the file works.
 *
 *   BC_PASSWORD=... bun spikes/file-upload/upload-probe.ts <url> <user> <file> <mode> [pageId] [page name] [field name]
 *
 * mode: `engine` triggers the upload with a page-scripting step, `click` with a real click.
 *
 * Result (BC 29, mode `engine`, page 71553658, 2026-12-08):
 * - The page-scripting step that triggers the upload returns at once (145 ms); it does not wait
 *   for the file.
 * - The client then shows a dialog with class `fileupload-dialog` ("Drop a file here to upload, or
 *   click here to browse", Cancel) that holds one hidden `input[type=file]`.
 * - `setInputFiles` on that input gives the file: the dialog closes, the AL code goes on and the
 *   field shows the file name. No browser file chooser opens.
 * - A page-scripting step played after it works as usual.
 * Not tested: what the product does with the file afterwards (the conversion call).
 */
import { chromium, type Frame } from 'playwright';
import { awaitFrame, dismissStartupDialogs, errorText, play, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user, file, mode = 'engine', pageId = '71553658', pageName = 'CTS-CB File Conv. Upload', fieldName = 'FileNameField'] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !file || !password) throw new Error('usage: BC_PASSWORD=... upload-probe.ts <url> <user> <file> <engine|click> [pageId] [page] [field]');

async function facts(frame: Frame): Promise<unknown> {
  return frame.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input[type=file]')).map((i) => ({
      id: i.id, name: (i as HTMLInputElement).name, cls: i.className, visible: (i as HTMLElement).offsetParent !== null,
      accept: (i as HTMLInputElement).accept, multiple: (i as HTMLInputElement).multiple,
    }));
    const dialogs = Array.from(document.querySelectorAll('[role=dialog]')).map((d) => ({
      cls: d.className.slice(0, 120),
      text: ((d as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
      buttons: Array.from(d.querySelectorAll('button,[role=button]')).map((b) => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean).slice(0, 12),
    }));
    return { inputs, dialogs };
  });
}

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  await awaitFrame(page, 180_000);
  await dismissStartupDialogs(page);
  await page.goto(startUrl(page.url(), undefined, pageId));
  let frame = await awaitFrame(page, 120_000);
  await dismissStartupDialogs(page, 3000);
  await page.waitForTimeout(2000);
  console.log('opened:', JSON.stringify(await facts(frame)));
  await page.screenshot({ path: `${file}.1-opened.png` });

  let chooserSeen = false;
  page.on('filechooser', () => { chooserSeen = true; });

  const started = Date.now();
  if (mode === 'engine') {
    const step = { type: 'invoke', target: [{ page: pageName }, { field: fieldName }], invokeType: 'AssistEdit', description: 'ask for the file' };
    const result = await Promise.race([
      play(page, { description: 'upload probe', steps: [step] } as never).then((r) => ({ returned: true, error: errorText(r.error) ?? errorText(r.fileErrors) })),
      page.waitForTimeout(20_000).then(() => ({ returned: false, error: undefined as string | undefined })),
    ]);
    console.log('engine step:', JSON.stringify(result), `${Date.now() - started} ms`);
  } else {
    const field = frame.locator(`[controlname="${fieldName}"]`).last();
    console.log('field html:', (await field.evaluate((el) => el.outerHTML).catch((e) => String(e))).slice(0, 1500));
    const assist = field.locator('button, [role=button], a').last();
    await assist.click({ timeout: 10_000 }).catch((e) => console.log('click failed:', String(e).split('\n')[0]));
  }
  await page.waitForTimeout(3000);
  frame = await awaitFrame(page);
  console.log('after trigger:', JSON.stringify(await facts(frame)), 'chooser seen:', chooserSeen);
  await page.screenshot({ path: `${file}.2-asked.png` });

  const input = frame.locator('input[type=file]');
  const count = await input.count();
  console.log('file inputs:', count);
  if (count > 0) {
    await input.last().setInputFiles(file);
    await page.waitForTimeout(5000);
    frame = await awaitFrame(page);
    console.log('after file:', JSON.stringify(await facts(frame)));
    const shown = await frame.locator(`[controlname="${fieldName}"]`).last()
      .evaluate((el) => [...Array.from(el.querySelectorAll('input'), (i) => i.value), (el as HTMLElement).innerText]).catch((e) => [String(e)]);
    console.log('field shows:', JSON.stringify(shown));
    await page.screenshot({ path: `${file}.3-given.png` });
    if (mode === 'engine') {
      const check = await Promise.race([
        play(page, { description: 'after upload', steps: [{ type: 'validate', target: [{ page: pageName }, { field: fieldName }], operation: 'is', value: file.split(/[\\/]/).pop(), description: 'the file name is shown' }] } as never)
          .then((r) => ({ returned: true, error: errorText(r.error) ?? errorText(r.fileErrors) })),
        page.waitForTimeout(20_000).then(() => ({ returned: false, error: undefined as string | undefined })),
      ]);
      console.log('engine step after upload:', JSON.stringify(check));
    }
  }
} finally {
  await browser.close();
}
