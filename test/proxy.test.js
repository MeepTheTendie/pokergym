import test from 'node:test';
import assert from 'node:assert/strict';
import { isIngestPath, upstreamRequest } from '../worker/proxy.js';
import worker from '../worker/index.js';

test('ingest paths are recognised, everything else is not', () => {
  for (const p of ['/ingest', '/ingest/', '/ingest/static/array.js', '/ingest/e/', '/ingest/decide/?v=3']) {
    assert.equal(isIngestPath(p), true, p);
  }
  for (const p of ['/ingestx', '/ingestfoo', '/web/', '/', '/guides/blackjack/', '/src/games/videopoker.js']) {
    assert.equal(isIngestPath(p), false, p);
  }
});

test('ingest requests map to the right PostHog host', () => {
  assert.deepEqual(upstreamRequest('https://playpokergym.com/ingest/static/array.js'),
    { url: 'https://us-assets.i.posthog.com/static/array.js', isAsset: true });
  assert.deepEqual(upstreamRequest('https://playpokergym.com/ingest/e/?ip=1'),
    { url: 'https://us.i.posthog.com/e/?ip=1', isAsset: false });
  assert.deepEqual(upstreamRequest('https://playpokergym.com/ingest/decide/?v=3'),
    { url: 'https://us.i.posthog.com/decide/?v=3', isAsset: false });
  // The /ingest prefix is stripped and the query string preserved.
  assert.equal(upstreamRequest('https://playpokergym.com/ingest').url, 'https://us.i.posthog.com/');
  // Region override, and an unknown region falls back to US.
  assert.equal(upstreamRequest('https://playpokergym.com/ingest/e/', 'eu').url, 'https://eu.i.posthog.com/e/');
  assert.equal(upstreamRequest('https://playpokergym.com/ingest/static/array.js', 'eu').url, 'https://eu-assets.i.posthog.com/static/array.js');
  assert.equal(upstreamRequest('https://playpokergym.com/ingest/e/', 'xx').url, 'https://us.i.posthog.com/e/');
});

test('ingest rejects write methods outside the SDK contract and oversized bodies', async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response('proxied'); };
  const env = {
    ASSETS: { fetch() { throw new Error('ingest must never touch assets'); } },
  };
  try {
    const put = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'PUT', body: 'x',
    }), env, {});
    assert.equal(put.status, 405);
    const large = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
      body: 'x',
    }), env, {});
    assert.equal(large.status, 413);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('worker proxies /ingest/* without counting or touching assets', async () => {
  const calls = [];
  const served = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method });
    return new Response('proxied', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const env = {
    VISITS: { writeDataPoint() { throw new Error('ingest must never be counted'); } },
    ASSETS: { fetch(req) { served.push(req.url); return new Response('asset'); } },
  };
  const ctx = { waitUntil() { throw new Error('ingest must never schedule work'); } };
  try {
    const res = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"batch":[]}',
    }), env, ctx);
    assert.equal(await res.text(), 'proxied');
    // Proxy responses are not page responses: no CSP is stamped on them.
    assert.equal(res.headers.get('content-security-policy'), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://us.i.posthog.com/e/');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(served, []);

    // The SDK asset endpoint only accepts GET/HEAD.
    const postAsset = await worker.fetch(new Request('https://playpokergym.com/ingest/static/array.js', { method: 'POST', body: 'x' }), env, ctx);
    assert.equal(postAsset.status, 405);
    await worker.fetch(new Request('https://playpokergym.com/ingest/static/array.js', { method: 'GET' }), env, ctx);
    assert.equal(calls[1].url, 'https://us-assets.i.posthog.com/static/array.js');
    assert.equal(calls[1].method, 'GET');

    // An upstream failure is a 502, never a broken page or a counted visit.
    globalThis.fetch = async () => { throw new Error('upstream down'); };
    const fail = await worker.fetch(new Request('https://playpokergym.com/ingest/e/'), env, ctx);
    assert.equal(fail.status, 502);
  } finally {
    globalThis.fetch = original;
  }
});

test('ingest blocks cross-site requests, strips cookies/CORS, rejects HTML, and bounds streamed bodies', async () => {
  const original = globalThis.fetch;
  const env = { ASSETS: { fetch() { throw new Error('ingest must never touch assets'); } } };
  try {
    globalThis.fetch = async () => new Response('ok', {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'set-cookie': 'ph=evil; Path=/',
        'access-control-allow-origin': '*',
      },
    });

    // Cross-site Origin is rejected.
    const cross = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: '{}',
    }), env, {});
    assert.equal(cross.status, 403);

    // Same-origin strips Set-Cookie and CORS, sets nosniff.
    const ok = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      headers: { origin: 'https://playpokergym.com' },
      body: '{}',
    }), env, {});
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('set-cookie'), null);
    assert.equal(ok.headers.get('access-control-allow-origin'), null);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');

    // Upstream HTML response is rejected with 502.
    globalThis.fetch = async () => new Response('<script>alert(1)</script>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const htmlRes = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      body: '{}',
    }), env, {});
    assert.equal(htmlRes.status, 502);

    // Double-slash path normalizes safely instead of throwing.
    assert.equal(upstreamRequest('https://playpokergym.com/ingest//e/').url, 'https://us.i.posthog.com/e/');

    // Streamed body exceeding 2 MiB without Content-Length returns 413.
    const bigStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 10));
        controller.close();
      },
    });
    const bigRes = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      body: bigStream,
      duplex: 'half',
    }), env, {});
    assert.equal(bigRes.status, 413);

    // Active XML/XHTML types and upstream 3xx redirects are rejected with 502; cf-* headers stripped.
    let seenHeaders = null;
    globalThis.fetch = async (_url, init) => {
      seenHeaders = init.headers;
      return new Response('<x/>', { status: 200, headers: { 'content-type': 'application/xhtml+xml' } });
    };
    const xmlRes = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.5', 'content-length': '999', 'content-type': 'application/json' },
      body: '{}',
    }), env, {});
    assert.equal(xmlRes.status, 502);
    assert.equal(seenHeaders.get('cf-connecting-ip'), null);
    assert.equal(seenHeaders.get('content-length'), null);

    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
    const redirRes = await worker.fetch(new Request('https://playpokergym.com/ingest/e/', { method: 'GET' }), env, {});
    assert.equal(redirRes.status, 502);
  } finally {
    globalThis.fetch = original;
  }
});
