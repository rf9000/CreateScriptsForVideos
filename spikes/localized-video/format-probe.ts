/**
 * Spike: does the browser's locale decide how the web client writes numbers and dates? Opens the
 * general ledger entries with a given locale and prints the first cells that hold digits.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/format-probe.ts <url> <user> <locale>
 */
import { chromium } from 'playwright';
import { awaitFrame, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user, locale] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !locale || !password) throw new Error('usage: BC_PASSWORD=... format-probe.ts <url> <user> <locale>');

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT, locale })).newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  await page.goto(startUrl(page.url(), undefined, 20));
  const frame = await awaitFrame(page, 120_000);
  await page.waitForTimeout(5000);
  const cells = await frame.locator('table.ms-nav-grid-data-table tbody td').allInnerTexts();
  const withDigits = [...new Set(cells.map((c) => c.trim()).filter((c) => /\d[.,/-]\d/.test(c)))].slice(0, 12);
  console.log(JSON.stringify({ locale, htmlLang: await frame.evaluate(() => document.documentElement.lang), cells: withDigits }));
} finally {
  await browser.close();
}
