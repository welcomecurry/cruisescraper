/** P&O Cruises UK anonymous finder: one row per voyage and the cheapest fare for the requested cabin type.
 * Only cruise-only prices for two sharing are comparable to our other lines. Fly-cruise packages are excluded.
 */
import { fetchJson, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Cabin, RawFare, RawSailing, Scraper, Stop } from '../lib/types.ts';

const SITE = 'https://www.pocruises.com';
const API = SITE + '/orchestrator';
const SEARCH = API + '/cruise-query-processor/cruisesearch';
const HEADERS = { brand: 'po', locale: 'en_GB', currency: 'GBP' };
const ROOM_TYPES = { I: 'INTERIOR', O: 'OCEANVIEW', B: 'BALCONY', M: 'MINI_SUITE', S: 'SUITE' } as const satisfies Record<string, Cabin>;
type RoomType = keyof typeof ROOM_TYPES;
const fail = (message: string): never => { throw new UnexpectedResponseError('P&O: ' + message); };
const encodeParty = (room?: RoomType) => room
  ? Buffer.from(JSON.stringify([{ party: 2, roomType: room }])).toString('base64')
  : 'IFt7InBhcnR5IjoyfV0=';

export function parseFare(hit: any, room?: RoomType): RawFare[] {
  if (hit.isFlightIncluded !== false || hit.isSellable !== true || hit.isSoldOut !== false) return [];
  return (hit.cabins ?? []).flatMap((c: any) => {
    const cabin = ROOM_TYPES[c.roomTypeId as RoomType];
    if (!cabin || (room && c.roomTypeId !== room) || c.cruiseId !== hit.cruiseId || c.party !== 2 ||
        !c.availableParties?.includes(2) || c.isFlightIncluded !== false || !Number.isFinite(c.lowerPrice) ||
        c.lowerPrice <= 0 || c.totalPrice !== 2 * c.lowerPrice) return [];
    return [{ cabin, currency: 'GBP', price: c.lowerPrice }];
  });
}

const date = (v: unknown) => typeof v === 'string' ? v.slice(0, 10) : '';
const clock = (v: unknown) => typeof v === 'string' && /^\s*\d\d:\d\d:\d\d\s*$/.test(v) ? v.trim().slice(0, 5) : undefined;

export function parseVoyage(hit: any, detail: any, fares: RawFare[]): RawSailing {
  if (hit.cruiseId !== detail.id || detail.brand !== 'po' || detail.locale !== 'en_GB' ||
      date(hit.departDate) !== date(detail.departDate) || date(hit.arrivalDate) !== date(detail.arrivalDate) ||
      hit.shipId !== detail.shipId?.id || !detail.shipId?.txName || (hit.shipName && hit.shipName !== detail.shipId.txName) || hit.embarkPortCode !== detail.embarkPortCode?.id ||
      Number(hit.duration) !== Number(detail.duration) || !hit.itineraryId || !hit.cruiseId) fail('voyage metadata mismatch for ' + hit.cruiseId);
  const names = new Map<string, string>((detail.portsImage ?? []).map((p: any) => [p.id, p.txName]));
  names.set(detail.embarkPortCode.id, detail.embarkPortCode.name);
  if (detail.disembarkPortCode) names.set(detail.disembarkPortCode.id, detail.disembarkPortCode.name);
  const route = JSON.parse(detail.portsOfCalls ?? 'null');
  if (!Array.isArray(route) || !route.length) fail('no route for ' + hit.cruiseId);
  const schedule: Stop[] = [];
  const ports: string[] = [];
  let complete = true;
  for (const s of route) {
    const sea = s.portId === 'ATSEADAY';
    const port = sea ? null : names.get(s.portId);
    if (!sea && !port) { complete = false; continue; }
    const day = Number(s.dayIndicator);
    if (port && ports.at(-1) !== port) ports.push(port);
    schedule.push({ day, port: port ?? null, arrive: clock(s.arrivalTime), depart: clock(s.departTime) });
  }
  return {
    code: hit.cruiseId, sailDate: hit.departDate, returnDate: hit.arrivalDate, nights: hit.duration, ship: detail.shipId.txName,
    itinerary: detail.txCruiseShortName ?? hit.cruiseShortName, departurePort: detail.embarkPortCode.name,
    departurePortCode: hit.embarkPortCode, region: detail.destinations?.[0]?.txName, ports,
    schedule: complete ? schedule : undefined,
    bookingUrl: SITE + '/find-a-cruise/' + encodeURIComponent(hit.itineraryId) + '/' + encodeURIComponent(hit.cruiseId),
    fares,
  };
}

