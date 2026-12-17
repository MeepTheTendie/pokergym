// Web Push from the edge: VAPID signing plus RFC 8291 payload encryption.
// No dependencies — Workers and Node both expose the same WebCrypto calls, so
// the sender can be unit-tested outside the Worker.
//
// The private key never leaves the Worker secret. The client only ever sees
// the public key, and the push service only ever sees a signed JWT and an
// encrypted body.

import { b64urlEncode, b64urlDecode } from './http.js';

export { b64urlEncode, b64urlDecode };

const MAX_RECORD_PAYLOAD_BYTES = 4079; // 4096 - 1 byte delimiter - 16 byte GCM tag

const encoder = new TextEncoder();

function concat(...parts) {
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

// Browser push services are a small, well-known set. Storing an arbitrary
// HTTPS endpoint would turn the daily cron into an SSRF probe and let anyone
// fill KV with arbitrary URLs, so only these hosts (and their service
// subdomains) are accepted.
const PUSH_ENDPOINT_HOSTS = [
  'fcm.googleapis.com',                 // Chrome, Chromium, Edge, Brave, Samsung
  'updates.push.services.mozilla.com',  // Firefox
  'push.services.mozilla.com',          // older Firefox
  'notify.windows.com',                 // Edge / Windows Notification Service
  'web.push.apple.com',                 // Safari
];

function allowedPushHost(host) {
  const name = String(host).toLowerCase();
  return PUSH_ENDPOINT_HOSTS.some((allowed) => name === allowed || name.endsWith(`.${allowed}`));
}

/**
 * A push endpoint must be a plain https URL on a known push service. Shared by
 * subscribe and unsubscribe so both paths enforce the same allowlist: an
 * unsubscribe that accepted arbitrary strings could be pointed at any stored
 * key, and it costs nothing to keep the two checks identical.
 */
export function isPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  let url;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  if (!allowedPushHost(url.hostname)) return false;
  return true;
}

/** A stored subscription must be a real https endpoint with both keys. */
export function validSubscription(value) {
  if (!value || typeof value !== 'object') return false;
  if (!isPushEndpoint(value.endpoint)) return false;
  const keys = value.keys;
  if (!keys || typeof keys !== 'object') return false;
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return false;
  try {
    const p256dh = b64urlDecode(keys.p256dh);
    if (p256dh.length !== 65 || p256dh[0] !== 0x04) return false;
    const auth = b64urlDecode(keys.auth).length;
    if (auth < 16 || auth > 32) return false;
  } catch { return false; }
  return true;
}

/**
 * Full async validation: checks validSubscription() AND verifies that p256dh
 * is a real point on the P-256 curve so bogus keys cannot fill KV and fail
 * permanently during the daily cron.
 */
export async function validateSubscriptionKey(value) {
  if (!validSubscription(value)) return false;
  try {
    const uaPublic = b64urlDecode(value.keys.p256dh);
    await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch {
    return false;
  }
}

/** Stable, short KV key: the hash keeps endpoint URLs out of key listings. */
export async function subscriptionId(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(endpoint));
  return b64urlEncode(digest).slice(0, 24);
}

async function hkdf(ikm, salt, info, bits) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bits));
}

/**
 * RFC 8291 single-record body for an aes128gcm push.
 * Returns the full body the push service expects, header block included.
 */
export async function encryptPayload(subscription, payload) {
  const uaPublic = b64urlDecode(subscription.keys.p256dh);
  const authSecret = b64urlDecode(subscription.keys.auth);
  let uaKey;
  try {
    uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch (err) {
    // Tag corrupt subscriber keys separately from server VAPID DataErrors so
    // the cron never deletes valid subscriptions on a server secret typo.
    if (err && typeof err === 'object') err.subscriberKeyInvalid = true;
    throw err;
  }
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, ephemeral.privateKey, 256));

  // RFC 8291 key derivation, then RFC 8188 content encoding.
  const prk = await hkdf(shared, authSecret, concat(encoder.encode('WebPush: info\0'), uaPublic, asPublic), 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(prk, salt, encoder.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hkdf(prk, salt, encoder.encode('Content-Encoding: nonce\0'), 96);

  const body = typeof payload === 'string' ? encoder.encode(payload) : new Uint8Array(payload);
  if (body.byteLength > MAX_RECORD_PAYLOAD_BYTES) {
    throw new RangeError(`push payload exceeds ${MAX_RECORD_PAYLOAD_BYTES} bytes`);
  }
  const record = concat(body, new Uint8Array([2]));  // 0x02 = last record, no padding
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, record));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);  // record size
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

/** Import the VAPID P-256 signing key once per batch or request. */
export async function importVapidKey(publicKey, privateKey) {
  if (!publicKey || !privateKey) throw new Error('VAPID keys are required');
  // WebCrypto will not import an EC private JWK without x and y, so they are
  // read back from the public key instead of being stored a second time.
  const pub = await crypto.subtle.importKey('raw', b64urlDecode(publicKey), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  const exported = await crypto.subtle.exportKey('jwk', pub);
  const jwk = { kty: 'EC', crv: 'P-256', d: privateKey, x: exported.x, y: exported.y };
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

/** VAPID JWT (ES256) for one push-service origin. */
export async function vapidToken(endpoint, privateKey, subject, now = Math.floor(Date.now() / 1000), publicKey = '', signingKey = null) {
  if (!publicKey) throw new Error('VAPID publicKey is required');
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(encoder.encode(JSON.stringify({ aud, exp: now + 12 * 60 * 60, sub: subject })));
  const signingInput = encoder.encode(`${header}.${claims}`);
  const key = signingKey ?? await importVapidKey(publicKey, privateKey);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, signingInput));
  return `${header}.${claims}.${b64urlEncode(signature)}`;
}

/**
 * Send one notification. Returns the push service status: 201/202 is a
 * delivery, 404/410 means the subscription is dead and should be deleted.
 */
export async function sendPush(subscription, payload, { publicKey, privateKey, subject, signingKey = null, tokenCache = null }, fetchImpl = fetch) {
  if (!isPushEndpoint(subscription?.endpoint)) throw new Error('invalid push endpoint');
  const body = await encryptPayload(subscription, payload);
  const aud = new URL(subscription.endpoint).origin;
  let token = tokenCache?.get(aud);
  if (!token) {
    token = await vapidToken(subscription.endpoint, privateKey, subject, undefined, publicKey, signingKey);
    tokenCache?.set(aud, token);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${token}, k=${publicKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'normal',
      },
      body,
      // Push services answer directly. Refuse redirects so a compromised or
      // misconfigured endpoint cannot bounce the signed request elsewhere.
      redirect: 'error',
      signal: controller.signal,
    });
    await response.body?.cancel().catch(() => {});
    return response.status;
  } finally {
    clearTimeout(timer);
  }
}
