// Sends the saved fares to the app's database: node send.ts <data folder>. Runs in GitHub Actions only.
// There is no key to keep: GitHub signs a token that says which repository and branch this is, and the app checks it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const LOADER = 'https://xyggecwbxjqowpgktqad.supabase.co/functions/v1/load-fares';
const AUDIENCE = 'oceanscanner-fares';
/** History files are monthly. Two cover a run around midnight on the 1st; the app already has the older ones. */
const MONTHS = 2;

/** What the loader takes for one line: its current fares, and its newest price changes by month. */
export function lineToSend(dir: string, line: string, months = MONTHS) {
  const folder = join(dir, 'history', line);
  const files = readdirSync(folder).filter((f) => f.endsWith('.ndjson')).sort().slice(-months);
  return {
    file: JSON.parse(readFileSync(join(dir, 'latest', `${line}.json`), 'utf8')),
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

async function identity(): Promise<string> {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: key } = process.env;
  if (!url || !key) throw new Error('Run this in GitHub Actions with the id-token permission');
  const reply = await fetch(`${url}&audience=${AUDIENCE}`, { headers: { authorization: `Bearer ${key}` } });
  if (!reply.ok) throw new Error(`GitHub gave no identity token: ${reply.status}`);
  return ((await reply.json()) as { value: string }).value;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? 'data';
  const months = process.env.ALL_MONTHS === 'true' ? Infinity : MONTHS;
  let failed = false;
  for (const line of readdirSync(join(dir, 'latest')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))) {
    // one broken line must not stop the others
    try {
      const reply = await send(JSON.stringify(lineToSend(dir, line, months)));
      const text = await reply.text();
      console.log(`${line}: ${reply.status} ${text}`);
      failed ||= !reply.ok;
    } catch (e) {
      console.log(`${line}: ${(e as Error).message}`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
}
