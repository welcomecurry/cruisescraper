// Sends the saved fares to the app's database: node send.ts <data folder>. Runs in GitHub Actions only.
// There is no key to keep: GitHub signs a token that says which repository and branch this is, and the app checks it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CheckRow } from './lib/publish.ts';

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

/** Read and saved, but not sent: amo has not approved these lines for the site yet. */
const WAITING = ['azamara', 'cunard', 'explora', 'oceania', 'princess', 'viking', 'virgin-voyages'];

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

/** How one read went, for the owner's dashboard in the app. */
export interface ReadReport { line: string; market: string; at: string; status: string; sailings: number; fares: number; message: string | null }

/**
 * Every read of the last two weeks, also the failed ones, which save no prices. They are all sent each time, so a report that
 * did not arrive comes with the next one. Only the newest read of a line and country still has its message.
 */
export function readsToSend(dir: string, now = new Date(), days = 14): ReadReport[] {
  const from = new Date(now.getTime() - days * 86_400_000).toISOString();
  const markets = join(dir, 'markets');
  return ['US', ...(existsSync(markets) ? readdirSync(markets).sort() : [])].flatMap((market) => {
    const folder = folderOf(dir, market);
    const checks = join(folder, 'checks');
    if (!existsSync(checks)) return [];
    const file = join(folder, 'status.json');
    const statuses = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, { finishedAt: string; message: string | null }> : {};
    return readdirSync(checks).sort().flatMap((line) =>
      readdirSync(join(checks, line)).filter((f) => f.endsWith('.ndjson') && f.slice(0, 7) >= from.slice(0, 7)).sort()
        .flatMap((f) => readFileSync(join(checks, line, f), 'utf8').split('\n').filter(Boolean).map((row) => JSON.parse(row) as CheckRow))
        .filter(([at]) => at >= from)
        .map(([at, status, sailings, fares]) => ({ line, market, at, status, sailings, fares, message: statuses[line]?.finishedAt === at ? statuses[line].message : null })));
  });
}

/** Reports the reads. Only the dashboard needs them, so a problem shows as a warning on the run and never fails it. */
async function reportReads(dir: string): Promise<void> {
  try {
    const reply = await send(JSON.stringify({ reads: readsToSend(dir) }));
    console.log(`${reply.ok ? '' : '::warning::'}reads: ${reply.status} ${await reply.text()}`);
  } catch (e) {
    console.log(`::warning::The reads were not reported: ${(e as Error).message}`);
  }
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

/** One call sends about 300 emails and says how many are left. The job may take 10 minutes in all. */
const MOST_CALLS = 8;

/** Starts the alerts once every line is in, and calls again while emails are left. A problem shows as a warning on the run and never fails it: calling again is safe. */
export async function checkAlerts(premiumOnly: boolean, post: typeof fetch = fetch, token = () => identity(ALERTS_AUDIENCE)): Promise<void> {
  try {
    for (let call = 1; call <= MOST_CALLS; call++) {
      const reply = await post(premiumOnly ? `${ALERTS}?for=premium` : ALERTS, {
        method: 'POST',
        headers: { authorization: `Bearer ${await token()}` },
        signal: AbortSignal.timeout(90_000),
      });
      const text = await reply.text();
      console.log(`alerts: ${reply.status} ${text.slice(0, 300)}`);
      if (!reply.ok) return console.log(`::warning::Price alerts were not checked (${reply.status})`);
      const { held, email } = JSON.parse(text) as { held: string[]; email?: 'off' | { sent: number; left: number } };
      if (held.length) console.log(`::warning::Many fares fell at once, so alerts wait a night: ${text.slice(0, 300)}`);
      // without one sent, the next call would do no better
      if (typeof email !== 'object' || !email.left || !email.sent) return;
      if (call === MOST_CALLS) console.log(`::warning::${email.left} alert emails were not sent in time`);
    }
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
  await reportReads(dir);
  const alerts = process.env.START_ALERTS ?? 'all';
  if (alerts !== 'none') await checkAlerts(alerts === 'premium');
  if (failed) process.exit(1);
}
