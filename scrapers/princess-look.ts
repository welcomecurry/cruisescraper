// Temporary: opens the public search page in ordinary Chromium and logs what it loads.
import { readPage } from '../lib/browser.ts';
import type { Scraper } from '../lib/types.ts';
export default {
  line: 'princess-look', minSailings: 1,
  async scrape(ctx) { await readPage(ctx, 'https://www.princess.com/cruise-search/results/', () => false, 3); },
} satisfies Scraper;
