import type { Market } from './markets.ts';

export const CABINS = ['INTERIOR', 'OCEANVIEW', 'BALCONY', 'MINI_SUITE', 'SUITE'] as const;
export type Cabin = (typeof CABINS)[number];

/** One stop of the trip. A day with several ports has several, and so does a stay of several days. */
export interface Stop {
  /** 1 is the sailing date. A tour on land before the cruise has 0 and below. */
  day: number;
  /** Null is a day at sea. */
  port: string | null;
  /** "08:00", local time. Only where the line states it. */
  arrive?: string;
  depart?: string;
  /** The ship sails past and nobody leaves it, as in a fjord. */
  passing?: true;
}

/** What a scraper hands over: close to the source, not yet checked. */
export interface RawFare {
  cabin: Cabin;
  /** Per person, two people sharing, in major units (dollars, not cents). */
  price: unknown;
  currency?: string;
}
export interface RawSailing {
  code: string;
  sailDate: string;
  returnDate?: string | null;
  nights?: unknown;
  ship?: string | null;
  itinerary?: string | null;
  departurePort?: string | null;
  departurePortCode?: string | null;
  region?: string | null;
  ports?: unknown[];
  /** Only where the line itself states the day or date of each stop, days at sea included. Never worked out from the order of the ports. */
  schedule?: Stop[];
  bookingUrl?: string | null;
  /** False when the site says this sailing's price leaves out taxes and fees. */
  taxesIncluded?: boolean;
  /** Cabin types the site says it has no room of to sell now. 'all' when it only says that the whole cruise is sold out. */
  soldOut?: Cabin[] | 'all';
  fares: RawFare[];
  /** What one person alone pays, as the line itself answers for one guest. Never worked out from the price for two. */
  solo?: RawFare[];
}

/** What gets saved and what the app reads. Changing this means changing SCHEMA_VERSION. */
export const SCHEMA_VERSION = 1;
export interface Fare {
  cabin: Cabin;
  /** Per person, two people sharing, in minor units (cents). */
  amount: number;
  currency: string;
}
export interface Sailing {
  /** line:code:sailDate */
  id: string;
  code: string;
  ship: string | null;
  itinerary: string | null;
  departurePort: string | null;
  departurePortCode: string | null;
  region: string | null;
  nights: number | null;
  sailDate: string;
  returnDate: string | null;
  ports: string[];
  /** Every day of the trip. Left out when the line does not state it. */
  schedule?: Stop[];
  bookingUrl: string | null;
  /** Only there when it is false: this sailing's prices leave out taxes and fees, whatever the file says. */
  taxesIncluded?: false;
  /** Cabin types the line's own data calls sold out, unavailable or wait list only. Never one with a fare. Left out when empty. */
  soldOut?: Cabin[];
  fares: Fare[];
  /** The whole price for one person alone in the cabin, read from the line. Left out when it was not read or none is on sale. */
  solo?: Fare[];
}
export interface LineFile {
  schema: number;
  line: string;
  market: string;
  checkedAt: string;
  /** True when the line's own site says its prices include taxes and fees. Null when that is not confirmed. */
  taxesIncluded: boolean | null;
  /** Which of the site's prices this is. When it changes, history starts again: the two do not compare. */
  priceBasis: string | null;
  sailings: Sailing[];
}

export type RunStatus = 'ok' | 'partial' | 'failed';
export interface RunReport {
  line: string;
  market: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  sailings: number;
  fares: number;
  rejected: number;
  /** Itineraries or cruises the site says it has, against how many were read. */
  expected: number | null;
  read: number | null;
  message: string | null;
}

export interface Context {
  market: Market;
  currency: string;
  log: (message: string) => void;
  add: (sailing: RawSailing) => void;
  /** Say how much the site claims to have, so a short read is noticed. */
  coverage: (read: number, expected: number) => void;
  /** True once the time budget is used up. Stop and keep what was read. */
  outOfTime: () => boolean;
}
export interface Scraper {
  line: string;
  /** Fewer sailings than this means the read went wrong. */
  minSailings: number | ((market: Market) => number);
  /** Countries whose prices this scraper can read. Only the US when left out. */
  markets?: readonly Market[];
  /** Where the site sells in another currency than the country's own. */
  currencies?: Partial<Record<Market, string>>;
  /** Its site has one price in euros. So it is read once, and counts for every euro country in the same run. */
  oneEuroPrice?: boolean;
  taxesIncluded?: boolean | ((market: Market) => boolean | null);
  priceBasis?: string | ((market: Market) => string);
  scrape: (ctx: Context) => Promise<void>;
}
