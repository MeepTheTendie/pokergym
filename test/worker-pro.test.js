import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleProApi, handleKofiWebhook, handleProRestore, isProApiPath } from '../worker/pro.js';
import { verifyProCode } from '../src/rpg/pro.js';
import worker from '../worker/index.js';

const TEST_FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/pro-test-keys.json', import.meta.url), 'utf8'),
);

function envWith(overrides = {}) {
  return { ...overrides };
}

test('pro API paths are recognised', () => {
  assert.equal(isProApiPath('/api/kofi'), true);
  assert.equal(isProApiPath('/api/pro/restore'), true);
  assert.equal(isProApiPath('/api/pro/status'), false);
  assert.equal(isProApiPath('/push/subscribe'), false);
});

test('missing Pro configuration returns 503 cleanly for Ko-fi webhook', async () => {
  const req = new Request('https://playpokergym.com/api/kofi', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'data=%7B%7D',
  });
  for (const env of [
    {},
    { KOFI_TOKEN: 'tok' },
    { PRO_SIGNING_KEY: '{"kty":"OKP"}' },
    { PRO_ENTITLEMENTS: { get: async () => null, put: async () => {} } },
    { KOFI_TOKEN: 'tok', PRO_SIGNING_KEY: '{"kty":"OKP"}' },
    { KOFI_TOKEN: 'tok', PRO_ENTITLEMENTS: { get: async () => null, put: async () => {} } },
    { PRO_SIGNING_KEY: '{"kty":"OKP"}', PRO_ENTITLEMENTS: { get: async () => null, put: async () => {} } },
  ]) {
    const res = await handleKofiWebhook(req.clone(), envWith(env));
    assert.equal(res.status, 503, JSON.stringify(Object.keys(env)));
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    const body = await res.json();
    assert.deepEqual(body, { ok: false, error: 'unavailable' });
  }
});

test('missing Pro configuration returns 503 cleanly for restore endpoint', async () => {
  const req = new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'buyer@example.com' }),
  });
  for (const env of [
    {},
    { KOFI_TOKEN: 'tok' },
    { PRO_SIGNING_KEY: '{"kty":"OKP"}' },
    { PRO_ENTITLEMENTS: { get: async () => null, put: async () => {} } },
    { KOFI_TOKEN: 'tok', PRO_SIGNING_KEY: '{"kty":"OKP"}' },
  ]) {
    const res = await handleProRestore(req.clone(), envWith(env));
    assert.equal(res.status, 503, JSON.stringify(Object.keys(env)));
    const body = await res.json();
    assert.deepEqual(body, { ok: false, error: 'unavailable' });
  }
});

test('worker routes Pro API requests to 503 when unconfigured', async () => {
  const calls = [];
  const env = {
    ASSETS: { fetch(req) { calls.push(new URL(req.url).pathname); return new Response('asset', { status: 200 }); } },
  };
  const ctx = { waitUntil() {} };
  const kofi = await worker.fetch(new Request('https://playpokergym.com/api/kofi', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }), env, ctx);
  assert.equal(kofi.status, 503);
  assert.deepEqual(await kofi.json(), { ok: false, error: 'unavailable' });

  const restore = await worker.fetch(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"email":"a@b.test"}',
  }), env, ctx);
  assert.equal(restore.status, 503);
  assert.deepEqual(await restore.json(), { ok: false, error: 'unavailable' });
  assert.deepEqual(calls, [], 'Pro API requests must not be served as static assets');
});

test('handleProApi dispatches by path', async () => {
  const env = {};
  const res = await handleProApi(new Request('https://playpokergym.com/api/pro/restore', { method: 'POST', body: '{}' }), env);
  assert.equal(res.status, 503);
});

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

const PRIVATE_KEY_JWK = TEST_FIXTURE.privateKeyJwk;

function configuredEnv(overrides = {}) {
  return {
    KOFI_TOKEN: 'tok',
    PRO_SIGNING_KEY: JSON.stringify(PRIVATE_KEY_JWK),
    PRO_ENTITLEMENTS: makeKv(),
    ...overrides,
  };
}

