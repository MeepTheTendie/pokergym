import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PUBLISHED_REFS } from '../src/rpg/links.js';
import { GUIDE_PATHS, pathBucket, isPageLike, countBucket, dataPoint } from '../worker/count.js';
import worker from '../worker/index.js';
import { subscriptionId } from '../worker/push.js';
import { SECURITY_HEADERS, headersFileText } from '../worker/security.js';
import { buildQuery, formatTable, playersByDayQuery, stageReachQuery, eventTotalsQuery, formatPlayers, formatStages, formatEvents, notTestClause } from '../scripts/stats.mjs';

const nav = (url, extra = {}) => new Request(url, { headers: { 'sec-fetch-mode': 'navigate', ...extra } });

test('path buckets: published pages only, URL variants normalised', () => {
  assert.equal(pathBucket('/'), '/');
  for (const p of ['/web/', '/web', '/web/index.html']) assert.equal(pathBucket(p), '/web/');
  for (const p of ['/guides/unknown/', '/guides/weekly-01/style.css', '/web/privacy.html', '/sitemap.xml', '/og.png', '/robots.txt', '/web/app.js', '/src/rpg/links.js', '/sw.js', '/web/index.htm', '/WEB/']) assert.equal(pathBucket(p), null, p);
});

test('page-like predicate: navigations and HTML requests only', () => {
  assert.equal(isPageLike(new Headers({ 'sec-fetch-mode': 'navigate' })), true);
  assert.equal(isPageLike(new Headers({ 'sec-fetch-mode': 'cors', accept: 'text/html' })), false);
  assert.equal(isPageLike(new Headers({ 'sec-fetch-mode': 'no-cors' })), false);
  assert.equal(isPageLike(new Headers({ accept: 'text/html,application/xhtml+xml' })), true);
  assert.equal(isPageLike(new Headers({ accept: '*/*' })), false);
  assert.equal(isPageLike(new Headers()), false);
});

test('countBucket uses the shared PUBLISHED_REFS whitelist', () => {
  for (const ref of PUBLISHED_REFS) assert.deepEqual(countBucket(nav(`https://playpokergym.com/web/?ref=${ref}&d=3`)), { path: '/web/', ref });
  assert.deepEqual(countBucket(nav('https://playpokergym.com/')), { path: '/', ref: 'none' });
  assert.deepEqual(countBucket(nav('https://playpokergym.com/?ref=SHARE')), { path: '/', ref: 'other' });
  assert.deepEqual(countBucket(nav('https://playpokergym.com/web?ref=' + 'x'.repeat(500))), { path: '/web/', ref: 'other' });
  assert.deepEqual(countBucket(nav('https://playpokergym.com/guides/blackjack/?ref=hn')), { path: '/guides/blackjack/', ref: 'hn' });
  assert.equal(countBucket(new Request('https://playpokergym.com/web/', { method: 'POST', headers: { 'sec-fetch-mode': 'navigate' } })), null);
  assert.equal(countBucket(new Request('https://playpokergym.com/web/', { headers: { 'sec-fetch-mode': 'cors' } })), null);
});

test('data point carries only path and ref', () => {
  assert.deepEqual(dataPoint({ path: '/web/', ref: 'hn' }), { indexes: ['v1'], blobs: ['/web/', 'hn'], doubles: [1] });
});

function env({ throws = false, status = 200 } = {}) {
  const points = []; const served = [];
  return {
    points, served,
    VISITS: { writeDataPoint(p) { if (throws) throw new Error('AE down'); points.push(p); } },
    ASSETS: { fetch(req) { served.push(new URL(req.url).pathname); return new Response(status === 200 ? 'ok' : null, { status }); } },
  };
}
function ctx() { const waits = []; return { waits, waitUntil(p) { waits.push(p); } }; }

