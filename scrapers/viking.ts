/** Viking Oceans US. Only the expanded stateroom table ties an available cabin to a cruise fare. */
import type { Locator, Page, Response } from 'playwright';
import { RefusedError, sleep } from '../lib/http.ts';
import type { Cabin, Context, RawSailing, Scraper } from '../lib/types.ts';

export const SITE = 'https://www.vikingcruises.com';

export function pricingUrls(links: string[]): string[] {
  const urls = new Set<string>();
  for (const link of links) {
    const url = new URL(link, SITE);
    const match = url.pathname.match(/^\/oceans\/cruise-destinations\/([\w-]+)\/[\w-]+\/index\.html$/);
    if (url.origin !== SITE || !match || ['specialty', 'ocean-river-voyages'].includes(match[1]!)) continue;
    urls.add(SITE + url.pathname.replace(/index\.html$/, 'pricing.html'));
  }
  return [...urls].sort();
}

interface Details {
  url: string;
  itinerary: string;
  direction: string;
  travelDates: string;
  ship: string;
  rows: string[][];
}

function iso(day: string, year: number) {
  const ms = Date.parse(day + ', ' + year + ' UTC');
  if (!Number.isFinite(ms)) throw new Error('Bad Viking date: ' + day);
  const date = new Date(ms);
  if (date.getUTCDate() !== Number(day.split(' ')[1])) throw new Error('Invalid Viking date: ' + day);
  return date.toISOString().slice(0, 10);
}

export function parseSailing(details: Details): RawSailing {
  const { url, itinerary, direction, travelDates, ship, rows } = details;
  const dates = travelDates.match(/^([A-Za-z]+ \d{1,2})(?:, (\d{4}))?\s*[-–]\s*([A-Za-z]+ \d{1,2}), (\d{4})$/);
  const ports = direction.split(' to ');
  if (!dates || !/^Viking [\w -]+$/.test(ship) || ports.length !== 2 || !itinerary) {
    throw new Error('Incomplete Viking sailing: ' + travelDates + ' ' + ship);
  }
  const year = Number(dates[4]);
  const returnDate = iso(dates[3]!, year);
  let sailDate = iso(dates[1]!, Number(dates[2] ?? year));
  if (!dates[2] && sailDate > returnDate) sailDate = iso(dates[1]!, year - 1);
  if (sailDate >= returnDate) throw new Error('Invalid Viking dates: ' + travelDates);

  const fares: RawSailing['fares'] = [];
  const gone = new Set<Cabin>(), uncertain = new Set<Cabin>();
  for (const row of rows) {
    const name = row[0]?.split('\n')[0]?.trim() ?? '';
    const cabin = /\bSUITE\b/i.test(name) ? 'SUITE' : /\bVERANDA\b/i.test(name) ? 'BALCONY' : null;
    if (!cabin || row.length !== 5) continue;
    const status = row[4]!.trim().toUpperCase();
    if (status === 'SOLD OUT') { gone.add(cabin); continue; }
    if (!/^(AVAILABLE|LIMITED AVAILABILITY|\d+ LEFT)$/.test(status)) { uncertain.add(cabin); continue; }
    // The second column holds the cruise fare. Air and offers have their own columns.
    const price = row[1]!.trim().match(/^(?:Actual Price\s*\$[\d,]+\s*)?(?:Discounted Price\s*)?\$([\d,]+)$/i);
    if (!price) throw new Error('Unrecognised Viking US cruise fare: ' + row[1]);
    fares.push({ cabin, price: price[1], currency: 'USD' });
  }
  const soldOut = [...gone].filter(c => !uncertain.has(c) && !fares.some(f => f.cabin === c));
  if (!fares.length && !soldOut.length) throw new Error('No Viking stateroom prices or availability');
  return {
    code: new URL(url).pathname.split('/').at(-2) + '-' + ship.toLowerCase().replaceAll(' ', '-'),
    sailDate, returnDate, itinerary, ship, ports, departurePort: ports[0], bookingUrl: url, fares, soldOut,
  };
}

// Give Viking enough to trace the refusal without logging cookies or query strings.
function refusal(response: Response) {
  const { origin, pathname } = new URL(response.url());
  const headers = response.headers();
  const id = headers['x-amz-cf-id'];
  const trace = id && /^[a-zA-Z0-9_+=/-]{1,128}$/.test(id) ? ' CloudFront request ID ' + id : '';
  return new RefusedError('Viking refused ' + origin + pathname + ' (' + response.status() + ') at ' + new Date().toISOString() + trace);
}

async function visit(page: Page, url: string) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  if (response && [401, 403].includes(response.status())) throw refusal(response);
  if (!response?.ok() || new URL(page.url()).origin !== SITE) throw new Error('Could not read Viking US page: ' + url);
}

