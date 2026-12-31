# Cruise fare scrapers

Reads fares from cruise line sites every night, for the US and other countries, and saves them as files. The OceanScanner app loads them.

```
node run.ts carnival ncl:GB   # US fares of one line, UK fares of another, into out/
node publish.ts out data      # merge results into data/
npm test && npm run typecheck
```

Needs Node 22.18 or newer. Disney, MSC, Silversea and Atlas also need `npm ci && npx playwright install chromium`.

## How it works

- `scrapers/<line>.ts` reads one site. `lib/` holds everything shared: requests, checks, running, saving.
- Four workflows read fares and commit them to the `data` branch. `plan.ts` holds what each one reads:
  - `scrape.yml`, 04:00 UTC: US fares of every line, about 14 minutes, because Princess has a page per cruise.
  - `check.yml`, every 4 hours: the same lines (`EVERY` in `plan.ts`). A line that failed or refused gets its next try at the next check. A miss is only a warning.
  - `countries.yml`, six times a day beside the price checks: the countries of each line that have waited longest, so every country is read twice a day. One that failed gets its next try sooner. Virgin gets one currency a day, because it refuses a visitor who asks more. A line with one price in euros is read once for all euro countries. All of them take over an hour, because Royal Caribbean needs about 1,100 requests per country. A miss is only a warning.
  - `slow.yml`, every 4 hours beside the others: Oceania, whose site asks for 10 seconds between requests. It takes over an hour and a half, which does not fit the free minutes of a private repository.
- GitHub's own schedule cannot be relied on: it started one read here in all of 2026-12-29. `timer.sql` starts the same workflows from the app's Supabase database. It is installed there, with a GitHub token. Each has spare start times. `started.json` on the `data` branch says when each last read, and the spare starts then do nothing.
- The schedule needs this repository to stay public, where minutes are free. A private one gets 2,000 a month, which it would use up in days.
- Royal Caribbean and Celebrity: US prices come from their search, in about 20 requests, and 24 of them are compared with the itinerary service first. The search has US prices only, so other countries use the itinerary service. It answers with every date of a cruise: always pick the price by date.
- `.github/workflows/send.yml` then sends that data to the OceanScanner database. It needs no key: the app checks GitHub's signature. Run it by hand to send again; it is safe to repeat.
- `soldOut` lists the cabin types that the line's own data says are gone, such as `["INTERIOR", "SUITE"]`. It is left out when there are none or the line does not say. A type with a fare is never in it, nor one the ship sells on no other date. A cruise sold out as a whole has `fares: []` and lists every type its ship sells.
- `solo` holds what one person alone in the cabin pays, in cents, as the line's own search answers for one adult. Only US files of Royal Caribbean and Celebrity have it, 20 cruises a page because longer pages come with cruises missing, for about 95 more requests a read, checked against 71 prices on their itinerary pages on 2026-12-31 (the 64 whose date the page listed all matched). It has no history. When a site ignores the number of guests, `checkSolo` leaves it out. Never work it out from the price for two. Carnival's search answers for one adult with exactly twice the price for two, which its booking may not ask, so it is not read. Norwegian answers with real solo prices and Studio cabins, but only per itinerary: about 870 more requests for one read. The other lines were not checked.
- Fares are per person, two sharing, in cents. `taxesIncluded` says if taxes and fees are in the price. It is `true` for Carnival, Royal Caribbean, Celebrity, Holland America, Disney, Norwegian, Seabourn, Silversea, Crystal, Atlas, Azamara, Cunard, Princess and Virgin, checked on their sites on 2026-12-29.

## The `data` branch

