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
} as const;
export type Market = keyof typeof MARKETS;
export const isMarket = (v: string): v is Market => Object.hasOwn(MARKETS, v);
export const OTHER_MARKETS = (Object.keys(MARKETS) as Market[]).filter(m => m !== 'US');

/** Lines priced one sailing at a time take 20 minutes per country, so they read one other country every second night, in turn. */
export const marketOfTheNight = (day: Date): Market => OTHER_MARKETS[Math.floor(day.getTime() / (2 * 86_400_000)) % OTHER_MARKETS.length]!;