const validIds = (list: unknown): string[] => {
  if (typeof list !== 'string' || !list || !/^[A-Z0-9,]+$/.test(list)) return fail('missing or malformed availability list');
  return [...new Set(list.split(','))];
};

async function search(room: RoomType | undefined, ctx: Parameters<Scraper['scrape']>[0]) {
  const cabins = encodeParty(room);
  const availability = await fetchJson<any>(SEARCH + '/cruiselist?sort=availableCruiseList&cabins=' + encodeURIComponent(cabins), { headers: HEADERS, attempts: 2 });
  const ids = validIds(availability?.availableCruiseList);
  const known = new Set(ids), hits = new Map<string, any>();
  let total: number | undefined;
  for (let offset = 0; total === undefined || offset < total; offset += 10) {
    if (ctx.outOfTime()) fail('out of time before finder finished');
    await sleep(750);
    const page = await fetchJson<any>(SEARCH, {
      method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, attempts: 2,
      body: JSON.stringify({ filters: { isFlightIncluded: 'false', start: String(offset) }, cabins, availableCruiseList: ids.join(',') }),
    });
    if (!Number.isInteger(page?.results) || page.results < 0 || page.results > ids.length || (total !== undefined && page.results !== total) ||
        !Array.isArray(page.searchResults) || page.searchResults.length !== Math.min(10, Math.max(0, page.results - offset))) fail('finder result count changed or page is incomplete');
    total = page.results as number;
    for (const hit of page.searchResults) {
      if (!known.has(hit.cruiseId) || hits.has(hit.cruiseId) || hit.isFlightIncluded !== false) fail('unexpected or duplicate cruise ' + hit.cruiseId);
      if (!parseFare(hit, room).length) fail('no verified two-person cruise-only fare for ' + hit.cruiseId);
      hits.set(hit.cruiseId, hit);
    }
  }
  ctx.log((room ?? 'all') + ': ' + hits.size + ' cruise-only voyages');
  return hits;
}

export default {
  line: 'p-and-o',
  markets: ['GB'],
  minSailings: 250,
  // UK fare terms include gratuities; tax inclusion is not asserted by this response.
  priceBasis: 'lowest public UK cruise-only fare per cabin type (two sharing; no flights)',
  async scrape(ctx) {
    const all = await search(undefined, ctx);
    const fares = new Map<string, RawFare[]>();
    ctx.coverage(0, all.size);
    for (const room of Object.keys(ROOM_TYPES) as RoomType[]) {
      // The public finder advertises room categories per sailing; M has no results for the current fleet.
      if (![...all.values()].some(hit => hit.availableRoomTypes?.includes(room))) continue;
      const matches = await search(room, ctx);
      for (const [id, hit] of matches) {
        const base = all.get(id);
        if (!base || base.departDate !== hit.departDate || base.shipId !== hit.shipId) fail('room search returned a different voyage ' + id);
        const rows = fares.get(id) ?? [];
        rows.push(...parseFare(hit, room)); fares.set(id, rows);
      }
    }
    // Every base voyage must have a verified fare; a missing cabin pass is not a successful read.
    const ids = [...all.keys()];
    for (const id of ids) {
      const base = all.get(id);
      const rows = fares.get(id) ?? [];
      if (!rows.length || parseFare(base).some(f => !rows.some(r => r.cabin === f.cabin && Number(r.price) <= Number(f.price)))) fail('incomplete cabin prices for ' + id);
    }
    let read = 0;
    for (let i = 0; i < ids.length && !ctx.outOfTime(); i += 10) {
      await sleep(750);
      const batch = ids.slice(i, i + 10);
      const details = await fetchJson<any>(API + '/api/cruise/getCruiseDetailswithPorts?ids=' + encodeURIComponent(JSON.stringify(batch)), { headers: HEADERS, attempts: 2 });
      const items = details?.data?.cruiseList?.items;
      if (!Array.isArray(items) || items.length !== batch.length) fail('incomplete itinerary batch');
      const byId = new Map<string, any>(items.map((d: any) => [d.id, d]));
      for (const id of batch) {
        if (!byId.has(id)) fail('missing itinerary ' + id);
        ctx.add(parseVoyage(all.get(id), byId.get(id), fares.get(id)!));
        ctx.coverage(++read, all.size);
        if (read % 50 === 0) ctx.log('itineraries: ' + read + ' of ' + all.size);
      }
    }
  },
} satisfies Scraper;