test('www homepage enters canonical save origin with attribution preserved', async () => {
  const e = env(); const c = ctx();
  const response = await worker.fetch(nav('https://www.playpokergym.com/?ref=youtube&daily=1'), e, c);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get('location'), 'https://playpokergym.com/?ref=youtube&daily=1');
  assert.deepEqual(e.served, []);
  assert.deepEqual(e.points, []);
  assert.equal(c.waits.length, 0);
  for (const address of ['https://playpokergym.com/', 'https://playpokergym.com/web/']) {
    assert.equal((await worker.fetch(nav(address), e, c)).status, 200);
  }
  const wwwWeb = await worker.fetch(nav('https://www.playpokergym.com/web/'), e, c);
  assert.equal(wwwWeb.status, 301);
  assert.equal(wwwWeb.headers.get('location'), 'https://playpokergym.com/web/');
});

test('typed path /go redirects to the trainer with endscreen attribution', async () => {
  const e = env(); const c = ctx();
  const response = await worker.fetch(nav('https://playpokergym.com/go'), e, c);
  assert.equal(response.status, 302);
  const loc = new URL(response.headers.get('location'));
  assert.equal(loc.pathname, '/web/');
  assert.equal(loc.searchParams.get('ref'), 'endscreen');
  assert.equal(loc.searchParams.get('utm_content'), 'typed');
  assert.deepEqual(e.served, []);
  assert.deepEqual(e.points, []);
  assert.equal(c.waits.length, 0);
});

test('short links pass the crew test flag through to the page', async () => {
  const e = env(); const c = ctx();
  for (const link of ['https://playpokergym.com/reel?src=fb&c=nine-vs-three&pg_test=1', 'https://playpokergym.com/go?pg_test=1', 'https://playpokergym.com/x?c=t&pg_test=1']) {
    const loc = new URL((await worker.fetch(nav(link), e, c)).headers.get('location'));
    assert.equal(loc.searchParams.get('pg_test'), '1', link);
  }
  const plain = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=fb&c=p1-QF'), e, c)).headers.get('location'));
  assert.equal(plain.searchParams.has('pg_test'), false);
});

test('reel link /reel stamps platform attribution instead of relying on captions', async () => {
  const e = env(); const c = ctx();
  const response = await worker.fetch(nav('https://playpokergym.com/reel?src=fb&c=p1-QF'), e, c);
  assert.equal(response.status, 302);
  const loc = new URL(response.headers.get('location'));
  assert.equal(loc.pathname, '/web/');
  assert.equal(loc.searchParams.get('ref'), 'facebook');
  assert.equal(loc.searchParams.get('utm_source'), 'fb');
  assert.equal(loc.searchParams.get('utm_medium'), 'reel');
  assert.equal(loc.searchParams.get('utm_campaign'), 'hooktest1112');
  assert.equal(loc.searchParams.get('utm_content'), 'p1-QF');
  assert.equal(loc.searchParams.get('c'), 'p1-QF');
  assert.deepEqual(e.served, []);
  assert.deepEqual(e.points, []);
  assert.equal(c.waits.length, 0);
  // Instagram and YouTube variants
  const ig = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=ig&c=ig-bio'), e, c)).headers.get('location'));
  assert.equal(ig.searchParams.get('ref'), 'reels');
  assert.equal(ig.searchParams.get('utm_source'), 'ig');
  const yt = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=yt&c=p2-AF&camp=p5bonus1031&daily=1'), e, c)).headers.get('location'));
  assert.equal(yt.searchParams.get('ref'), 'youtube');
  assert.equal(yt.searchParams.get('utm_source'), 'yt');
  assert.equal(yt.searchParams.get('utm_campaign'), 'p5bonus1031');
  assert.equal(yt.searchParams.get('daily'), '1');
});

