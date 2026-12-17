// Gym Pro payments and unlocks (Ko-fi webhook + restore). Code only: returns 503
// cleanly when required configuration is absent. No secrets or bindings are
// added here; the owner must provide them.
import { b64urlEncode, isCrossSite, jsonResponse, readBoundedText } from './http.js';

function getKv(env) {
  return env.PRO_ENTITLEMENTS || env.PRO_KV || null;
}

function proConfigured(env) {
  return Boolean(env && env.KOFI_TOKEN && env.PRO_SIGNING_KEY && getKv(env));
}

async function sha256Bytes(textValue) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(textValue)));
}

async function sha256Hex(textValue) {
  const digest = await sha256Bytes(textValue);
  return Array.from(digest).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time string comparison via SHA-256 digest XOR so verification tokens
// of differing lengths never leak timing information.
async function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const [da, db] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

let cachedSigningRaw = null;
let cachedSigningKey = null;

async function importPrivateKey(jwkOrString) {
  const cacheKey = typeof jwkOrString === 'string' ? jwkOrString : JSON.stringify(jwkOrString);
  if (cachedSigningKey && cachedSigningRaw === cacheKey) return cachedSigningKey;
  let jwk = jwkOrString;
  if (typeof jwk === 'string') {
    try { jwk = JSON.parse(jwk); } catch { return null; }
  }
  if (!jwk || typeof jwk !== 'object') return null;
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);
    cachedSigningRaw = cacheKey;
    cachedSigningKey = key;
    return key;
  } catch {
    return null;
  }
}

