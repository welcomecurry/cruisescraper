/**
 * Viking Ocean, direct public fares by country (per guest sharing).
 * The public finder embeds the same itinerary results displayed by the site.
 * Its Dates & Pricing page requests /Core/DnPCruiseFullInfo?v=11 using the
 * ordinary anonymous visit's verification token and cookies. One such read
 * returns all sailing dates/directions and room-type summaries for an itinerary.
 * No browser, booking request, logged-in session, or image download is needed.
 */
import { fetchText, RefusedError, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Cabin, RawFare, RawSailing, Scraper, Stop } from '../lib/types.ts';
import type { Market } from '../lib/markets.ts';

export const VIKING_EDITIONS = {
  US: { site: 'https://www.vikingcruises.com', currency: 'USD', ids: ['US'],
    basis: 'Viking US special cruise-only fare per person double occupancy, lowest available room-type summary; airfare excluded' },
  CA: { site: 'https://www.vikingcruisescanada.com', currency: 'CAD', ids: ['CA'],
    basis: 'Viking Canada special cruise-only fare per person double occupancy, lowest available room-type summary; airfare excluded' },
  GB: { site: 'https://www.vikingcruises.co.uk', currency: 'GBP', ids: ['GB', 'UK'],
    basis: 'Viking UK advertised fare per person double occupancy, lowest available room-type summary; different inclusions (flights and gratuities)' },
  AU: { site: 'https://www.vikingcruises.com.au', currency: 'AUD', ids: ['AU'],
    basis: 'Viking Australia advertised fare per person double occupancy, lowest available room-type summary; offer-specific flight and gratuity inclusions' },
} as const;
export type VikingMarket = keyof typeof VIKING_EDITIONS;
const editionOf = (market: Market) => {
  if (!Object.hasOwn(VIKING_EDITIONS, market)) throw new UnexpectedResponseError(`Viking does not have a verified website edition for ${market}`);
  return VIKING_EDITIONS[market as VikingMarket];
};
const SEARCH_PATH = '/oceans/search-cruises/index.html';
const PRICING_PATH = '/oceans/Core/DnPCruiseFullInfo?v=11';
const USER_AGENT = 'fare-checker/2.0';
const PACE = 1500;
type Hit = {
  Id?: string; TcmId: string; VoyageName: string; Direction: string; Days: number; PageUrl: string;
  Cities: string[]; Regions: string[]; ItineraryDays: string[]; ItineraryTcmId?: string;
  PromoItineraryTcmId?: string;
};
type Summary = {
  typeName: string; availability: string; priceRange: string; lowestCruisePrice: number;
};
type Voyage = {
  DepartureDateString: string; Ship: string; PackageCode: string; CruiseName: string;
  sailingKey: string; cruiseDirection: string; cruiseDirectionCode: string;
  cruiseDurationWithYear: string; shipType: string; year: string;
  soldOut: boolean; availableSuiteTypes: string[]; stateroomSummary: Summary[];
};
type Answer = {
  cruiseId: string; cruises: Voyage[]; cruiseSoldOutFlag: boolean; cruiseErrorFlag: boolean;
  errors?: unknown[]; RedirectUrl?: string | null;
};

/** Parse JSON data in the page without executing any of the site's scripts. */
export function embeddedObject(html: string, marker: RegExp): any {
  const m = marker.exec(html);
  if (!m || m.index === undefined) throw new UnexpectedResponseError('Viking page has no finder data; the site may have changed');
  const start = m.index + m[0].length;
  if (html[start] !== '{') throw new UnexpectedResponseError('Viking finder data is not a JSON object');
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); }
      catch { throw new UnexpectedResponseError('Viking finder JSON could not be parsed'); }
    }
  }
  throw new UnexpectedResponseError('Viking finder JSON is incomplete');
}