function kofiRequest(data) {
  return new Request('https://playpokergym.com/api/kofi', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
}

test('Ko-fi donation is ignored and does not grant Pro', async () => {
  const env = configuredEnv({ PRO_LIFETIME_ITEM: 'LIFETIME29' });
  const res = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok',
    type: 'Donation',
    email: 'tipper@example.com',
    message_id: 'msg-donation-1',
  }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, ignored: true });
  assert.equal(env.PRO_ENTITLEMENTS.store.size, 0);
});

test('Ko-fi shop order without configured lifetime item is ignored', async () => {
  const env = configuredEnv();
  const res = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok',
    type: 'Shop Order',
    email: 'buyer@example.com',
    message_id: 'msg-shop-unset-1',
    shop_items: [{ direct_link_code: 'LIFETIME29' }],
  }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, ignored: true });
  assert.equal(env.PRO_ENTITLEMENTS.store.size, 0);
});

test('Ko-fi shop order for other items is ignored', async () => {
  const env = configuredEnv({ PRO_LIFETIME_ITEM: 'LIFETIME29' });
  const res = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok',
    type: 'Shop Order',
    email: 'buyer@example.com',
    message_id: 'msg-shop-other-1',
    shop_items: [{ direct_link_code: 'SOMETHING_ELSE' }, { direct_link_code: 'STICKER' }],
  }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, ignored: true });
  assert.equal(env.PRO_ENTITLEMENTS.store.size, 0);
});

test('Ko-fi shop order containing lifetime item grants lifetime Pro', async () => {
  const env = configuredEnv({ PRO_LIFETIME_ITEM: 'LIFETIME29' });
  const res = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok',
    type: 'Shop Order',
    email: 'buyer@example.com',
    message_id: 'msg-shop-life-1',
    shop_items: [{ direct_link_code: 'SOMETHING_ELSE' }, { direct_link_code: 'LIFETIME29' }],
  }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, tier: 'lifetime' });
  const keys = [...env.PRO_ENTITLEMENTS.store.keys()];
  assert.ok(keys.some(k => k.startsWith('email:')), 'stores entitlement by email hash');
  assert.equal(env.PRO_ENTITLEMENTS.store.get('msg:msg-shop-life-1'), '1', 'dedupes by message id');
});

test('end-to-end: Worker-minted Ko-fi codes restore and pass client verifyProCode', async () => {
  const env = configuredEnv({ PRO_LIFETIME_ITEM: 'LIFETIME29' });
  // Lifetime via Ko-fi form-urlencoded payload with UUID message_id.
  const kofiPayload = {
    verification_token: 'tok',
    type: 'Shop Order',
    email: 'Buyer@Example.com',
    amount: '29.00',
    message_id: '550e8400-e29b-41d4-a716-446655440000',
    shop_items: [{ direct_link_code: 'LIFETIME29' }],
  };
  const hookRes = await handleKofiWebhook(new Request('https://playpokergym.com/api/kofi', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ data: JSON.stringify(kofiPayload) }).toString(),
  }), env);
  assert.equal(hookRes.status, 200);
  assert.equal(hookRes.headers.get('x-content-type-options'), 'nosniff');

  const restoreRes = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://playpokergym.com' },
    body: JSON.stringify({ email: 'buyer@example.com' }),
  }), env);
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.ok, true);
  assert.equal(restored.tier, 'lifetime');

  const verified = await verifyProCode(restored.code, Math.floor(Date.now() / 1000), {
    publicKeyJwk: TEST_FIXTURE.publicKeyJwk,
  });
  assert.ok(verified, 'Worker-minted code must verify on the client');
  assert.equal(verified.tier, 'lifetime');
  assert.match(verified.id, /^[A-Za-z0-9]{8}$/);

  // Delayed monthly Subscription webhook must NOT downgrade existing lifetime entitlement.
  const subRes = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok',
    type: 'Subscription',
    email: 'buyer@example.com',
    amount: '6.00',
    message_id: 'sub-after-lifetime-1',
  }), env);
  assert.equal(subRes.status, 200);
  assert.deepEqual(await subRes.json(), { ok: true, tier: 'lifetime', preserved: true });

  const restoreAfter = await (await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'buyer@example.com' }),
  }), env)).json();
  assert.equal(restoreAfter.tier, 'lifetime');
});