test('x link /x tags the owner daily X posts', async () => {
  const e = env(); const c = ctx();
  const response = await worker.fetch(nav('https://playpokergym.com/x?c=soft17'), e, c);
  assert.equal(response.status, 302);
  const loc = new URL(response.headers.get('location'));
  assert.equal(loc.pathname, '/web/');
  assert.equal(loc.searchParams.get('ref'), 'x');
  assert.equal(loc.searchParams.get('utm_source'), 'x');
  assert.equal(loc.searchParams.get('utm_medium'), 'social');
  assert.equal(loc.searchParams.get('utm_campaign'), 'wes-daily');
  assert.equal(loc.searchParams.get('utm_content'), 'soft17');
  const bare = new URL((await worker.fetch(nav('https://playpokergym.com/x'), e, c)).headers.get('location'));
  assert.equal(bare.searchParams.get('utm_content'), null);
  assert.deepEqual(e.served, []);
});

test('campaign values are trimmed of trailing backticks, quotes and whitespace', async () => {
  const e = env(); const c = ctx();
  // A short link whose ?c= value picked up a trailing backtick (e.g. copied out
  // of a Markdown code span) must forward a clean utm_content.
  const reel = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=ig&c=ig-bio%60'), e, c)).headers.get('location'));
  assert.equal(reel.searchParams.get('utm_content'), 'ig-bio');
  assert.equal(reel.searchParams.get('utm_source'), 'ig');
  assert.equal(reel.searchParams.get('ref'), 'reels');
  // utm_content passthrough and campaign value are cleaned too.
  const passthrough = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=fb&utm_content=p1-QF%60&camp=hooktest1112%60'), e, c)).headers.get('location'));
  assert.equal(passthrough.searchParams.get('utm_content'), 'p1-QF');
  assert.equal(passthrough.searchParams.get('utm_campaign'), 'hooktest1112');
  // A backticked src still resolves to the right platform instead of falling
  // through to the facebook default.
  const igSrc = new URL((await worker.fetch(nav('https://playpokergym.com/reel?src=ig%60&c=x'), e, c)).headers.get('location'));
  assert.equal(igSrc.searchParams.get('utm_source'), 'ig');
  assert.equal(igSrc.searchParams.get('ref'), 'reels');
  // /x forwards a cleaned utm_content as well.
  const x = new URL((await worker.fetch(nav('https://playpokergym.com/x?c=soft17%60'), e, c)).headers.get('location'));
  assert.equal(x.searchParams.get('utm_content'), 'soft17');
});

test('worker counts a page view and always serves assets', async () => {
  const e = env(); const c = ctx();
  const res = await worker.fetch(nav('https://playpokergym.com/web/?ref=share&d=9', { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'X', cookie: 'a=b' }), e, c);
  await Promise.all(c.waits);
  assert.equal(await res.text(), 'ok');
  assert.deepEqual(e.points, [{ indexes: ['v1'], blobs: ['/web/', 'share'], doubles: [1] }]);
  assert.ok(!JSON.stringify(e.points).includes('203.0.113.9'));
  assert.deepEqual(e.served, ['/web/']);
});

test('worker still serves when counting fails or is unbound', async () => {
  const e = env({ throws: true }); const c = ctx();
  const res = await worker.fetch(nav('https://playpokergym.com/'), e, c);
  await Promise.all(c.waits);
  assert.equal(await res.text(), 'ok');
  const unbound = env(); delete unbound.VISITS;
  assert.equal(await (await worker.fetch(nav('https://playpokergym.com/'), unbound, ctx())).text(), 'ok');
  const assetEnv = env(); const c2 = ctx();
  await worker.fetch(new Request('https://playpokergym.com/web/app.js'), assetEnv, c2);
  assert.equal(c2.waits.length, 0);
  // A redirect (/web -> /web/) is not counted; the follow-up /web/ is.
  const redirect = env({ status: 307 }); const c3 = ctx();
  const r = await worker.fetch(nav('https://playpokergym.com/web'), redirect, c3);
  assert.equal(r.status, 307);
  assert.equal(c3.waits.length, 0);
});

