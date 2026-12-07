/**
 * Spike: which language does the Business Central web client show, and does the browser's locale
 * decide it? Logs in with a given browser locale, opens a page, and prints what the client shows.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/language-probe.ts <url> <user> <locale> [pageId] [shot.png]
 */
import { chromium } from 'playwright';
import { awaitFrame, startUrl, VIEWPORT } from '../../src/video/bc-session.ts';

const [url, user, locale, pageId, shot] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!url || !user || !locale || !password) throw new Error('usage: BC_PASSWORD=... language-probe.ts <url> <user> <locale> [pageId] [shot.png]');

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: VIEWPORT, locale });
  const page = await context.newPage();
  await page.goto(startUrl(url, undefined, pageId));
  const userInput = page.locator('input[name=UserName]');
  if (await userInput.isVisible({ timeout: 15_000 }).catch(() => false)) {
    await userInput.fill(user);
    await page.fill('input[name=Password]', password);
    await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click('button[type=submit]')]);
  }
  if (pageId) await page.goto(startUrl(page.url(), undefined, pageId));
  const frame = await awaitFrame(page, 120_000);
  await page.waitForTimeout(3000);
  const info = await frame.evaluate(() => {
    const w = window as any;
    return {
      htmlLang: document.documentElement.lang,
      navigatorLanguage: navigator.language,
      buttons: [...document.querySelectorAll('button[title], [role=menuitem]')].map((e) => (e.getAttribute('title') || e.textContent || '').trim()).filter(Boolean).slice(0, 25),
      captions: [...document.querySelectorAll('[controlname]')].map((e) => `${e.getAttribute('controlname')} = ${(e.getAttribute('aria-label') || e.getAttribute('title') || '').trim()}`).slice(0, 15),
      dnKeys: Object.keys(w.DN ?? {}).filter((k) => /lang|cultur|locale|setting/i.test(k)),
    };
  });
  console.log(JSON.stringify({ locale, title: await page.title(), url: page.url(), ...info }, null, 2));
  const text = (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600);
  console.log('TEXT:', text);
  if (shot) await page.screenshot({ path: shot });
} finally {
  await browser.close();
}
