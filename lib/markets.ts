/** The countries whose prices the app compares. */
export const MARKETS = {
  US: { iso3: 'USA', currency: 'USD' },
  CA: { iso3: 'CAN', currency: 'CAD' },
  GB: { iso3: 'GBR', currency: 'GBP' },
  IE: { iso3: 'IRL', currency: 'EUR' },
  DE: { iso3: 'DEU', currency: 'EUR' },
  FR: { iso3: 'FRA', currency: 'EUR' },
  IT: { iso3: 'ITA', currency: 'EUR' },
  NL: { iso3: 'NLD', currency: 'EUR' },
  AU: { iso3: 'AUS', currency: 'AUD' },
  // The rest of the 13 countries that track.cruises covers, asked for by amo on 2026-12-29, and more.
  AT: { iso3: 'AUT', currency: 'EUR' },
  ES: { iso3: 'ESP', currency: 'EUR' },
  BR: { iso3: 'BRA', currency: 'BRL' },
  JP: { iso3: 'JPN', currency: 'JPY' },
  BE: { iso3: 'BEL', currency: 'EUR' },
  DK: { iso3: 'DNK', currency: 'DKK' },
  FI: { iso3: 'FIN', currency: 'EUR' },
  NO: { iso3: 'NOR', currency: 'NOK' },
  NZ: { iso3: 'NZL', currency: 'NZD' },
  SE: { iso3: 'SWE', currency: 'SEK' },
} as const;
export type Market = keyof typeof MARKETS;
export const isMarket = (v: string): v is Market => Object.hasOwn(MARKETS, v);


/** Every country that pays in euros. */
export const EURO: Market[] = (Object.keys(MARKETS) as Market[]).filter(m => MARKETS[m].currency === 'EUR');