test('every served response carries the shared security headers', async () => {
  const e = env(); const c = ctx();
  const res = await worker.fetch(nav('https://playpokergym.com/web/'), e, c);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, name);
  // Scripts may not run inline, so any future inline <script> must be hashed.
  assert.doesNotMatch(SECURITY_HEADERS['content-security-policy'], /script-src[^;]*'unsafe-inline'/);
  // Status (and body) survive the header rewrite, including 304s and redirects.
  assert.equal(await res.text(), 'ok');
  assert.equal((await worker.fetch(nav('https://playpokergym.com/web/'), env({ status: 304 }), ctx())).status, 304);
  assert.match(headersFileText(), /^\/\*[\s\S]*\n$/);
  assert.match(headersFileText(), /\n {2}content-security-policy: default-src 'self'; script-src 'self';/);
});

test('wrangler config: worker + assets binding, array run_worker_first, AE dataset, custom domain', async () => {
  const raw = await readFile('wrangler.jsonc', 'utf8');
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(cfg.main, 'worker/index.js');
  assert.equal(cfg.assets.binding, 'ASSETS');
  assert.ok(Array.isArray(cfg.assets.run_worker_first));
  assert.deepEqual(cfg.assets.run_worker_first, [
    '/', '/go', '/go/', '/x', '/x/', '/reel', '/reel/',
    '/web/', '/web', '/web/index.html', '/web/privacy', '/web/privacy.html',
    '/about/*', '/pro/*', '/guides/*', '/ingest', '/ingest/*', '/push/*', '/api/*',
  ]);
  for (const p of ['/', '/web/', '/web', '/web/index.html']) assert.ok(pathBucket(p), `${p} is a counted path`);
  assert.deepEqual(cfg.analytics_engine_datasets, [{ binding: 'VISITS', dataset: 'pokergym_visits' }]);
  assert.ok(cfg.routes.some(r => r.pattern === 'playpokergym.com' && r.custom_domain));
  assert.equal(cfg.workers_dev, false);
});

test('stats query and table label', () => {
  assert.match(buildQuery(30), /FROM pokergym_visits/);
  assert.match(buildQuery(30), /INTERVAL '30' DAY/);
  const table = formatTable([{ day: '2026-10-14', path: '/web/', ref: 'share', count: 3 }]);
  assert.match(table, /page-like requests, not people/);
  assert.match(table, /2026-10-14\s+\/web\/\s+share\s+3/);
  assert.match(formatTable([]), /no counted requests/);
});