| File | Holds |
|---|---|
| `latest/<line>.json` | Current sailings and the cheapest fare per cabin type |
| `history/<line>/<month>.ndjson` | `[date, sailing, cabin, currency, cents, UTC time]`, one row per change. Rows before 2026-12-29 04:00 have no time. `null` means no longer offered. Starts again when the line's `priceBasis` changes |
| `checks/<line>/<month>.ndjson` | `[when, status, sailings, fares, changes]`, one row per read: when unchanged prices were confirmed |
| `status.json` | Last run, last good read and any problem, per line |
| `markets/<country>/` | The same files for each country outside the US. `send.ts` sends them after the US ones. MSC has no US prices, so Canada leads it: nothing of MSC is sent until Canada was read |

## Rules for reliability

- A run that reads too little is marked `failed` and never replaces good data. A cut-short run is `partial`: it updates what it saw.
- Server errors and rate limits are retried with growing waits. A refusal (401 or 403) ends the run and is not worked around.
- If half of a line's prices move by more than about a third overnight, the read is wrong: nothing is saved and the run fails.
- A fare in another currency than the country's is refused, so a site that falls back to dollars cannot look like a bargain.
- Requests say they come from `fare-checker`. They do not pass for a person's browser.
- A price that does not say which cabin it is for is dropped, not guessed.

## Countries

Checked on 2026-12-29. The same sailing has the same `id` in every country, so prices match by `id` and cabin.

| Line | Countries | Notes |
|---|---|---|
| Royal Caribbean | US CA GB IE DE FR IT NL AU AT ES BR JP BE NO | Ireland is offered only some cruises. Brazil and Japan are sold in US dollars. Spain, Brazil, Japan and part of Italy show prices without taxes and state the amount, which is added. A sailing where it is not known says `taxesIncluded: false`. Portugal and Greece ask the same as Belgium |
| Celebrity | the same and NZ | As above. The tax flag for Italy and Spain does not fit the prices, so each is compared with Germany's to see if taxes are in |
| Norwegian | US CA GB DE FR IT AU ES BR NZ | Ireland's site was down for maintenance. Its sites for Japan, India, Norway and Argentina show the US prices. Names are in the site's language |
| MSC | CA AU NZ BE NL DK FI NO SE | The US, UK, German, Austrian, Swiss and Irish sites refuse the visit (401) |
| Carnival | US AU | The UK site shows no prices, and Canada gets the US ones |
| Disney | US GB DE | The other EU addresses show US dollars. Canada and Australia show the US price converted |
| Azamara | US CA GB IE DE FR IT AU ES BR DK FI NO NZ SE | An edition and currency per country |
| Cunard | US GB AU DE JP | Canada shares the US site, and Ireland the UK one |
| Holland America, Seabourn | US CA GB AU IE DE FR IT NL AT ES BE FI | The search answers in the currency it is asked for. One site and one price for all of Europe. New Zealand gets the US prices |
| Crystal | the same | One site. Each room has a price in five currencies |
| Virgin | the same and NZ | Its booking service knows six currencies. One price in euros |
| Explora | US CA GB IE DE FR IT NL AU AT ES BR BE NZ | An edition and currency per country. The others get the international one |
| Oceania | US | Its country chooser can be set to the UK, but the prices stay in US dollars for a visitor from the US, which GitHub is |
| Princess | US | Its UK and Australian sites publish no pages of single cruises (404) |
| Viking Ocean | US | Public special cruise-only fares, anonymous pricing session; no browser or login |
| P&O Cruises (UK) | GB | GBP only, cruise-only fare searches; excludes packages with included flights |
| Silversea | US | Its price service goes by where the visitor is, and GitHub is in the US |
| Atlas, Four Seasons | US | One price for everyone, in US dollars |

Tips are not looked at yet, and countries may differ in whether they are included.

## Luxury lines

The US prices are read every 4 hours with the others. `send.ts` keeps lines in `WAITING` back until they are approved for the site. "Window" is `OCEANVIEW`, an ordinary room with a balcony is `BALCONY`, everything larger is `SUITE`.

