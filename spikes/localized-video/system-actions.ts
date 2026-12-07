/**
 * Spike: the web client's list of system actions (Yes, No, OK, Cancel, New, Delete, ...) with their
 * numbers, read from the client's own source.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/system-actions.ts <url> <user>
 */
import { chromium } from 'playwright';
import { awaitFrame, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !password) throw new Error('usage: BC_PASSWORD=... system-actions.ts <url> <user>');

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  const frame = await awaitFrame(page, 120_000);
  await page.waitForTimeout(3000);
  const found = await frame.evaluate(() => {
    const w = window as any;
    const table = Object.keys(w).find((k) => /Chunk\w*DN$/.test(k) && typeof w[k]?.push === 'function')!;
    let req: any;
    w[table].push([[Symbol('probe')], {}, (r: unknown) => { req = r; }]);
    const out: string[] = [];
    for (const factory of Object.values(req.m) as unknown[]) {
      const source = String(factory);
      for (const m of source.matchAll(/.{0,700}LookupOk.{0,900}/g)) out.push(m[0]);
    }
    return out.slice(0, 3);
  });
  for (const f of found) console.log(f, '\n-----');
} finally {
  await browser.close();
}
