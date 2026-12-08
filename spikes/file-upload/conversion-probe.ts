/**
 * Spike: does the product's file conversion get an answer on a DemoPortal environment?
 * Uses the Troubleshooting page's "Convert & Download Uploaded File" (shown on development
 * environments only): give it a bank system, a transaction type, a file type and a file, choose
 * OK, and report what the client shows next (a download, or an error).
 *
 *   BC_PASSWORD=... bun spikes/file-upload/conversion-probe.ts <url> <user> <out dir> [file] [bank system] [transaction type] [file type]
 *
 * Without a file it only reports whether the action is there and which bank systems exist.
 */
import { chromium, type Frame, type Page } from 'playwright';
import { awaitFrame, dismissStartupDialogs, errorText, play, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user, outDir, file, bankSystem, transactionType, fileType] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !outDir || !password) throw new Error('usage: BC_PASSWORD=... conversion-probe.ts <url> <user> <out dir> [file] [bank system] [transaction type] [file type]');

const TROUBLESHOOTING = 'CTS-CB Troubleshooting';
const UPLOAD = 'CTS-CB File Conv. Upload';

async function step(page: Page, s: Record<string, unknown>): Promise<string | undefined> {
  const result = await Promise.race([
    play(page, { description: 'conversion probe', steps: [s] } as never).then((r) => errorText(r.error) ?? errorText(r.fileErrors) ?? 'ok'),
    page.waitForTimeout(60_000).then(() => 'no answer in 60 s'),
  ]);
  console.log(`${String(s['description'])}: ${result}`);
  return result === 'ok' ? undefined : result;
}

async function shown(frame: Frame): Promise<unknown> {
  return frame.evaluate(() => Array.from(document.querySelectorAll('[role=dialog]')).map((d) => ({
    cls: d.className.slice(0, 80),
    text: ((d as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').slice(0, 900),
  })));
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  await awaitFrame(page, 180_000);
  await dismissStartupDialogs(page);
  if (process.env['IMPORT_SETUP']) {
    // The first Next of the Bank Account Setup imports the bank systems from Continia Online.
    await page.goto(startUrl(page.url(), undefined, 71553588));
    await awaitFrame(page, 120_000);
    await dismissStartupDialogs(page, 3000);
    await step(page, { type: 'invoke', target: [{ page: 'CTS-CB MultiBankAccAssistSetup' }, { action: 'ActionNext' }], description: 'Next: import the setup data' });
    await page.waitForTimeout(Number(process.env['IMPORT_WAIT_MS'] ?? 60_000));
    await page.screenshot({ path: `${outDir}/c0-setup.png` });
    // Walk on with the defaults, to see what the wizard asks for.
    const pending = new Set((process.env['WIZARD_INPUTS'] ?? '').split(';').filter(Boolean));
    for (let i = 1; i <= Number(process.env['WIZARD_NEXTS'] ?? 0); i++) {
      const stuck = await step(page, { type: 'invoke', target: [{ page: 'CTS-CB MultiBankAccAssistSetup' }, { action: 'ActionNext' }], description: `Next ${i}` });
      await page.waitForTimeout(6000);
      await page.screenshot({ path: `${outDir}/c0-next${i}.png` });
      if (stuck) break;
      // Inputs still to give, as `field=value` separated by `;`: each is tried on every step until
      // the step that shows its field takes it.
      for (const extra of [...pending]) {
        const [field, value] = extra.split('=');
        const failed = await step(page, { type: 'input', target: [{ page: 'CTS-CB MultiBankAccAssistSetup' }, { field }], value, description: `input ${field}` });
        if (!failed) pending.delete(extra);
        await page.waitForTimeout(2000);
      }
    }
  }
  await page.goto(startUrl(page.url(), undefined, 71553625));
  let frame = await awaitFrame(page, 120_000);
  await dismissStartupDialogs(page, 3000);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${outDir}/c1-page.png` });

  page.on('download', async (d) => {
    const to = `${outDir}/${d.suggestedFilename()}`;
    await d.saveAs(to);
    console.log('download:', to);
  });

  const opened = await step(page, { type: 'invoke', target: [{ page: TROUBLESHOOTING }, { action: 'ConvertUploadedFile' }], description: 'open the conversion dialog' });
  await page.waitForTimeout(2000);
  frame = await awaitFrame(page);
  console.log('after action:', JSON.stringify(await shown(frame)));
  await page.screenshot({ path: `${outDir}/c2-dialog.png` });
  if (opened || !file) {
    if (!opened) {
      // Which bank systems are there to choose from.
      await step(page, { type: 'invoke', target: [{ page: UPLOAD }, { field: 'BankSystemCodeField' }], invokeType: 'Lookup', description: 'open the bank systems' });
      await page.waitForTimeout(3000);
      frame = await awaitFrame(page);
      console.log('bank systems:', JSON.stringify(await shown(frame)));
      await page.screenshot({ path: `${outDir}/c3-systems.png` });
    }
  } else {
    await step(page, { type: 'input', target: [{ page: UPLOAD }, { field: 'BankSystemCodeField' }], value: bankSystem, description: 'bank system' });
    await step(page, { type: 'input', target: [{ page: UPLOAD }, { field: 'TransactionTypeField' }], value: transactionType, description: 'transaction type' });
    await step(page, { type: 'input', target: [{ page: UPLOAD }, { field: 'FileTypeField' }], value: fileType, description: 'file type' });
    await step(page, { type: 'invoke', target: [{ page: UPLOAD }, { field: 'FileNameField' }], invokeType: 'AssistEdit', description: 'ask for the file' });
    await page.waitForTimeout(2000);
    frame = await awaitFrame(page);
    await frame.locator('.fileupload-dialog input[type=file]').last().setInputFiles(file);
    await page.waitForTimeout(4000);
    await page.screenshot({ path: `${outDir}/c3-filled.png` });
    await step(page, { type: 'invoke', target: [{ page: UPLOAD }], invokeType: 'Ok', description: 'OK: convert' });
    await page.waitForTimeout(20_000);
    frame = await awaitFrame(page);
    console.log('after OK:', JSON.stringify(await shown(frame)));
    await page.screenshot({ path: `${outDir}/c4-result.png` });
  }
} finally {
  await browser.close();
}
