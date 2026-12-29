# Cruise fare scrapers

Reads fares from cruise line sites every night, for the US and other countries, and saves them as files. The OceanScanner app loads them.

```
node run.ts carnival ncl:GB   # US fares of one line, UK fares of another, into out/
node publish.ts out data      # merge results into data/
npm test && npm run typecheck
```

Needs Node 22.18 or newer. Disney, MSC, Virgin, Silversea and Atlas also need `npm ci && npx playwright install chromium`.

## How it works

- `scrapers/<line>.ts` reads one site. `lib/` holds everything shared: requests, checks, running, saving.
- Three workflows read fares and commit them to the `data` branch. `plan.ts` holds what each one reads:
  - `scrape.yml`, 04:00 UTC: US fares of every line, about 4 minutes.
  - `check.yml`, every 4 hours in between: the same lines again, without MSC and Virgin. A miss is only a warning, and a line that failed rests until the nightly read.
  - `countries.yml`, every night at 05:30 UTC: a sixth of the other countries, so each is read every sixth night. Royal Caribbean and Celebrity read their US prices again first, so both are from the same hour. All of them take over an hour, because Royal Caribbean needs about 1,100 requests per country. A miss is only a warning.
- GitHub's own schedule cannot be relied on: it had started nothing here by 2026-12-29 14:00 UTC. `timer.sql` starts the same workflows from the app's Supabase database, once it is installed there with a GitHub token. Each has spare start times. `started.json` on the `data` branch says when each last read, and the spare starts then do nothing.
- The schedule has to fit GitHub's free 2,000 minutes a month, which the tests of pull requests also use. amo chose that over paying for hourly reads on 2026-12-29.
- Royal Caribbean and Celebrity: US prices come from their search, in about 20 requests, and 24 of them are compared with the itinerary service first. The search has US prices only, so other countries use the itinerary service. It answers with every date of a cruise: always pick the price by date.
- `.github/workflows/send.yml` then sends that data to the OceanScanner database. It needs no key: the app checks GitHub's signature. Run it by hand to send again; it is safe to repeat.
- Fares are per person, two sharing, in cents. `taxesIncluded` says if taxes and fees are in the price. It is `true` for Carnival, Royal Caribbean, Celebrity, Holland America, Disney, Norwegian, Seabourn, Silversea, Crystal and Atlas, checked on their sites on 2026-12-29.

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
| Holland America | US | Its search holds US dollar prices only, whichever country is asked for |

Tips are not looked at yet, and countries may differ in whether they are included.

## Luxury lines

US only, read every 4 hours with the others. `send.ts` keeps lines in `WAITING` back until they are approved for the site. "Window" is `OCEANVIEW`, an ordinary room with a balcony is `BALCONY`, everything larger is `SUITE`.

| Line | The price | Also in it, as the line's site says |
|---|---|---|
| Seabourn | Lowest public fare for each suite type | Taxes and fees |
| Silversea | Lowest fare on sale for each suite type | Taxes, fees, tips, drinks |
| Crystal | Fare paid in full at booking, plus the port charges the data states apart | Taxes, fees, tips |
| Atlas | For a ship with promotions, the promotion comes off and taxes go on, as its pages do | Taxes, fees |
| Four Seasons | Lowest suite, halved, because the site prices a whole suite. One type, so `SUITE` only | Breakfast. Lunch, dinner and drinks cost extra. Taxes are not mentioned, so `taxesIncluded` is `null` |

## Names

`lib/places.ts` gives regions and departure ports one name across lines. Add a port there when a site only gives the city.

## Not running

- `princess.ts` relies on cookies copied from a browser session, and is not scheduled. Princess's pages answer "This request cannot be served" to an ordinary automated browser.
- `virgin-voyages.ts` is tried daily but finds a maintenance page (2026-12-29). Until it works, its failure does not fail the run.
- `viking.ts` and `princess.ts` still use the old Buildpad code. Viking's US, UK and Australian sites answer 403 (2026-12-29).
- No scraper, because every page tried on 2026-12-29 refused an ordinary automated browser: Cunard (US, UK, Australia, Germany), Oceania (US, UK, Australia) and Azamara (US, UK, Australia).
- Explora's home page opens, but its cruise search answers "You are being rate limited" to the first visit. Ritz-Carlton shows the first 6 of its 254 voyages and refuses the rest.

`server.js`, `src/`, `index.html` and `dist/` are the old Buildpad tracker. The scrapers no longer send data to it.
