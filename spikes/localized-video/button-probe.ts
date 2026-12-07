/**
 * Spike: what does the web client know about a dialog's buttons and a page's built-in actions
 * besides their caption? Opens a bank account card, asks to delete it, and prints every plain
 * property of the buttons of the Confirm (it is then answered No) and of the card's actions.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/button-probe.ts <url> <user> <bank account no.>
 */
import { chromium } from 'playwright';
import { awaitFrame, play, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';
import { readForms } from '../../src/video/dialog.ts';

const [url, user, no] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !no || !password) throw new Error('usage: BC_PASSWORD=... button-probe.ts <url> <user> <bank account no.>');

const dump = () => {
  const w = window as any;
  const { container, dependency, lib } = w.__demoFormModules;
  const manager = container.tryResolve(dependency.FormManager);
  const plain = (c: any) => {
    const out: Record<string, unknown> = { ctor: c?.constructor?.name };
    for (let o = c; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const k of Object.getOwnPropertyNames(o)) {
        if (k in out) continue;
        let v: unknown;
        try { v = c[k]; } catch { continue; }
        if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
      }
    }
    return out;
  };
  return (manager.interactiveForms as any[]).map((form) => {
    const actions: unknown[] = [];
    const walk = (c: any, depth: number) => {
      if (!c || depth > 14) return;
      if (c instanceof lib.ActionControl && (!form.designName || /^Control_|^$/.test(c.designName ?? '') || c.systemAction)) actions.push(plain(c));
      for (const child of c.children ?? []) walk(child, depth + 1);
    };
    walk(form, 0);
    return { form: form.designName ?? '(dialog)', caption: form.caption, actions: actions.slice(0, 12) };
  });
};

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  const target = new URL(startUrl(page.url(), undefined, 370));
  target.searchParams.set('filter', `'No.' IS '${no}'`);
  await page.goto(target.toString().replaceAll('+', '%20'));
  let frame = await awaitFrame(page, 120_000);
  await page.waitForTimeout(4000);
  await readForms(frame);
  console.log('PAGE', JSON.stringify(await frame.evaluate(dump), null, 1).slice(0, 6000));
  const card = { page: 'Bank Account Card' };
  const r = await play(page, { description: 'probe', steps: [{ type: 'invoke', target: [card, { action: 'Control_Delete' }], invokeType: 'Delete', description: 'delete' }] });
  console.log('PLAY', JSON.stringify(r).slice(0, 300));
  await page.waitForTimeout(1500);
  frame = await awaitFrame(page);
  await readForms(frame);
  console.log('DIALOG', JSON.stringify((await frame.evaluate(dump)).at(-1), null, 1).slice(0, 6000));
  await frame.getByRole('button').filter({ visible: true }).last().click().catch(() => {});
} finally {
  await browser.close();
}
