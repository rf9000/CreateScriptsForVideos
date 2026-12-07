/**
 * Spike: which webpack module tables the web client exposes, per frame.
 *   BC_PASSWORD=... bun spikes/localized-video/globals-probe.ts <url> <user> [pageId]
 */
import { chromium } from 'playwright';
import { awaitFrame, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user, pageId] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !password) throw new Error('usage: BC_PASSWORD=... globals-probe.ts <url> <user> [pageId]');
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  await page.goto(startUrl(url, undefined, pageId));
  const userInput = page.locator('input[name=UserName]');
  if (await userInput.isVisible({ timeout: 15_000 }).catch(() => false)) {
    await userInput.fill(user);
    await page.fill('input[name=Password]', password);
    await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  }
  if (pageId) await page.goto(startUrl(page.url(), undefined, pageId));
  await awaitFrame(page, 120_000);
  for (const [i, frame] of page.frames().entries()) {
    const keys = await frame.evaluate(() => Object.keys(window).filter((k) => /webpack|chunk/i.test(k))).catch((e) => [`error ${String(e).slice(0, 60)}`]);
    const version = await frame.evaluate(() => (document.querySelector('meta[name=version]') as HTMLMetaElement | null)?.content ?? '').catch(() => '');
    console.log(`frame ${i}: ${frame.url().slice(0, 110)}\n   ${JSON.stringify(keys)} ${version}`);
  }
} finally {
  await browser.close();
}