export function readSearch(html: string, market: VikingMarket = 'US'): { hits: Hit[]; offerCode: string } {
  const model = embeddedObject(html, /window\.app\.superfac\.viewModel\s*=\s*/);
  const value = model.PageData?.Value;
  const results: Hit[] = value?.Results;
  if (model.PageData?.Success !== true || !Array.isArray(results) || !results.length
      || results.some(r => !r.TcmId || !r.VoyageName || !r.PageUrl || !r.Direction)) {
    throw new UnexpectedResponseError('Viking returned no complete public itineraries');
  }
  const edition = editionOf(market);
  // Every sale-price identifier names the market AND currency. Do not accept a
  // redirect, missing identity, USD fallback or a currency-converted estimate.
  if (results.some(r => !r.Id || !edition.ids.some(country => r.Id!.includes(`/${country}/${edition.currency}/`)))) {
    throw new UnexpectedResponseError(`Viking finder did not confirm the ${market}/${edition.currency} price edition`);
  }
  if (!results.every(r => /^\/oceans\/cruise-destinations\//.test(r.PageUrl))) {
    throw new UnexpectedResponseError('Viking finder returned a non-ocean itinerary');
  }
  if (typeof value.CurrentPromoCode !== 'string' || !value.CurrentPromoCode) {
    throw new UnexpectedResponseError('Viking finder no longer supplies the current public offer');
  }
  // The same response publishes an ItemList count for search engines.
  for (const script of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const ld = JSON.parse(script[1]!);
      if (ld['@type'] === 'ItemList' && ld.name === 'Find A Cruise' &&
          Number.isInteger(ld.numberOfItems) && ld.numberOfItems !== results.length) {
        throw new UnexpectedResponseError(`Viking finder has ${results.length} of ${ld.numberOfItems} itinerary templates`);
      }
    } catch (e) {
      if (e instanceof UnexpectedResponseError) throw e;
    }
  }
  const hits = [...new Map(results.map(r => [r.TcmId, r])).values()];
  if (hits.length !== results.length) throw new UnexpectedResponseError('Viking finder returned duplicate itinerary IDs');
  return { hits, offerCode: value.CurrentPromoCode };
}

export function pricingPage(hit: Hit, market: VikingMarket = 'US'): URL {
  const site = editionOf(market).site;
  const u = new URL(hit.PageUrl, site);
  // The itinerary navigation uses the same public route and query on pricing.html.
  if (u.origin !== site || !u.pathname.startsWith('/oceans/cruise-destinations/') || !u.pathname.endsWith('/index.html')) {
    throw new UnexpectedResponseError('Viking finder yielded an unexpected pricing path');
  }
  u.pathname = u.pathname.replace(/\/index\.html$/, '/pricing.html');
  return u;
}

export function cabinFor(type: string): Cabin | null {
  if (/suite/i.test(type)) return 'SUITE';
  if (/veranda|balcony/i.test(type)) return 'BALCONY';
  return null;
}

