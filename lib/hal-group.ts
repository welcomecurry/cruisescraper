/**
 * Holland America and Seabourn share one search index, and it answers in the currency it is asked for: US and Canadian
 * dollars, pounds, Australian dollars and euros. Both lines have one site for Europe, with the same euro price for every
 * country. New Zealand's edition shows US dollars, so it is left out.
 */
import { EURO, MARKETS, type Market } from './markets.ts';

export const HAL_GROUP_MARKETS: Market[] = ['US', 'CA', 'GB', 'AU', ...EURO];

/** What the search is asked with, and the folder of the site that country's visitors get. */
export function edition(market: Market) {
  const own = EURO.includes(market) ? 'EU' : market;
  const { currency } = MARKETS[market];
  return { currency, site: `en/${own.toLowerCase()}`, query: `country=${market}&locale=en_${own}&currencyCode=${currency}`,
    headers: { locale: `en_${own}`, country: market, currencyCode: currency } };
}