export async function readCard(card: Locator, url: string, itinerary: string): Promise<RawSailing> {
  const direction = (await card.innerText()).split('\n').find(line => line.includes(' to '))?.trim();
  if (!direction) throw new Error('Missing Viking direction on ' + url);
  const table = card.locator('.cruises-stateroom-table:visible');
  const details = await card.locator('.river-cruises-details').innerText();
  const travelDates = details.match(/TRAVEL DATES\s+([^\n]+)/i)?.[1]?.trim() ?? '';
  const ship = details.split('\n').map(s => s.trim()).find(s => /^Viking /.test(s)) ?? '';
  const rows = await table.locator('tr:visible').evaluateAll(trs =>
    trs.map(tr => Array.from((tr as HTMLTableRowElement).cells, cell => cell.innerText.trim())));
  if (!rows.some(row => /^CRUISE FARE/i.test(row[1] ?? '') && /^AVAILABILITY/i.test(row[4] ?? ''))) {
    throw new Error('Viking fare columns changed on ' + url);
  }
  return parseSailing({ url, itinerary, direction, travelDates, ship, rows });
}

/** Viking initially shows ten departures and appends more as the visitor scrolls. */
async function readItinerary(page: Page, url: string, outOfTime: () => boolean): Promise<RawSailing[]> {
  const cards = page.locator('.river-cruises-table:visible');
  await cards.first().waitFor({ timeout: 20_000 });
  const itinerary = (await page.locator('h1:visible').first().innerText()).trim();
  const result: RawSailing[] = [];
  let index = 0;
  while (!outOfTime()) {
    const count = await cards.count();
    for (; index < count; index++) {
      if (outOfTime()) throw new Error('Time budget reached during ' + itinerary);
      const card = cards.nth(index);
      const table = card.locator('.cruises-stateroom-table:visible');
      if (!await table.count()) {
        await card.getByRole('button', { name: /More information\. See details/i }).click({ timeout: 5000 });
      }
      await table.waitFor({ timeout: 10_000 });
      result.push(await readCard(card, url, itinerary));
      await sleep(400);
    }
    await page.keyboard.press('End');
    try {
      await cards.nth(index).waitFor({ timeout: 4000 });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') return result;
      throw error;
    }
  }
  throw new Error('Time budget reached during ' + itinerary);
}

export async function readViking(page: Page, ctx: Context) {
  // The shared runner publishes partial reads. Discard all staged fares on a refusal,
  // even when earlier itineraries already met the minimum sailing count.
  const staged: RawSailing[] = [];
  try {
    await collectViking(page, ctx, staged);
  } catch (error) {
    if (!(error instanceof RefusedError)) staged.forEach(ctx.add);
    throw error;
  }
  staged.forEach(ctx.add);
}

async function collectViking(page: Page, ctx: Context, staged: RawSailing[]) {
  let refused: RefusedError | undefined;
  page.on('response', response => {
    if (new URL(response.url()).origin === SITE && ['xhr', 'fetch'].includes(response.request().resourceType())
      && [401, 403].includes(response.status())) refused = refusal(response);
  });
  await visit(page, SITE + '/oceans/sitemap.html');
  const urls = pricingUrls(await page.locator('a[href*="/oceans/cruise-destinations/"]').evaluateAll(
    links => links.map(link => (link as HTMLAnchorElement).href)));
  if (!urls.length) throw new Error('No Viking ocean itineraries found');
  let read = 0;
  ctx.coverage(read, urls.length);
  let misses = 0;
  for (const url of urls) {
    if (refused) throw refused;
    if (ctx.outOfTime()) throw new Error('Time budget reached');
    try {
      await visit(page, url);
      const sailings = await readItinerary(page, url, () => !!refused || ctx.outOfTime());
      if (refused) throw refused;
      staged.push(...sailings);
      ctx.coverage(++read, urls.length);
      misses = 0;
    } catch (error) {
      if (refused) throw refused;
      if (error instanceof RefusedError || ctx.outOfTime() || ++misses >= 3) throw error;
      ctx.log(url + ': ' + (error as Error).message);
    }
  }
  if (read !== urls.length) throw new Error('Incomplete Viking read: ' + read + ' of ' + urls.length);
}

export default {
  line: 'viking', minSailings: 100, priceBasis: 'Viking US special cruise fare, double occupancy',
  async scrape(ctx) {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      await readViking(await browser.newPage({ locale: 'en-US', userAgent: 'fare-checker/2.0' }), ctx);
    } finally {
      await browser.close();
    }
  },
} satisfies Scraper;
