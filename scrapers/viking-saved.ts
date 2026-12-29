/** Offline preview of expanded US stateroom tables saved from Viking's Dates & Pricing pages. */
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright';
import { normalise } from '../lib/normalise.ts';
import { pricingUrls, readCard, SITE } from './viking.ts';

export async function preview(page: Page, html: string, capturedAt: Date) {
  const saved = html.slice(0, 2048).match(/<!-- saved from url=\(\d+\)(https:\/\/[^\s]+?)\s*-->/i)?.[1];
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  const canonical = await page.locator('link[rel="canonical"]').first().getAttribute('href', { timeout: 500 }).catch(() => null);
  const source = new URL(saved ?? canonical ?? 'about:blank', SITE);
  const url = source.origin + source.pathname;
  if (!pricingUrls([url.replace(/pricing\.html$/, 'index.html')]).includes(url)) {
    throw new Error('Expected an original Viking US Oceans pricing.html address in the saved page');
  }
  const itinerary = (await page.locator('h1:visible').first().innerText({ timeout: 2000 })).trim();
  const cards = page.locator('.river-cruises-table:visible');
  const expanded = cards.filter({ has: page.locator('.cruises-stateroom-table:visible') });
  const sailings = [];
  for (const card of await expanded.all()) {
    const raw = await readCard(card, url, itinerary);
    const sailing = normalise('viking', raw, capturedAt.toISOString().slice(0, 10), 'USD');
    if ('rejected' in sailing) throw new Error(sailing.rejected);
    sailings.push(sailing);
  }
  if (!sailings.length) throw new Error('No expanded cabin tables. Open More Info before saving the page.');
  return { source: url, fileModifiedAt: capturedAt, unopened: await cards.count() - sailings.length, sailings };
}

async function main(paths: string[]) {
  if (!paths.length) throw new Error('Usage: node scrapers/viking-saved.ts <saved-page.html> [...]');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block' });
    await context.route('**/*', route => route.abort());
    const pages = [];
    for (const path of paths) {
      const page = await context.newPage();
      pages.push(await preview(page, readFileSync(path, 'utf8'), statSync(path).mtime));
      await page.close();
    }
    // Saved pages can be incomplete or stale. Never write them to out/ or update the price history.
    console.log(JSON.stringify({ previewOnly: true, pages }, null, 2));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main(process.argv.slice(2));
