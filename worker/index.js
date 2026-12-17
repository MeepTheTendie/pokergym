// Poker Gym edge worker: routing, redirects, first-party PostHog proxy, web push,
// Pro API, and aggregate visit counting in front of static assets. Runs first
// for paths listed in wrangler.jsonc assets.run_worker_first (plus asset-miss
// fallback). Counting failures never prevent serving assets.
import { countBucket, dataPoint } from './count.js';
import { cleanCampaign } from '../src/rpg/links.js';
import { isIngestPath, proxyPostHog } from './proxy.js';
import { SECURITY_HEADERS } from './security.js';
import {
  importVapidKey, isPushEndpoint, sendPush, subscriptionId, validSubscription, validateSubscriptionKey,
} from './push.js';
import { handleProApi, isProApiPath } from './pro.js';
import { isCrossSite, jsonResponse, readBoundedJson } from './http.js';

// One reminder a day, 09:00 America/Chicago in winter / 08:00 in summer.
// The copy says "a reminder", never "every day at a time", so DST is harmless.
const PUSH_PAYLOAD = JSON.stringify({
  title: 'Play Poker Gym',
  body: 'Today\u2019s drill is ready \u2014 four games, five hands each.',
  url: '/web/?daily=1&ref=push',
  tag: 'daily-drill',
});

// A hard ceiling on stored subscriptions. The endpoint is unauthenticated, so
// without a cap an attacker with many addresses can grow the namespace (and the
// daily send loop) without bound. Re-subscribing an existing device is still
// allowed at the ceiling: only brand-new devices are refused.
const MAX_SUBSCRIPTIONS = 1000;

