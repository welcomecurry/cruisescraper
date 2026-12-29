/**
 * Holland America and Seabourn share one search index, and it answers in the currency it is asked for: US and Canadian
 * dollars, pounds, Australian dollars and euros. Both lines have one site for Europe, with the same euro price for every
 * country. New Zealand's edition shows US dollars, so it is left out.
 */
import { existsSync, readFileSync } from 'node:fs';
import { eachLimit, fetchText } from './http.ts';
import { isType, linkedData } from './ld.ts';
import { EURO, MARKETS, type Market } from './markets.ts';
import type { Context, LineFile, RawSailing } from './types.ts';

export const HAL_GROUP_MARKETS: Market[] = ['US', 'CA', 'GB', 'AU', ...EURO];

/** What the search is asked with, and the folder of the site that country's visitors get. */
export function edition(market: Market) {
  const own = EURO.includes(market) ? 'EU' : market;
  const { currency } = MARKETS[market];
  return { currency, site: `en/${own.toLowerCase()}`, query: `country=${market}&locale=en_${own}&currencyCode=${currency}`,
    headers: { locale: `en_${own}`, country: market, currencyCode: currency } };
}

/** Pages read for their ports in one go. Both lines have over 800, so the first days fill them in bit by bit. */
const PAGES = 300;
/** ".../find-a-cruise/a7e07b/d738": all dates of a7e07b call at the same ports. */
const tripOf = (url: string | null | undefined) => url?.split('/').at(-2) ?? '';

/** The ports a cruise's page tells search engines, the first one included. */
export const pagePorts = (html: string): string[] => (linkedData(html).find(n => isType(n, 'TouristTrip'))?.itinerary?.itemListElement ?? [])
  .map((s: any) => s.item?.name).filter((n: unknown) => typeof n === 'string' && !/^(at sea|days? at sea|cross)/i.test(n))
  .map((n: string) => n.replace(/^(scenic )?cruising (in |the )?/i, '')).filter((n: string, i: number, all: string[]) => n !== all[i - 1]);

/**
 * The search has no ports of call, only the cruise pages do. They rarely change, so the ones saved before are used, and
 * pages are only read for the rest. Other countries' files need none: the app takes them from the US one.
 */
export async function withPorts(ctx: Context, line: string, sailings: RawSailing[], saved = `data/latest/${line}.json`): Promise<RawSailing[]> {
  if (ctx.market !== 'US') return sailings;
  const known = new Map<string, unknown[]>();
  const before = existsSync(saved) ? (JSON.parse(readFileSync(saved, 'utf8')) as LineFile).sailings : [];
  for (const s of before) if (s.ports.length) known.set(tripOf(s.bookingUrl), s.ports);
  const missing = new Map(sailings.filter(s => s.bookingUrl && !known.has(tripOf(s.bookingUrl))).map(s => [tripOf(s.bookingUrl), s.bookingUrl!]));
  try {
    await eachLimit([...missing].slice(0, PAGES), 2, 400, async ([trip, url]) => { known.set(trip, pagePorts(await fetchText(url))); }, ctx.outOfTime);
  } catch (e) {
    ctx.log(`ports: ${(e as Error).message}`); // the prices are more important
  }
  ctx.log(`ports are missing for ${missing.size} trips, before reading up to ${PAGES} pages`);
  return sailings.map(s => ({ ...s, ports: known.get(tripOf(s.bookingUrl)) ?? [] }));
}