test('stats: clean-traffic report counts browser profiles, not requests', () => {
  assert.match(playersByDayQuery(14), /count\(DISTINCT person_id\)/);
  assert.match(playersByDayQuery(14), /INTERVAL 14 DAY/);
  assert.match(playersByDayQuery(14), /event = '\$pageview'/, 'only a pageview proves someone was here today');
  assert.match(stageReachQuery(30), /finished_the_daily_drill/);
  assert.match(stageReachQuery(30), /event = 'open_trainer'/);
  assert.match(eventTotalsQuery(30), /event NOT IN \(/);

  const stages = formatStages({ saw_a_page: 10, opened_the_trainer: 6, started_a_session: 5, finished_five_hands: 3, finished_the_daily_drill: 1 });
  assert.match(stages, /browser profiles reaching each stage/);
  assert.match(stages, /saw a page\s+10/);
  assert.match(stages, /finished the daily drill\s+1/);
  assert.match(formatStages({}), /saw a page\s+0/);

  const players = formatPlayers([{ day: '2026-10-17', people: 4 }]);
  assert.match(players, /CLEAN TRAFFIC/);
  assert.match(players, /2026-10-17\s+4/);
  assert.match(formatPlayers([]), /nobody yet/);

  assert.match(formatEvents([{ event: 'game_start', times: 9, people: 3 }]), /game_start\s+9\s+3/);
  assert.match(formatEvents([]), /nothing yet/);
});

test('stats: probe and scripted automation visits are excluded', () => {
  const clause = notTestClause();
  assert.match(clause, /'diag_pipeline_check'/);
  assert.match(clause, /person_id NOT IN \('ba45edef-/);
  assert.match(clause, /properties\.\$raw_user_agent IS NULL OR/);
  assert.match(clause, /NOT LIKE '%Edge\/12\.246%'/);
  assert.match(clause, /\$virt_traffic_type/);
  assert.match(clause, /NOT IN \('Bot', 'Automation', 'AI Agent'\)/);
});

test('stats: unfurl-bot visits are excluded at 16:00 America/Chicago', () => {
  const clause = notTestClause();
  assert.match(clause, /properties\.\$viewport_width = 1366/);
  assert.match(clause, /properties\.\$viewport_height = 768/);
  assert.match(clause, /properties\.\$screen_width = 1920/);
  assert.match(clause, /properties\.\$screen_height = 1080/);
  assert.match(clause, /toHour\(toTimeZone\(first_ts, 'America\/Chicago'\)\) = 16/);
  assert.match(clause, /toMinute\(toTimeZone\(first_ts, 'America\/Chicago'\)\) <= 5/);
  assert.match(clause, /toHour\(toTimeZone\(timestamp, 'America\/Chicago'\)\) = 16/);
  assert.match(clause, /toMinute\(toTimeZone\(timestamp, 'America\/Chicago'\)\) <= 5/);
  assert.match(clause, /open_trainer/);
  assert.match(clause, /game_start/);
  assert.match(clause, /\$pageview/);
});

test('stats: a 1920x1080 screen with a normal window size is kept', () => {
  const clause = notTestClause();
  // The exclusion requires BOTH the 1366x768 viewport and the 1920x1080 screen,
  // so a real player whose window is not 1366x768 survives the filter.
  assert.match(clause, /properties\.\$viewport_width = 1366/);
  assert.match(clause, /properties\.\$viewport_height = 768/);
  assert.match(clause, /properties\.\$screen_width = 1920/);
  assert.match(clause, /properties\.\$screen_height = 1080/);
});

test('stats: an unfurl bot whose $pageview lands before open_trainer is excluded', () => {
  const clause = notTestClause();
  // Condition 1 must allow $pageview as the first event, since 15 of 16
  // cluster members have $pageview a few ms before open_trainer.
  assert.match(clause, /event IN \('\$pageview', 'open_trainer'\)/);
  assert.match(clause, /argMin\(event, timestamp\)/);
  assert.match(clause, /IN \('\$pageview', 'open_trainer'\)/);
});

test('stats: a 1366x768 visitor in the post window who then fires game_start is kept', () => {
  const clause = notTestClause();
  // The exclusion subquery must require no later interaction events, so a
  // visitor who fires game_start survives the filter. Q1 rescue is unchanged.
  assert.match(clause, /person_id NOT IN \(SELECT DISTINCT person_id FROM events WHERE event IN/);
  assert.match(clause, /'game_start'/);
  assert.match(clause, /'start_training'/);
  assert.match(clause, /'start_daily'/);
});

test('stats: a normal visitor is kept', () => {
  const clause = notTestClause();
  // The clause is an exclusion list, so a normal visitor matches none of it.
  assert.doesNotMatch(clause, /person_id NOT IN \('normal/);
  assert.match(clause, /person_id NOT IN COHORT/);
});

test('stats: stageReachQuery handles dates before open_trainer existed', () => {
  assert.match(stageReachQuery(30), /event = 'open_trainer'/);
  assert.match(stageReachQuery(30), /properties\.\$pathname = '\/web\/'/);
});


test('guide campaign attribution excludes private queries, assets, cache fills and failed pages', async () => {
  for (const path of GUIDE_PATHS) {
    for (const variant of [path, path.slice(0, -1), `${path}index.html`]) {
      assert.equal(pathBucket(variant), path);
    }
  }
  const e = env(); const c = ctx();
  const url = 'https://playpokergym.com/guides/weekly-01/?ref=youtube&email=private@example.invalid';
  assert.equal((await worker.fetch(nav(url), e, c)).status, 200);
  await Promise.all(c.waits);
  assert.deepEqual(e.points, [{ indexes: ['v1'], blobs: ['/guides/weekly-01/', 'youtube'], doubles: [1] }]);
  for (const request of [
    new Request(url, { headers: { 'sec-fetch-mode': 'cors', accept: 'text/html' } }),
    new Request(url, { method: 'HEAD', headers: { accept: 'text/html' } }),
    nav('https://playpokergym.com/guides/weekly-01/style.css'),
    nav('https://playpokergym.com/guides/unknown/'),
  ]) assert.equal(countBucket(request), null);
  for (const status of [307, 404, 500]) {
    const failed = env({ status }); const failedCtx = ctx();
    assert.equal((await worker.fetch(nav(url), failed, failedCtx)).status, status);
    assert.deepEqual(failed.points, []);
    assert.equal(failedCtx.waits.length, 0);
  }
});

test('stats: a one-pageview profile with a headless fingerprint is excluded', () => {
  const clause = notTestClause();
  // No interaction and a default headless canvas is the whole profile, so the
  // exclusion is narrow: pageviews=1 AND active_days=1 AND interactions=0.
  assert.match(clause, /pageviews = 1/);
  assert.match(clause, /active_days = 1/);
  assert.match(clause, /interactions = 0/);
  assert.match(clause, /browser_events = 0/);
  assert.match(clause, /screen_width = 800 AND screen_height = 600/);
  assert.match(clause, /screen_width = 1366 AND screen_height = 1400/);
  assert.match(clause, /screen_width = 2000 AND screen_height = 2000/);
  assert.match(clause, /preview_opens > 0/);
  assert.match(clause, /properties\.preview = true/);
  // Auto-fired play events must not make a headless profile look human.
  assert.match(clause, /countIf\(event IN \('decision_made', 'hand_complete', 'session_complete', 'daily_complete', 'recap_view', 'recap_tap', 'share', 'feedback_submit', 'cta_click'\)\) AS interactions/);
  assert.doesNotMatch(clause, /countIf\(event IN \([^)]*'start_daily'[^)]*\)\) AS interactions/);
});

function kvStub({ pageLimit = 1000, forcePartialEmpty = false } = {}) {
  const map = new Map();
  return {
    map,
    async put(key, value) { map.set(key, value); },
    async get(key) { return map.get(key) ?? null; },
    async delete(key) { map.delete(key); },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      const all = [...map.keys()]
        .filter(name => !prefix || name.startsWith(prefix))
        .sort()
        .map(name => ({ name }));
      if (forcePartialEmpty && !cursor) {
        return { keys: all.slice(0, Math.floor(all.length / 2)), list_complete: false, cursor: 'page2' };
      }
      if (forcePartialEmpty && cursor === 'page2') {
        return { keys: all.slice(Math.floor(all.length / 2)), list_complete: true };
      }
      const start = cursor ? Number(cursor) : 0;
      const effLimit = Math.min(limit, pageLimit);
      const slice = all.slice(start, start + effLimit);
      const next = start + effLimit;
      const list_complete = next >= all.length;
      return { keys: slice, list_complete, ...(list_complete ? {} : { cursor: String(next) }) };
    },
  };
}

test('push subscription is validated and stored, then removable', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const body = JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: raw, auth: Buffer.alloc(16, 7).toString('base64url') } });
  const e = { ...env(), PUSH_SUBS: kvStub() };
  const c = ctx();

  const ok = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', { method: 'POST', body }), e, c);
  assert.equal(ok.status, 200);
  assert.equal(e.PUSH_SUBS.map.size, 1);
  const stored = JSON.parse([...e.PUSH_SUBS.map.values()][0]);
  assert.equal(stored.endpoint, 'https://fcm.googleapis.com/fcm/send/abc');
  assert.equal(stored.keys.p256dh, raw);

  const bad = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', { method: 'POST', body: JSON.stringify({ endpoint: 'http://x', keys: {} }) }), e, c);
  assert.equal(bad.status, 400);
  const arbitrary = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', { method: 'POST', body: JSON.stringify({ endpoint: 'https://attacker.example/send/abc', keys: { p256dh: raw, auth: Buffer.alloc(16, 7).toString('base64url') } }) }), e, c);
  assert.equal(arbitrary.status, 400);
  const oversized = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', {
    method: 'POST', headers: { 'content-length': '5000' }, body: 'x',
  }), e, c);
  assert.equal(oversized.status, 400);
  assert.equal(e.PUSH_SUBS.map.size, 1);

  const gone = await worker.fetch(new Request('https://playpokergym.com/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }) }), e, c);
  assert.equal(gone.status, 200);
  assert.equal(e.PUSH_SUBS.map.size, 0);
});