const available = (v: string) => /^(?:available|limited availability|\d+\s+left|guaranteed|guarantee|gty)$/i.test(v.trim());
const unavailable = (v: string) => /^(?:sold out|wait\s*list(?:ed)?|unavailable|not available)$/i.test(v.trim());
// A bare dollar sign is only accepted in a previously verified local edition.
// A distinct currency prefix is never relabelled as a different market.
export function localPrice(v: string, market: VikingMarket): number | null {
  const prefixes: Record<VikingMarket, RegExp> = {
    US: /^(?:US\s*\$|USD\s*\$?|\$)\s*([\d,]+)(?:\.(\d{2}))?$/i,
    CA: /^(?:CA\s*\$|C\$|CAD\s*\$?|\$)\s*([\d,]+)(?:\.(\d{2}))?$/i,
    GB: /^(?:£|GBP\s*£?)\s*([\d,]+)(?:\.(\d{2}))?$/i,
    AU: /^(?:AU\s*\$|A\$|AUD\s*\$?|\$)\s*([\d,]+)(?:\.(\d{2}))?$/i,
  };
  const m = v.trim().match(prefixes[market]);
  if (!m) return null;
  const amount = Number(m[1]!.replaceAll(',', '') + (m[2] ? '.' + m[2] : ''));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** Room filter summaries are the displayed price, unlike the unspecific header from-price.
 * Never map that unspecific lead price to a balcony or assume a missing category is sold out. */
export function parseFares(s: Voyage, market: VikingMarket = 'US'): { fares: RawFare[]; soldOut?: Cabin[] | 'all' } {
  if (s.soldOut === true) return { fares: [], soldOut: 'all' };
  if (!Array.isArray(s.stateroomSummary) || !Array.isArray(s.availableSuiteTypes)) {
    throw new UnexpectedResponseError('Viking sailing has no room-type availability summary');
  }
  const fares: RawFare[] = [], gone: Cabin[] = [];
  for (const row of s.stateroomSummary) {
    const cabin = cabinFor(row.typeName ?? '');
    if (!cabin || typeof row.availability !== 'string') continue;
    if (unavailable(row.availability)) { gone.push(cabin); continue; }
    if (!available(row.availability) || !s.availableSuiteTypes.includes(row.typeName)) continue;
    const price = localPrice(row.priceRange ?? '', market);
    // Viking's filter sorts by lowestCruisePrice but displays priceRange.
    // If they disagree do not publish an ambiguous fare.
    if (price !== null && price === row.lowestCruisePrice) fares.push({ cabin, price, currency: editionOf(market).currency });
  }
  return { fares, ...(gone.length && { soldOut: gone }) };
}

export function isoDeparture(v: string): string {
  if (!/^\d{8}$/.test(v ?? '')) throw new UnexpectedResponseError('Viking sailing has no exact departure date');
  return v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6, 8);
}
export function isoReturn(v: string): string | null {
  const last = v?.match(/([A-Za-z]{3,9} \d{1,2},? \d{4}|\d{1,2} [A-Za-z]{3,9},? \d{4})\s*$/)?.[1];
  if (!last) return null;
  const d = Date.parse(last + ' UTC');
  return Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : null;
}
export function portsFromDirection(direction: string): string[] {
  const round = direction.match(/^(?:round\s*trip\s+(?:from\s+)?)(.+)$/i)?.[1];
  if (round) return [round.trim()];
  const parts = direction.split(/\s+to\s+/i).map(p => p.trim()).filter(Boolean);
  return parts.length === 2 ? parts : [];
}
const sea = (p: string) => /^(?:at sea|sea day|sail the .*|cruise the .*|scenic cruising|cruising)$/i.test(p);
export function scheduleOf(hit: Hit): Stop[] {
  return (hit.ItineraryDays ?? []).flatMap(line => {
    const m = /^Day\s+(\d+):\s*(.+)$/i.exec(line);
    if (!m) return [];
    return [{ day: Number(m[1]), port: sea(m[2]!) ? null : m[2]!.trim() }];
  });
}
function templateYear(hit: Hit): string | null {
  return hit.ItineraryTcmId?.match(/^(\d{4})-/)?.[1] ?? null;
}
const sameDirection = (a: string, b: string) => a.toLocaleLowerCase().replace(/\s+/g, ' ').trim() === b.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
export function parseSailing(hit: Hit, v: Voyage, market: VikingMarket = 'US'): RawSailing {
  if (!v.sailingKey || !v.PackageCode || !v.cruiseDirection || !v.shipType) throw new UnexpectedResponseError('Viking sailing missing stable identity or ship');
  const sailDate = isoDeparture(v.DepartureDateString), returnDate = isoReturn(v.cruiseDurationWithYear);
  const nights = returnDate ? Math.round((Date.parse(returnDate) - Date.parse(sailDate)) / 86400000) : null;
  const direction = portsFromDirection(v.cruiseDirection);
  // The finder advertises one direction/year's day-by-day itinerary. Never
  // reverse it or copy it over a differently routed/dated departure.
  const same = sameDirection(hit.Direction, v.cruiseDirection) && templateYear(hit) === sailDate.slice(0, 4);
  const schedule = same ? scheduleOf(hit) : [];
  const ports = same && schedule.length ? schedule.flatMap(s => s.port ?? []).filter((p, i, list) => p !== list[i - 1]) : direction;
  const booking = pricingPage(hit, market);
  booking.searchParams.set('year', sailDate.slice(0, 4));
  booking.searchParams.set('dnpYear', sailDate.slice(0, 4));
  // Viking's own pricing page expands a specific sailing by its PackageCode.
  booking.searchParams.set('voyageId', v.PackageCode);
  return {
    code: v.sailingKey, sailDate, returnDate, nights: nights !== null && nights > 0 ? nights : null,
    ship: v.shipType, itinerary: v.CruiseName || hit.VoyageName,
    departurePort: direction[0] ?? (same ? ports[0] : undefined),
    region: hit.Regions?.join(' / '), ports,
    ...(schedule.length && { schedule }), bookingUrl: booking.href,
    ...parseFares(v, market),
  };
}

function tokenOf(html: string): string {
  const input = [...html.matchAll(/<input\b[^>]*>/gi)].find(m => /\bname\s*=\s*["']__RequestVerificationToken["']/i.test(m[0]));
  const token = input?.[0].match(/\bvalue\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!token) throw new UnexpectedResponseError('Viking public pricing page has no anonymous request verification token');
  return token;
}
async function publicRequest(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init, headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(45000),
  });
  if (res.status === 401 || res.status === 403 || res.status === 429 || res.headers.get('x-vercel-mitigated') === 'challenge') {
    await res.body?.cancel();
    throw new RefusedError(`Viking refused the request (${res.status}); stop the run`);
  }
  if (res.url && new URL(res.url).origin !== new URL(url).origin) {
    await res.body?.cancel();
    throw new UnexpectedResponseError('Viking redirected to another website edition');
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new UnexpectedResponseError(`Viking returned HTTP ${res.status}`);
  }
  return res;
}

/** Require the public pricing page's own per-person/double-occupancy terms.
 * CA explicitly separates the cruise from airfare; UK/AU may have different
 * inclusions. We do not assert that these bundles are like-for-like with US. */