| Line | The price | Also in it, as the line's site says |
|---|---|---|
| Seabourn | Lowest public fare for each suite type | Taxes and fees |
| Silversea | Lowest fare on sale for each suite type | Taxes, fees, tips, drinks |
| Crystal | Fare paid in full at booking, plus the port charges the data states apart | Taxes, fees, tips |
| Atlas | For a ship with promotions, the promotion comes off and taxes go on, as its pages do | Taxes, fees |
| Four Seasons | Lowest suite, halved, because the site prices a whole suite. One type, so `SUITE` only | Breakfast. Lunch, dinner and drinks cost extra. Taxes are not mentioned, so `taxesIncluded` is `null` |

## Days

`schedule` holds the port of every day, with days at sea and the times in port, for US files only. It is there only where the line states the day or date itself, and only when every day adds up to the return date. Royal Caribbean and Celebrity (99.8% of sailings), Carnival (all) and Princess have it. Trips across the date line have none. A tour on land before the cruise has day 0 and below: day 1 is the sailing date.

## Names

`lib/places.ts` gives regions and departure ports one name across lines. Add a port there when a site only gives the city.

## Lines read page by page

Added on 2026-12-29. These sites refuse an automated browser, but give their published pages and services to a scraper that says what it is.

| Line | Where the prices come from | In the price |
|---|---|---|
| Azamara | Each cruise's page, from its sitemap | Taxes, fees |
| Cunard | Its search, and its price service per voyage. The search can lag behind | Taxes, fees (US). Each country states its own |
| Princess | What each cruise's page states for search engines. 1,042 pages, 13 minutes | Taxes, fees |
| Virgin | The service behind its booking pages. The total is for two, so halved | Taxes, fees |
| Explora | Its journey search, one price per journey. All rooms are suites | Tips, drinks. Taxes are not mentioned there, so `taxesIncluded` is `null` |
| Viking Ocean | Its public finder and Dates & Pricing response, all dated departures with available veranda/suite summaries. Excludes airfare | Taxes and fees not explicitly confirmed, so `taxesIncluded` is `null` |
| P&O Cruises (UK) | Public finder, filtered cabin categories for two sharing; itinerary detail service. Excludes flights | Gratuities included; taxes confirmed in sample detailed fares, but not asserted by the finder, so `taxesIncluded` remains `null` |
| Oceania | The table on each cruise's page. Categories with a waiting list are left out, so it can be above the finder's "from" price | Tips, some drinks. Taxes are not mentioned, so `taxesIncluded` is `null` |

Virgin's service has codes only. The names of its voyages and ports are in `scrapers/virgin-names.json`, taken from its booking page. A new code shows without a name until it is added.

Viking Ocean: verified 2026-12-30. Run `node run.ts viking:US`. The scraper uses the public finder and normal anonymous verification token for the pricing service. Read-only, no booking or authenticated agent access. It stops on an access refusal/rate limit and spaces requests. It publishes no fares from ambiguous or unavailable cabin rows. Day-by-day schedules are only emitted when the finder specifically states matching direction and year; otherwise only explicitly stated departure/arrival ports are retained. Viking is approved for production publishing and is included by `send.ts`.

P&O Cruises UK: run `node run.ts p-and-o:GB`. The finder and itinerary services are read anonymously with the declared fare checker. All prices are GBP per person for two sharing, using only explicitly cruise-only fare results. Fly-cruise packages are not mixed into this price history. Cabin groups are independently queried, and day-by-day routes come from the matching itinerary record. P&O is read in its UK market, but the app-side line registration and fare comparison terms must be approved before removing it from the `send.ts` waiting list. [Fare information](https://www.pocruises.com/our-prices-explained) and [gratuities](https://www.pocruises.com/help-hub/centre/life-on-board/food-and-drink/tipping-policy).

## Not running

- Ritz-Carlton refuses. amo left it out on 2026-12-29.

`server.js`, `src/`, `index.html` and `dist/` are the old Buildpad tracker. The scrapers no longer send data to it.
