/** For sites that only load their sailings inside a page: open it in ordinary Chromium and keep the JSON it loads. */
import { RefusedError, sleep, UnexpectedResponseError } from './http.ts';
import type { Context } from './types.ts';

export interface PageAnswer { url: string; json: any }

export async function readPage(
  ctx: Context, url: string, wanted: (answer: PageAnswer) => boolean, scrolls = 10,
): Promise<PageAnswer[]> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    const kept: PageAnswer[] = [], other: string[] = [];
    page.on('response', async res => {
      if (!res.ok() || !(res.headers()['content-type'] ?? '').includes('json')) return;
      const json = await res.json().catch(() => null);
      const answer = { url: res.url(), json };
      if (json && wanted(answer)) kept.push(answer);
      else other.push(new URL(res.url()).host + new URL(res.url()).pathname);
    });
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const host = new URL(url).host;
    if (res && [401, 403].includes(res.status())) throw new RefusedError(`${host} refused the page (${res.status()})`);
    await sleep(8_000);
    for (let i = 0; i < scrolls; i++) { await page.keyboard.press('End'); await sleep(1_500); }
    if (!kept.length) {
      // Say what the page did load, so a changed site can be fixed from the log alone.
      ctx.log(`page "${await page.title()}" at ${page.url()} (${res?.status()}) loaded: ${[...new Set(other)].slice(0, 40).join(', ') || 'no JSON'}`);
      throw new UnexpectedResponseError(`${host}: the page loaded no sailings this scraper recognises`);
    }
    return kept;
  } finally {
    await browser.close();
  }
}