export function verifyFareBasis(html: string, market: VikingMarket): void {
  const plain = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
  const confirmed = market === 'US'
    ? /cruise fares listed are cruise only in U\.S\. dollars, per person, based on double occupancy/i.test(plain)
    : market === 'CA'
      ? /cruise fares listed are cruise only in (?:CAD|CA|Canadian) dollars, per person, based on double occupancy/i.test(plain)
      : market === 'GB'
        ? /prices are per[- ]person based on double occupancy/i.test(plain) && /(?:£|&pound;|&#163;)\s*[\d,]+/.test(plain)
        : /prices are (?:per[- ]person, in Australian dollars, based on double occupancy|in Australian dollars, per[- ]person, based on double occupancy)/i.test(plain);
  if (!confirmed) throw new UnexpectedResponseError(`Viking pricing page does not confirm ${editionOf(market).currency} double-occupancy fare basis`);
}

async function anonymousSession(page: URL, market: VikingMarket) {
  const res = await publicRequest(page.href, { headers: { Accept: 'text/html' } });
  const html = await res.text();
  verifyFareBasis(html, market);
  const token = tokenOf(html);
  const Cookie = res.headers.getSetCookie().map(c => c.split(';')[0]!).join('; ');
  if (!Cookie) throw new UnexpectedResponseError('Viking pricing page has no anonymous session cookies');
  return { token, Cookie, referer: page.href };
}

async function fullInfo(hit: Hit, offerCode: string, session: Awaited<ReturnType<typeof anonymousSession>>, market: VikingMarket): Promise<Answer> {
  const res = await publicRequest(editionOf(market).site + PRICING_PATH, {
    method: 'POST',
    headers: {
      Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: session.referer,
      RequestVerificationToken: session.token, Cookie: session.Cookie,
    },
    body: JSON.stringify({ cruiseId: hit.TcmId, parameters: pricingPage(hit, market).search, offerCode }),
  });
  const answer: Answer = await res.json();
  if (answer.cruiseId !== hit.TcmId || answer.cruiseErrorFlag || answer.RedirectUrl || answer.errors?.length || !Array.isArray(answer.cruises)) {
    throw new UnexpectedResponseError(`Viking did not return a valid sailing list for ${hit.TcmId}`);
  }
  if (!answer.cruises.length && !answer.cruiseSoldOutFlag) {
    throw new UnexpectedResponseError(`Viking returned no sailings for ${hit.TcmId}`);
  }
  return answer;
}

export default {
  line: 'viking',
  minSailings: 1000, // 2,022 unique dated sailings in the full US read on 2026-12-30.
  // Foreign editions are manually runnable but not scheduled before a successful
  // live read; all three refused normal public traffic on 2026-12-30.
  markets: ['US', 'CA', 'GB', 'AU'],
  priceBasis: market => editionOf(market).basis,
  async scrape(ctx) {
    const edition = editionOf(ctx.market);
    const market = ctx.market as VikingMarket;
    if (ctx.currency !== edition.currency) throw new UnexpectedResponseError('Viking runner currency does not match its country edition');
    const searchUrl = edition.site + SEARCH_PATH;
    // Retain the proven US path. Foreign sites require an exact-origin response.
    const html = market === 'US' ? await fetchText(searchUrl, { attempts: 1 })
      : await (await publicRequest(searchUrl, { headers: { Accept: 'text/html' } })).text();
    const { hits, offerCode } = readSearch(html, market);
    ctx.log(`finder: ${hits.length} itinerary templates, ${market}/${edition.currency}, public offer ${offerCode}`);
    const session = await anonymousSession(pricingPage(hits[0]!, market), market);
    let read = 0, failures = 0;
    ctx.coverage(read, hits.length);
    for (const hit of hits) {
      if (ctx.outOfTime()) break;
      try {
        const answer = await fullInfo(hit, offerCode, session, market);
        for (const v of answer.cruises) ctx.add(parseSailing(hit, v, market));
        read++;
        failures = 0;
        ctx.coverage(read, hits.length);
        ctx.log(`${hit.VoyageName}: ${answer.cruises.length} dated sailings (${read}/${hits.length})`);
      } catch (e) {
        if (e instanceof RefusedError || ++failures >= 3) throw e;
        ctx.log(`Skipped ${hit.TcmId}: ${(e as Error).message}`);
      }
      await sleep(PACE);
    }
    ctx.coverage(read, hits.length);
    if (read !== hits.length) throw new UnexpectedResponseError(`Viking read ${read} of ${hits.length} itinerary templates`);
  },
} satisfies Scraper;
