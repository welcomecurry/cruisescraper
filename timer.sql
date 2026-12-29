-- Starts the reads from the app's Supabase database, because GitHub's own schedule cannot be relied on:
-- on 2026-12-29 it started one read of about ten. Run this once in the SQL editor. Running it again is safe.
-- It needs a GitHub token in the Vault, named scraper_timer, with only "Actions: read and write" on this repository.
-- To stop: select cron.unschedule(jobname) from cron.job where jobname like 'scrape-%';

create extension if not exists pg_cron;
create extension if not exists pg_net;
create schema if not exists scraper_timer;
revoke all on schema scraper_timer from public;

/** Asks GitHub to start a workflow. With `rest`, only if the US was not read for that long, so spare starts cost
 * nothing. Carnival stands for all lines: the read of other countries takes Royal Caribbean's US prices along. */
create or replace function scraper_timer.start(workflow text, rest interval default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare token text;
begin
  if rest is not null and exists (
    select 1 from public.fare_loads where line_id = 'carnival' and country = 'US' and checked_at > now() - rest
  ) then return null; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name = 'scraper_timer';
  if token is null then raise exception 'The Vault has no secret named scraper_timer'; end if;
  return net.http_post(
    url := 'https://api.github.com/repos/welcomecurry/cruisescraper/actions/workflows/' || workflow || '/dispatches',
    body := '{"ref":"main","inputs":{"only_if_due":"true"}}'::jsonb,
    headers := jsonb_build_object('Authorization', 'Bearer ' || token, 'Accept', 'application/vnd.github+json',
      'Content-Type', 'application/json', 'User-Agent', 'scraper-timer'),
    timeout_milliseconds := 20000);
end $$;
revoke all on function scraper_timer.start(text, interval) from public;

-- Oceania, in a job of its own.
select cron.schedule('scrape-slow', '17,47 1,5,9,13,17,21 * * *', $$select scraper_timer.start('slow.yml')$$);

-- UTC. The spare starts are for a call that GitHub did not answer.
select cron.schedule('scrape-nightly', '2,22,42 4 * * *', $$select scraper_timer.start('scrape.yml', '3 hours')$$);
select cron.schedule('scrape-between', '7,27,47 0,8,12,16,20 * * *', $$select scraper_timer.start('check.yml', '3 hours')$$);
select cron.schedule('scrape-countries', '32 5 * * *', $$select scraper_timer.start('countries.yml')$$);
select cron.schedule('scrape-countries-spare', '32 6 * * *', $$select scraper_timer.start('countries.yml')$$);