async function signEntitlement(env, payload) {
  const key = await importPrivateKey(env.PRO_SIGNING_KEY);
  if (!key) throw new Error('invalid signing key');
  const payloadJson = JSON.stringify(payload);
  const payloadB64 = b64urlEncode(new TextEncoder().encode(payloadJson));
  const sig = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${b64urlEncode(sig)}`;
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function parseKofiBody(raw, contentType = '') {
  if (!raw) return null;
  const ct = String(contentType || '').toLowerCase();
  try {
    if (ct.includes('application/json')) return JSON.parse(raw);
  } catch {}
  try {
    const params = new URLSearchParams(raw);
    const data = params.get('data');
    if (data) return JSON.parse(data);
  } catch {}
  try { return JSON.parse(raw); } catch {}
  return null;
}

function shopItemMatchesLifetime(data, env) {
  const configured = typeof env?.PRO_LIFETIME_ITEM === 'string' ? env.PRO_LIFETIME_ITEM.trim() : '';
  if (!configured) return false;
  const want = configured.toLowerCase();
  const items = Array.isArray(data?.shop_items) ? data.shop_items : [];
  return items.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const codes = [item.direct_link_code, item.code, item.variant_code, item.item_code, item.product_code];
    return codes.some((code) => typeof code === 'string' && code.trim().toLowerCase() === want);
  });
}

function amountMeetsMinimum(data, minEnvValue, expectedCurrency = 'USD') {
  if (data?.currency !== undefined && data.currency !== null && String(data.currency).trim() !== '') {
    if (String(data.currency).trim().toUpperCase() !== expectedCurrency) return false;
  }
  const hasMin = minEnvValue !== undefined && minEnvValue !== null && String(minEnvValue).trim() !== '';
  const min = hasMin ? Number(minEnvValue) : null;
  if (hasMin && (!Number.isFinite(min) || min <= 0)) return false;

  if (data?.amount === undefined || data?.amount === null || data?.amount === '') {
    return !hasMin;
  }
  if (typeof data.amount === 'boolean') return false;
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) return false;
  if (hasMin && amount < min) return false;
  return true;
}

export function tierForKofi(data, env) {
  const type = String(data?.type || '').toLowerCase();
  const currency = typeof env?.PRO_CURRENCY === 'string' && env.PRO_CURRENCY.trim()
    ? env.PRO_CURRENCY.trim().toUpperCase() : 'USD';
  if (type === 'subscription') {
    if (!amountMeetsMinimum(data, env?.PRO_MONTHLY_MIN_AMOUNT, currency)) return null;
    return { tier: 'monthly', expDays: 35 };
  }
  if (type === 'donation') return null;
  if (type === 'shop order') {
    if (!shopItemMatchesLifetime(data, env)) return null;
    if (!amountMeetsMinimum(data, env?.PRO_LIFETIME_MIN_AMOUNT, currency)) return null;
    return { tier: 'lifetime', expDays: 0 };
  }
  return null;
}

async function msgDedupeKey(messageId) {
  if (messageId.length <= 200) return `msg:${messageId}`;
  return `msg:sha256:${await sha256Hex(messageId)}`;
}

export async function handleKofiWebhook(request, env) {
  if (!proConfigured(env)) return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const raw = await readBoundedText(request, 65536);
  if (raw == null) return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  const data = parseKofiBody(raw, request.headers.get('content-type'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  }
  if (typeof data.verification_token !== 'string' || !(await constantTimeEqual(data.verification_token, String(env.KOFI_TOKEN)))) {
    return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
  }
  const tierInfo = tierForKofi(data, env);
  if (!tierInfo) return jsonResponse({ ok: true, ignored: true });
  const email = normalizeEmail(data.email || data.from_email);
  if (!email) return jsonResponse({ ok: false, error: 'missing_email' }, 400);
  const kv = getKv(env);
  const messageId = String(data.message_id || data.kofi_transaction_id || '').trim();
  const dedupeKey = messageId ? await msgDedupeKey(messageId) : null;
  try {
    if (dedupeKey) {
      const seen = await kv.get(dedupeKey);
      if (seen) return jsonResponse({ ok: true, duplicate: true });
    }
    const emailHash = await sha256Hex(email);
    const now = Math.floor(Date.now() / 1000);
    const exp = tierInfo.expDays ? now + tierInfo.expDays * 86400 : 0;

    // Preserve an existing lifetime entitlement or longer monthly expiry
    // against out-of-order/delayed subscription renewal webhooks.
    const existingRaw = await kv.get(`email:${emailHash}`);
    let existing = null;
    if (existingRaw) {
      try { existing = JSON.parse(existingRaw); } catch { existing = null; }
    }
    if (existing && existing.tier === 'lifetime' && tierInfo.tier !== 'lifetime') {
      if (dedupeKey) await kv.put(dedupeKey, '1', { expirationTtl: 60 * 86400 });
      return jsonResponse({ ok: true, tier: 'lifetime', preserved: true });
    }
    if (existing && existing.tier === 'monthly' && tierInfo.tier === 'monthly' && Number(existing.exp) >= exp) {
      if (dedupeKey) await kv.put(dedupeKey, '1', { expirationTtl: 60 * 86400 });
      return jsonResponse({ ok: true, tier: 'monthly', preserved: true });
    }

    // Derive a deterministic 8-char alphanumeric reference id matching the
    // client verifier contract in src/rpg/pro.js (/^[A-Za-z0-9]{8}$/).
    const codeId = (await sha256Hex(messageId || `kofi:${now}:${emailHash}`)).slice(0, 8);
    const payload = { t: tierInfo.tier, exp, id: codeId };
    let code;
    try {
      code = await signEntitlement(env, payload);
    } catch {
      return jsonResponse({ ok: false, error: 'unavailable' }, 503);
    }
    const record = { code, exp, tier: tierInfo.tier, emailHash, updated: now };
    await kv.put(`email:${emailHash}`, JSON.stringify(record), exp ? { expirationTtl: tierInfo.expDays * 86400 + 86400 } : undefined);
    if (dedupeKey) await kv.put(dedupeKey, '1', { expirationTtl: 60 * 86400 });
    return jsonResponse({ ok: true, tier: tierInfo.tier });
  } catch {
    return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  }
}

export async function handleProRestore(request, env) {
  if (!proConfigured(env)) return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  if (isCrossSite(request)) return jsonResponse({ ok: false, error: 'forbidden' }, 403);
  const ct = request.headers.get('content-type');
  if (!ct || !ct.toLowerCase().includes('application/json')) {
    return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  }
  const raw = await readBoundedText(request, 4096);
  if (raw == null) return jsonResponse({ ok: false, error: 'invalid_body' }, 400);
  let body;
  try { body = JSON.parse(raw); } catch { return jsonResponse({ ok: false, error: 'invalid_body' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.email !== 'string') {
    return jsonResponse({ ok: false, error: 'invalid_email' }, 400);
  }
  const email = normalizeEmail(body.email);
  if (!email || !email.includes('@')) return jsonResponse({ ok: false, error: 'invalid_email' }, 400);
  const kv = getKv(env);
  try {
    const emailHash = await sha256Hex(email);
    const rawRecord = await kv.get(`email:${emailHash}`);
    if (!rawRecord) return jsonResponse({ ok: false, error: 'not_found' }, 404);
    let record;
    try { record = JSON.parse(rawRecord); } catch { return jsonResponse({ ok: false, error: 'not_found' }, 404); }
    if (!record || typeof record.code !== 'string') return jsonResponse({ ok: false, error: 'not_found' }, 404);
    const now = Math.floor(Date.now() / 1000);
    if (record.exp && Number(record.exp) > 0 && now > Number(record.exp)) {
      return jsonResponse({ ok: false, error: 'expired' }, 410);
    }
    return jsonResponse({ ok: true, code: record.code, tier: record.tier, exp: record.exp || 0 });
  } catch {
    return jsonResponse({ ok: false, error: 'unavailable' }, 503);
  }
}

export function isProApiPath(pathname) {
  return pathname === '/api/kofi' || pathname === '/api/pro/restore';
}

export async function handleProApi(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/kofi') return handleKofiWebhook(request, env);
  if (url.pathname === '/api/pro/restore') return handleProRestore(request, env);
  return jsonResponse({ ok: false, error: 'not_found' }, 404);
}
