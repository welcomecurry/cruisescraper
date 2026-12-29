/** Turns a raw sailing into a checked one, or says why it was rejected. */
import { portFor, regionFor, regionOfPorts } from './places.ts';
import { CABINS, type Fare, type RawSailing, type Sailing } from './types.ts';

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
    fares: CABINS.flatMap(c => best.get(c) ?? []),
  };
}