test('push unsubscribe rejects endpoints outside the push-service allowlist', async () => {
  const e = { ...env(), PUSH_SUBS: kvStub() };
  e.PUSH_SUBS.map.set('sub:seed', '{"endpoint":"https://fcm.googleapis.com/fcm/send/abc"}');
  const c = ctx();
  for (const endpoint of [
    'https://attacker.example/send/abc',
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user:pw@fcm.googleapis.com/fcm/send/abc',
    '',
  ]) {
    const res = await worker.fetch(new Request('https://playpokergym.com/push/unsubscribe', {
      method: 'POST', body: JSON.stringify({ endpoint }),
    }), e, c);
    assert.equal(res.status, 400, endpoint);
    assert.deepEqual(await res.json(), { ok: false, error: 'invalid' });
  }
});

test('push subscribe refuses a brand-new device once the namespace ceiling is reached', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const keys = { p256dh: raw, auth: Buffer.alloc(16, 7).toString('base64url') };
  const endpoint = 'https://fcm.googleapis.com/fcm/send/known';
  const e = { ...env(), PUSH_SUBS: kvStub() };
  for (let i = 0; i < 999; i++) e.PUSH_SUBS.map.set(`sub:seed-${i}`, '{}');
  e.PUSH_SUBS.map.set(`sub:${await subscriptionId(endpoint)}`, '{}');
  const c = ctx();

  const existing = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', {
    method: 'POST', body: JSON.stringify({ endpoint, keys }),
  }), e, c);
  assert.equal(existing.status, 200, 'an already-subscribed device may refresh at the ceiling');

  const fresh = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', {
    method: 'POST', body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/new', keys }),
  }), e, c);
  assert.equal(fresh.status, 503);
  assert.deepEqual(await fresh.json(), { ok: false, error: 'full' });
});