test('Pro endpoints enforce auth, method, cross-site origin, amount, and expiry checks', async () => {
  const env = configuredEnv({ PRO_LIFETIME_ITEM: 'LIFETIME29' });
  assert.equal((await handleKofiWebhook(new Request('https://playpokergym.com/api/kofi', { method: 'GET' }), env)).status, 405);
  assert.equal((await handleKofiWebhook(kofiRequest({ verification_token: 'wrong', type: 'Subscription', email: 'a@b.com' }), env)).status, 401);
  assert.equal((await handleKofiWebhook(kofiRequest({ verification_token: 'tok', type: 'Subscription', amount: '0', email: 'a@b.com' }), env)).status, 200);
  assert.equal(env.PRO_ENTITLEMENTS.store.size, 0, 'zero-amount subscription is ignored');

  // Cross-site restore request is blocked.
  const cross = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ email: 'a@b.com' }),
  }), env);
  assert.equal(cross.status, 403);

  // Unknown email returns 404.
  const missing = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nobody@example.com' }),
  }), env);
  assert.equal(missing.status, 404);

  // Missing Content-Type on restore returns 400.
  const noCt = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    body: JSON.stringify({ email: 'nobody@example.com' }),
  }), env);
  assert.equal(noCt.status, 400);
});

test('Pro webhook enforces currency, fail-closed min amount, monthly round-trip, message dedupe, and expiry 410', async () => {
  const env = configuredEnv({
    PRO_LIFETIME_ITEM: 'LIFETIME29',
    PRO_MONTHLY_MIN_AMOUNT: '5',
    PRO_LIFETIME_MIN_AMOUNT: '25',
  });

  // Non-USD currency rejected.
  const jpy = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok', type: 'Subscription', email: 'jpy@example.com',
    amount: '500', currency: 'JPY', message_id: 'm-jpy',
  }), env);
  assert.deepEqual(await jpy.json(), { ok: true, ignored: true });

  // Boolean amount rejected.
  const boolAmt = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok', type: 'Subscription', email: 'bool@example.com',
    amount: true, currency: 'USD', message_id: 'm-bool',
  }), env);
  assert.deepEqual(await boolAmt.json(), { ok: true, ignored: true });

  // Malformed min-amount env fails closed instead of open.
  const badMinEnv = configuredEnv({ PRO_MONTHLY_MIN_AMOUNT: '$5' });
  const badMin = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok', type: 'Subscription', email: 'bad@example.com',
    amount: '0.01', currency: 'USD', message_id: 'm-badmin',
  }), badMinEnv);
  assert.deepEqual(await badMin.json(), { ok: true, ignored: true });

  // Monthly Subscription happy path + message_id dedupe + restore + verifyProCode.
  const sub = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok', type: 'Subscription', email: 'sub@example.com',
    amount: '6.00', currency: 'USD', message_id: 'm-sub-1',
  }), env);
  assert.deepEqual(await sub.json(), { ok: true, tier: 'monthly' });

  const dup = await handleKofiWebhook(kofiRequest({
    verification_token: 'tok', type: 'Subscription', email: 'sub@example.com',
    amount: '6.00', currency: 'USD', message_id: 'm-sub-1',
  }), env);
  assert.deepEqual(await dup.json(), { ok: true, duplicate: true });

  const restoreRes = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'sub@example.com' }),
  }), env);
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.tier, 'monthly');
  const verified = await verifyProCode(restored.code, Math.floor(Date.now() / 1000), {
    publicKeyJwk: TEST_FIXTURE.publicKeyJwk,
  });
  assert.equal(verified?.tier, 'monthly');

  // Expired stored record returns 410.
  const emailKey = [...env.PRO_ENTITLEMENTS.store.keys()].find(k => k.startsWith('email:'));
  const stored = JSON.parse(env.PRO_ENTITLEMENTS.store.get(emailKey));
  stored.exp = 1000;
  await env.PRO_ENTITLEMENTS.put(emailKey, JSON.stringify(stored));
  const expiredRes = await handleProRestore(new Request('https://playpokergym.com/api/pro/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'sub@example.com' }),
  }), env);
  assert.equal(expiredRes.status, 410);
});
