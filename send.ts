// Sends the saved fares to the app's database: node send.ts <data folder>. Runs in GitHub Actions only.
// There is no key to keep: GitHub signs a token that says which repository and branch this is, and the app checks it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const LOADER = 'https://xyggecwbxjqowpgktqad.supabase.co/functions/v1/load-fares';
const AUDIENCE = 'oceanscanner-fares';
/** Compares the new fares with people's price alerts. See docs/ALERTS.md in oceanscanner. */
const ALERTS = 'https://oceanscanner-taupe.vercel.app/api/alerts';
const ALERTS_AUDIENCE = 'oceanscanner-alerts';
/** History files are monthly. Two cover a run around midnight on the 1st; the app already has the older ones. */
const MONTHS = 2;

/**
 * The country that stands in for the US where a line has no US prices. In the app one country's file names a line's
 * sailings and keeps its price history: the US, or the first one it gets. So this one must arrive before the others.
 */
const STANDS_IN: Record<string, string> = { msc: 'CA' };

/** Read and saved, but not sent: the app does not know these lines yet, and its database refuses a line it does not know. */
const WAITING = ['seabourn', 'silversea', 'crystal', 'atlas', 'four-seasons'];

export interface Item {
  line: string;
  market: string;
  /** Names the line's sailings in the app. Only such a file needs its price history sent. */
  leads: boolean;
}

/** The files to send, leading countries first. Lines whose leading country was never read wait for it. */
export function toSend(dir: string, countries = true): Item[] {
  const lines = (market: string) => {
    const folder = join(folderOf(dir, market), 'latest');
    return existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((l) => !WAITING.includes(l)).sort() : [];
  };
  const items: Item[] = lines('US').map((line) => ({ line, market: 'US', leads: true }));
  for (const [line, market] of Object.entries(STANDS_IN)) {
    if (!items.some((i) => i.line === line) && lines(market).includes(line)) items.push({ line, market, leads: true });
  }
  const leading = [...items];
  const markets = join(dir, 'markets');
  for (const market of countries && existsSync(markets) ? readdirSync(markets).sort() : []) {
    for (const line of lines(market)) {
      const lead = leading.find((i) => i.line === line);
      if (lead && lead.market !== market) items.push({ line, market, leads: false });
    }
  }
  return items;
}

const folderOf = (dir: string, market: string) => (market === 'US' ? dir : join(dir, 'markets', market));

/** What the loader takes for one line: its current fares, and its newest price changes by month. */
export function lineToSend(dir: string, { line, market, leads }: Item, months = MONTHS) {
  const from = folderOf(dir, market);
  const folder = join(from, 'history', line);
  const files = !leads ? [] : readdirSync(folder).filter((f) => f.endsWith('.ndjson')).sort().slice(-months);
  return {
    file: JSON.parse(readFileSync(join(from, 'latest', `${line}.json`), 'utf8')),
    history: Object.fromEntries(files.map((f) => [f.slice(0, 7), readFileSync(join(folder, f), 'utf8')])),
  };
}

/** Sends one line. A short outage gets two more tries, because a failed run emails the owner. */
async function send(body: string, tries = 3): Promise<Response> {
  try {
    const reply = await fetch(LOADER, {
      method: 'POST',
      headers: { authorization: `Bearer ${await identity()}`, 'content-type': 'application/json' },
      body,
    });
    if (reply.status < 500 || tries === 1) return reply;
  } catch (e) {
    if (tries === 1) throw e;
  }
  await sleep(20_000);
  return send(body, tries - 1);
}

/** Starts the alerts once every line is in. A problem shows as a warning on the run and never fails it: calling again is safe. */
async function checkAlerts(): Promise<void> {
  try {
    const reply = await fetch(ALERTS, {
      method: 'POST',
      headers: { authorization: `Bearer ${await identity(ALERTS_AUDIENCE)}` },
      signal: AbortSignal.timeout(90_000),
    });
    const text = (await reply.text()).slice(0, 300);
    console.log(`alerts: ${reply.status} ${text}`);
    if (!reply.ok) console.log(`::warning::Price alerts were not checked (${reply.status})`);
    else if ((JSON.parse(text) as { held: string[] }).held.length) console.log(`::warning::Many fares fell at once, so alerts wait a night: ${text}`);
  } catch (e) {
    console.log(`::warning::Price alerts were not checked: ${(e as Error).message}`);
  }
}

async function identity(audience = AUDIENCE): Promise<string> {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: key } = process.env;
  if (!url || !key) throw new Error('Run this in GitHub Actions with the id-token permission');
  const reply = await fetch(`${url}&audience=${audience}`, { headers: { authorization: `Bearer ${key}` } });
  if (!reply.ok) throw new Error(`GitHub gave no identity token: ${reply.status}`);
  return ((await reply.json()) as { value: string }).value;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? 'data';
  const months = process.env.ALL_MONTHS === 'true' ? Infinity : MONTHS;
  let failed = false;
  const without = new Set<string>(); // lines whose leading country did not arrive
  for (const item of toSend(dir, process.env.COUNTRIES !== 'false')) {
    if (without.has(item.line)) continue;
    // one broken line must not stop the others
    let ok = false;
    try {
      const reply = await send(JSON.stringify(lineToSend(dir, item, months)));
      console.log(`${item.line} ${item.market}: ${reply.status} ${await reply.text()}`);
      ok = reply.ok;
    } catch (e) {
      console.log(`${item.line} ${item.market}: ${(e as Error).message}`);
    }
    if (!ok && item.leads) without.add(item.line);
    failed ||= !ok;
  }
  if (process.env.START_ALERTS !== 'false') await checkAlerts();
  if (failed) process.exit(1);
}