test('push subscribe reports unavailable when the KV binding is missing', async () => {
  const res = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', { method: 'POST', body: '{}' }), env(), ctx());
  assert.equal(res.status, 503);
});

test('the daily sender deletes a subscription the push service reports gone', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const kv = kvStub();
  await kv.put('sub:one', JSON.stringify({
    endpoint: 'https://fcm.googleapis.com/fcm/send/gone',
    keys: { p256dh: raw, auth: Buffer.alloc(16, 1).toString('base64url') },
  }));
  const signer = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', signer.privateKey);
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', signer.publicKey)).toString('base64url');
  const e = { PUSH_SUBS: kv, VAPID_PRIVATE_KEY: jwk.d, VAPID_PUBLIC_KEY: pub, VAPID_SUBJECT: 'mailto:t@e.com' };
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 410 });
  try {
    const c = ctx();
    await worker.scheduled({}, e, c);
    await Promise.all(c.waits);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(kv.map.size, 0);
});

test('www redirect uses 308 for POST and 301 for GET/HEAD', async () => {
  const e = env(); const c = ctx();
  const postRes = await worker.fetch(new Request('https://www.playpokergym.com/api/kofi', { method: 'POST', body: '{}' }), e, c);
  assert.equal(postRes.status, 308);
  assert.equal(postRes.headers.get('location'), 'https://playpokergym.com/api/kofi');
  const getRes = await worker.fetch(nav('https://www.playpokergym.com/about/'), e, c);
  assert.equal(getRes.status, 301);
  assert.equal(getRes.headers.get('location'), 'https://playpokergym.com/about/');
});

