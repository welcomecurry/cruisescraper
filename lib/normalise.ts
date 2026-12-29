/** Turns a raw sailing into a checked one, or says why it was rejected. */
import { portFor, regionFor, regionOfPorts } from './places.ts';
import { CABINS, type Cabin, type Fare, type RawSailing, type Sailing } from './types.ts';

const DAY = 86_400_000;

export function toDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const d = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = Date.parse(d + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(d) ? d : null;
}

/** Major units to integer minor units. Null for anything that is not a believable fare. */
export function toMinor(value: unknown): number | null {
  const n = typeof value === 'number' ? value
    : typeof value === 'string' ? Number(value.replace(/[^0-9.]/g, '') || NaN) : NaN;
  if (!Number.isFinite(n) || n < 20 || n > 500_000) return null;
  return Math.round(n * 100);
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);

const soldOut = (cabins: readonly Cabin[] | undefined, fares: { has(cabin: string): boolean }): { soldOut?: Cabin[] } => {
  const gone = CABINS.filter(c => cabins?.includes(c) && !fares.has(c));
  return gone.length ? { soldOut: gone } : {};
};

/**
 * Sold-out cabins, only of types that the ship sells on another date: some sites also list types a ship does not have.
 * A cruise that is sold out as a whole gets all of them.
 */
export function checkSoldOut(sailings: Sailing[], whole: ReadonlySet<string>): void {
  const sells = new Map<string | null, Set<Cabin>>();
  for (const s of sailings) for (const f of s.fares) sells.set(s.ship, (sells.get(s.ship) ?? new Set()).add(f.cabin));
  for (const s of sailings) {
    const has = [...(sells.get(s.ship) ?? [])];
    const said = whole.has(s.id) ? has : s.soldOut;
    delete s.soldOut;
    const kept = soldOut(said?.filter(c => has.includes(c)), new Set(s.fares.map(f => f.cabin)));
    if (kept.soldOut) s.soldOut = kept.soldOut;
  }
}

export function normalise(line: string, raw: RawSailing, today: string, expected = 'USD'): Sailing | { rejected: string } {
  const code = text(raw.code);
  const sailDate = toDate(raw.sailDate);
  if (!code) return { rejected: 'no sailing code' };
  if (!sailDate) return { rejected: 'no valid sail date' };
  if (sailDate < today) return { rejected: 'already sailed' };

  const given = Number(raw.nights);
  let nights = Number.isInteger(given) && given > 0 && given < 400 ? given : null;
  let returnDate = toDate(raw.returnDate);
  if (returnDate && returnDate <= sailDate) returnDate = null;
  if (nights === null && returnDate) nights = Math.round((Date.parse(returnDate) - Date.parse(sailDate)) / DAY);
  if (nights !== null) returnDate ??= new Date(Date.parse(sailDate) + nights * DAY).toISOString().slice(0, 10);

  // Several grades map to one cabin type, and sites do not sort them: keep the cheapest.
  const best = new Map<string, Fare>();
  for (const f of raw.fares) {
    const amount = toMinor(f.price);
    const currency = f.currency ?? expected;
    if (amount === null || !CABINS.includes(f.cabin) || !/^[A-Z]{3}$/.test(currency)) continue;
    const held = best.get(f.cabin);
    // A site that falls back to its home currency would otherwise look like a bargain abroad.
    if (currency !== expected) return { rejected: `priced in ${currency}, not ${expected}` };
    if (!held || amount < held.amount) best.set(f.cabin, { cabin: f.cabin, amount, currency });
  }

  const ports = (raw.ports ?? []).map(text).filter((p): p is string => p !== null);
  return {
    id: `${line}:${code}:${sailDate}`,
    code,
    ship: text(raw.ship),
    itinerary: text(raw.itinerary),
    departurePort: portFor(text(raw.departurePort)),
    departurePortCode: text(raw.departurePortCode),
    region: regionFor(text(raw.region), text(raw.itinerary)) ?? regionOfPorts(ports),
    nights,
    sailDate,
    returnDate,
    ports,
    ...(raw.taxesIncluded === false && { taxesIncluded: false as const }),
    bookingUrl: /^https:\/\//.test(raw.bookingUrl ?? '') ? raw.bookingUrl! : null,
    ...soldOut(raw.soldOut === 'all' ? [] : raw.soldOut, best),
    fares: CABINS.flatMap(c => best.get(c) ?? []),
  };
}
