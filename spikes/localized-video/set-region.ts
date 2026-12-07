/**
 * Spike: set the region of a user to the one of a language, then show how the client writes
 * numbers and dates.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/set-region.ts <url> <user> <language>
 */
import { chromium } from 'playwright';
import { awaitFrame, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';
import { setRegion } from '../../src/video/region.ts';

const [url, user, language] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !language || !password) throw new Error('usage: BC_PASSWORD=... set-region.ts <url> <user> <language>');

const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  await page.goto(startUrl(url));
  await page.fill('input[name=UserName]', user);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  await awaitFrame(page, 120_000);
  console.log(JSON.stringify(await setRegion(page, language)));
  await page.goto(startUrl(page.url(), undefined, 20));
  const frame = await awaitFrame(page, 120_000);
  await page.waitForTimeout(5000);
  const cells = await frame.locator('table.ms-nav-grid-data-table tbody td').allInnerTexts();
  console.log(JSON.stringify([...new Set(cells.map((c) => c.trim()).filter((c) => /\d[.,/-]\d/.test(c)))].slice(0, 10)));
} finally {
  await browser.close();
}
