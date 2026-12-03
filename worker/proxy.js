// Reverse proxy for PostHog Cloud. The browser talks to /ingest/* on its own
// origin; the worker forwards those requests to PostHog's ingestion host (and
// its assets host for the SDK bundle). Proxying keeps the SDK first-party: the
// content policy stays 'self'-only, and network filters that block
// *.posthog.com cannot silently drop the analytics.
//
// Region is fixed here to match the PostHog project. US -> us.i.posthog.com.
const HOSTS = {
  us: { api: 'us.i.posthog.com', assets: 'us-assets.i.posthog.com' },
  eu: { api: 'eu.i.posthog.com', assets: 'eu-assets.i.posthog.com' },
};
const POSTHOG_REGION = 'us';

export function isIngestPath(pathname) {
  return pathname === '/ingest' || pathname.startsWith('/ingest/');
}

// Map an incoming /ingest/... request onto the PostHog host that serves it.
// The SDK bundle lives under /static/ on the assets host; events, /decide and
// flags go to the ingestion host. Returns an absolute upstream URL.
export function upstreamRequest(requestUrl, region = POSTHOG_REGION) {
  const url = new URL(requestUrl);
  const hosts = HOSTS[region] ?? HOSTS.us;
  // Normalise the path so traversal sequences and leading double slashes
  // cannot escape /ingest, throw on protocol-relative URLs, or bypass the
  // asset check. PostHog only ever sees its own paths.
  const rawRest = '/' + url.pathname.slice('/ingest'.length).replace(/^\/+/, '');
  const rest = new URL(rawRest, 'https://pokergym.invalid').pathname || '/';
  const isAsset = rest === '/static' || rest.startsWith('/static/');
  const host = isAsset ? hosts.assets : hosts.api;
  return { url: `https://${host}${rest}${url.search}`, isAsset };
}

// Forward one request upstream. The Host header is dropped so the edge derives
// it from the target URL; cookies, authorization, and proxy forwarding headers
// are stripped so origin/client state is never leaked. A 10s timeout keeps a
// hung upstream from holding the worker invocation.
const MAX_INGEST_BYTES = 2 * 1024 * 1024;
const INGEST_METHODS = new Set(['GET', 'POST', 'OPTIONS']);
const STRIP_REQUEST_HEADERS = [
  'host', 'cookie', 'authorization', 'proxy-authorization',
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
];
const STRIP_RESPONSE_HEADERS = [
  'set-cookie', 'access-control-allow-origin', 'access-control-allow-credentials',
];

function isCrossSiteProxyRequest(request) {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

async function readBoundedBody(request, limit) {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

export async function proxyPostHog(request, region = POSTHOG_REGION) {
  if (isCrossSiteProxyRequest(request)) {
    return new Response('forbidden', { status: 403, headers: { 'x-content-type-options': 'nosniff' } });
  }
  const { url, isAsset } = upstreamRequest(request.url, region);
  if (!isAsset && !INGEST_METHODS.has(request.method)) {
    return new Response('method not allowed', { status: 405, headers: { 'x-content-type-options': 'nosniff' } });
  }
  let body;
  if (!isAsset) {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_INGEST_BYTES) {
      return new Response('payload too large', { status: 413, headers: { 'x-content-type-options': 'nosniff' } });
    }
    if (request.method === 'POST' && request.body) {
      body = await readBoundedBody(request, MAX_INGEST_BYTES);
      if (body === null) {
        return new Response('payload too large', { status: 413, headers: { 'x-content-type-options': 'nosniff' } });
      }
    }
  }
  const headers = new Headers(request.headers);
  for (const name of STRIP_REQUEST_HEADERS) headers.delete(name);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const init = isAsset
      ? { method: 'GET', headers, redirect: 'manual', signal: controller.signal }
      : { method: request.method, headers, body, redirect: 'manual', signal: controller.signal };
    const upstream = await fetch(url, init);
    const ct = (upstream.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('image/svg+xml')) {
      await upstream.body?.cancel().catch(() => {});
      return new Response('bad gateway', { status: 502, headers: { 'x-content-type-options': 'nosniff' } });
    }
    const respHeaders = new Headers(upstream.headers);
    for (const name of STRIP_RESPONSE_HEADERS) respHeaders.delete(name);
    respHeaders.set('x-content-type-options', 'nosniff');
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  } finally {
    clearTimeout(timer);
  }
}