test('countBucket excludes ?pg_test=1 crew checks while keeping ?pg_test=0', () => {
  assert.equal(countBucket(nav('https://playpokergym.com/web/?ref=youtube&pg_test=1')), null);
  assert.deepEqual(countBucket(nav('https://playpokergym.com/web/?ref=youtube&pg_test=0')), { path: '/web/', ref: 'youtube' });
});

test('push subscribe handles list_complete=false under ceiling via pagination', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const keys = { p256dh: raw, auth: Buffer.alloc(16, 7).toString('base64url') };
  const e = { ...env(), PUSH_SUBS: kvStub({ forcePartialEmpty: true }) };
  for (let i = 0; i < 10; i++) e.PUSH_SUBS.map.set(`sub:seed-${i}`, '{}');

  const res = await worker.fetch(new Request('https://playpokergym.com/push/subscribe', {
    method: 'POST', body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/ok-paginated', keys }),
  }), e, ctx());
  assert.equal(res.status, 200);
  assert.equal(e.PUSH_SUBS.map.size, 11);
});

test('scheduled aborts without deleting subscriptions on invalid VAPID secret and prunes corrupt p256dh', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const validRaw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const badBytes = new Uint8Array(65);
  badBytes[0] = 0x04;
  const offCurveRaw = Buffer.from(badBytes).toString('base64url');

  const signer = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', signer.privateKey);
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', signer.publicKey)).toString('base64url');

  const kv1 = kvStub();
  await kv1.put('sub:good', JSON.stringify({
    endpoint: 'https://fcm.googleapis.com/fcm/send/good',
    keys: { p256dh: validRaw, auth: Buffer.alloc(16, 1).toString('base64url') },
  }));
  // Corrupt VAPID key must NOT wipe kv1.
  await worker.scheduled({}, { PUSH_SUBS: kv1, VAPID_PRIVATE_KEY: 'not-valid', VAPID_PUBLIC_KEY: pub }, ctx());
  assert.equal(kv1.map.size, 1, 'corrupt VAPID secret must not delete stored subscriptions');

  // With valid VAPID key + multi-page KV, corrupt p256dh is pruned while 500 failure is retained.
  const kv2 = kvStub({ pageLimit: 1 });
  await kv2.put('sub:badkey', JSON.stringify({
    endpoint: 'https://fcm.googleapis.com/fcm/send/badkey',
    keys: { p256dh: offCurveRaw, auth: Buffer.alloc(16, 1).toString('base64url') },
  }));
  await kv2.put('sub:keep500', JSON.stringify({
    endpoint: 'https://fcm.googleapis.com/fcm/send/keep500',
    keys: { p256dh: validRaw, auth: Buffer.alloc(16, 2).toString('base64url') },
  }));
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 500 });
  try {
    const c = ctx();
    await worker.scheduled({}, { PUSH_SUBS: kv2, VAPID_PRIVATE_KEY: jwk.d, VAPID_PUBLIC_KEY: pub }, c);
    await Promise.all(c.waits);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(kv2.map.has('sub:badkey'), false);
  assert.equal(kv2.map.has('sub:keep500'), true);
});