async function countSubscriptions(kv) {
  let total = 0;
  let cursor;
  do {
    const page = await kv.list({ prefix: 'sub:', cursor, limit: 1000 });
    total += page.keys.length;
    if (total >= MAX_SUBSCRIPTIONS) return total;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return total;
}

async function subscribe(request, env) {
  if (!env.PUSH_SUBS) return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  if (isCrossSite(request)) return jsonResponse({ ok: false, error: 'forbidden' }, 403);
  const body = await readBoundedJson(request, 4096);
  if (!body || !(await validateSubscriptionKey(body))) return jsonResponse({ ok: false, error: 'invalid' }, 400);
  try {
    const id = await subscriptionId(body.endpoint);
    const key = `sub:${id}`;
    if (!(await env.PUSH_SUBS.get(key))) {
      const total = await countSubscriptions(env.PUSH_SUBS);
      if (total >= MAX_SUBSCRIPTIONS) {
        return jsonResponse({ ok: false, error: 'full' }, 503);
      }
    }
    const record = {
      endpoint: body.endpoint,
      keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
      created: new Date().toISOString(),
    };
    await env.PUSH_SUBS.put(key, JSON.stringify(record));
    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  }
}

async function unsubscribe(request, env) {
  if (!env.PUSH_SUBS) return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  if (isCrossSite(request)) return jsonResponse({ ok: false, error: 'forbidden' }, 403);
  const body = await readBoundedJson(request, 4096);
  const endpoint = body && typeof body.endpoint === 'string' ? body.endpoint : '';
  if (!isPushEndpoint(endpoint)) return jsonResponse({ ok: false, error: 'invalid' }, 400);
  try {
    await env.PUSH_SUBS.delete(`sub:${await subscriptionId(endpoint)}`);
    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  }
}

// Re-emit the asset response with the shared security headers. The worker runs
// first for the HTML entry pages, where Cloudflare does not apply _headers.
function secure(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if (!headers.has('cache-control')) {
    headers.set('cache-control', 'public, max-age=0, must-revalidate');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function redirect(href, status = 302) {
  return new Response(null, {
    status,
    headers: { location: href, ...SECURITY_HEADERS },
  });
}

const GUIDE_REDIRECTS = {
  '/guides/blackjack-12-vs-2-stand/': '/guides/blackjack-12-vs-2-hit/',
};

function capParam(value, max = 100) {
  return value ? value.slice(0, max) : '';
}

// Crew link checks carry ?pg_test=1 so the page never counts them
// (web/posthog-loader.js). Short links must pass the flag through.
function keepTestFlag(from, target) {
  const flag = from.searchParams.get('pg_test');
  if (flag === '0' || flag === '1') target.searchParams.set('pg_test', flag);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Keep every visitor on one save/install origin. Redirect the whole www
    // host to the bare domain first so shortlinks, APIs, saves, and visitor
    // counts never split across two origins.
    if (url.hostname === 'www.playpokergym.com') {
      url.hostname = 'playpokergym.com';
      url.protocol = 'https:';
      const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308;
      return redirect(url.href, status);
    }
    // Typed-path attribution: a short path printed on video end screens so
    // hand-typed visitors become attributable (ControlDoc 2026-10-23).
    if (url.pathname === '/go' || url.pathname === '/go/') {
      const target = new URL('/web/', url.origin);
      target.searchParams.set('ref', 'endscreen');
      target.searchParams.set('utm_content', 'typed');
      keepTestFlag(url, target);
      return redirect(target.href, 302);
    }
    // Wes's daily X posts: playpokergym.com/x (optionally /x?c=<topic>) so X
    // traffic is attributable even when the app strips the t.co referrer.
    if (url.pathname === '/x' || url.pathname === '/x/') {
      const target = new URL('/web/', url.origin);
      target.searchParams.set('ref', 'x');
      target.searchParams.set('utm_source', 'x');
      target.searchParams.set('utm_medium', 'social');
      target.searchParams.set('utm_campaign', 'wes-daily');
      const content = capParam(cleanCampaign(url.searchParams.get('c')));
      if (content) target.searchParams.set('utm_content', content);
      keepTestFlag(url, target);
      return redirect(target.href, 302);
    }
    // Canonical social-reel entry. Captions post a short link
    // (playpokergym.com/reel?src=fb&c=p1-QF) instead of hand-typed UTMs, so a
    // reel can never be mis-attributed to the wrong platform (e.g. a Facebook
    // reel tagged utm_source=yt, which is what happened on 2026-11-01).
    if (url.pathname === '/reel' || url.pathname === '/reel/') {
      const src = capParam(cleanCampaign(url.searchParams.get('src') || 'fb')).toLowerCase();
      const platform = src === 'yt' ? 'youtube' : src === 'ig' ? 'reels' : 'facebook';
      const utmSource = src === 'yt' ? 'yt' : src === 'ig' ? 'ig' : 'fb';
      const target = new URL('/web/', url.origin);
      target.searchParams.set('ref', platform);
      target.searchParams.set('utm_source', utmSource);
      target.searchParams.set('utm_medium', 'reel');
      target.searchParams.set('utm_campaign', capParam(cleanCampaign(url.searchParams.get('camp'))) || 'hooktest1112');
      // Keep both the c=/clip deeplink passthrough added on main and #111's
      // cleaning of pasted campaign values (trailing backticks/quotes/space).
      const clip = capParam(cleanCampaign(url.searchParams.get('c') || url.searchParams.get('clip')));
      const content = clip || capParam(cleanCampaign(url.searchParams.get('utm_content')));
      if (content) target.searchParams.set('utm_content', content);
      if (clip) target.searchParams.set('c', clip);
      if (url.searchParams.get('daily') === '1') target.searchParams.set('daily', '1');
      keepTestFlag(url, target);
      return redirect(target.href, 302);
    }
    // PostHog is proxied through our own origin (see worker/proxy.js). This is
    // never counted and never wrapped in the page security headers.
    if (isIngestPath(url.pathname)) {
      try {
        return await proxyPostHog(request);
      } catch {
        return new Response('analytics proxy unavailable', { status: 502, headers: { 'x-content-type-options': 'nosniff' } });
      }
    }
    // Web push: the only return path that does not need a platform's
    // permission. Same-origin POSTs from the recap; no PII is stored.
    if (url.pathname === '/push/subscribe') {
      if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
      return subscribe(request, env);
    }
    if (url.pathname === '/push/unsubscribe') {
      if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
      return unsubscribe(request, env);
    }
    // Gym Pro: Ko-fi webhook and code-fetch/restore endpoints.
    if (isProApiPath(url.pathname)) {
      return handleProApi(request, env);
    }
    // Retired guide slugs. 12 vs 2 was published as "stand" but the coach and
    // basic strategy say hit, so the page moved to a slug that matches (2026-11-02).
    const moved = GUIDE_REDIRECTS[url.pathname] || GUIDE_REDIRECTS[url.pathname + '/'];
    if (moved) {
      return redirect(new URL(moved + url.search, url.origin).href, 301);
    }
    if (!env?.ASSETS) {
      return new Response('assets unavailable', { status: 503, headers: SECURITY_HEADERS });
    }
    let bucket = null;
    try { bucket = countBucket(request); } catch { bucket = null; }
    const response = await env.ASSETS.fetch(request);
    // Only a served page counts: /web and /web/index.html answer with a
    // redirect to /web/, which is then counted once on arrival.
    if (bucket && env.VISITS && response.status >= 200 && response.status < 300) {
      try {
        ctx.waitUntil(Promise.resolve().then(() => env.VISITS.writeDataPoint(dataPoint(bucket))).catch(() => {}));
      } catch {
        // Counting must never delay or break a page view.
      }
    }
    return secure(response);
  },

  // Daily reminder. Dead subscriptions are deleted on 404/410 (or a tagged
  // invalid subscriber p256dh key) so the list does not rot; server VAPID
  // key errors abort the run before touching any stored subscriptions.
  async scheduled(event, env, ctx) {
    if (!env.PUSH_SUBS || !env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return;
    let signingKey;
    try {
      signingKey = await importVapidKey(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    } catch (err) {
      console.error('push: invalid VAPID key configuration', err?.message || err);
      return;
    }
    const tokenCache = new Map();
    const vapid = {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT || 'mailto:meep@mail.grokbot.com',
      signingKey,
      tokenCache,
    };
    const BATCH_SIZE = 10;
    const run = (async () => {
      let cursor;
      let sent = 0;
      let dead = 0;
      let failed = 0;
      try {
        do {
          const page = await env.PUSH_SUBS.list({ prefix: 'sub:', cursor, limit: 500 });
          const subKeys = page.keys.filter((k) => k.name.startsWith('sub:'));
          for (let i = 0; i < subKeys.length; i += BATCH_SIZE) {
            const batch = subKeys.slice(i, i + BATCH_SIZE);
            await Promise.all(batch.map(async (key) => {
              let raw;
              try { raw = await env.PUSH_SUBS.get(key.name); } catch { failed++; return; }
              if (!raw) return;
              let record;
              try { record = JSON.parse(raw); } catch {
                await env.PUSH_SUBS.delete(key.name).catch(() => {});
                dead++;
                return;
              }
              if (!validSubscription(record)) {
                await env.PUSH_SUBS.delete(key.name).catch(() => {});
                dead++;
                return;
              }
              try {
                const status = await sendPush(record, PUSH_PAYLOAD, vapid);
                if (status === 404 || status === 410) {
                  await env.PUSH_SUBS.delete(key.name).catch(() => {});
                  dead++;
                } else if (status >= 200 && status < 300) {
                  sent++;
                } else {
                  failed++;
                }
              } catch (err) {
                if (err?.subscriberKeyInvalid) {
                  await env.PUSH_SUBS.delete(key.name).catch(() => {});
                  dead++;
                } else {
                  failed++;
                }
              }
            }));
          }
          cursor = page.list_complete ? undefined : page.cursor;
        } while (cursor);
      } catch (err) {
        failed++;
        console.error('push: list error', err?.message || err);
      }
      console.log(`push: sent ${sent}, dead ${dead}, failed ${failed}`);
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(run); else await run();
  },
};
