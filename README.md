# Cruise fare scrapers

Reads US fares from cruise line sites once a day and saves them as files the OceanScanner app loads.

```
node run.ts carnival          # one line, writes out/carnival.json
node publish.ts out data      # merge results into data/
npm test && npm run typecheck
```

Needs Node 22.18 or newer. MSC and Virgin also need `npm ci && npx playwright install chromium`.

## How it works

- `scrapers/<line>.ts` reads one site. `lib/` holds everything shared: requests, checks, running, saving.
- `.github/workflows/scrape.yml` runs every line at 04:00 UTC and commits the result to the `data` branch.
- `.github/workflows/send.yml` then sends that data to the OceanScanner database. It needs no key: the app checks GitHub's signature. Run it by hand to send again; it is safe to repeat.
- Fares are per person, two sharing, in cents. `taxesIncluded` says if taxes and fees are in the price. It is `true` for Carnival, Royal Caribbean, Celebrity and Holland America, checked on their sites on 2026-12-29. For Norwegian it is `null`: its site does not say so beside the price.

## The `data` branch

| File | Holds |
|---|---|
| `latest/<line>.json` | Current sailings and the cheapest fare per cabin type |
| `history/<line>/<month>.ndjson` | `[date, sailing, cabin, currency, cents]`, one row per change. `null` means no longer offered. Starts again when the line's `priceBasis` changes |
| `status.json` | Last run, last good read and any problem, per line |

## Rules for reliability

- A run that reads too little is marked `failed` and never replaces good data. A cut-short run is `partial`: it updates what it saw.
- Server errors and rate limits are retried with growing waits. A refusal (401 or 403) ends the run and is not worked around.
- A price that does not say which cabin it is for is dropped, not guessed.

## Names

`lib/places.ts` gives regions and departure ports one name across lines. Add a port there when a site only gives the city.

## Not running

- `disney.ts` relies on getting past the site's bot protection, and `princess.ts` on cookies copied from a browser session. Neither is scheduled.
- `msc.ts` works from the command line but is not scheduled: MSC's site answers 401 to it (checked 2026-12-29).
- `virgin-voyages.ts` is tried daily but finds a maintenance page (2026-12-29). Until it works, its failure does not fail the run.
- `viking.ts` is not one of the app's 10 lines. These three still use the old Buildpad code.
- Cunard has no scraper. Its search page refused an ordinary automated browser on 2026-12-29, and Princess's loaded without any fares.

`server.js`, `src/`, `index.html` and `dist/` are the old Buildpad tracker. The scrapers no longer send data to it.
