// Aljoudy order notifications — Cloudflare Worker (free tier, no Blaze).
//
// Security model
// --------------
// * The storefront sends ONLY an order ID:  POST /notify  {"orderId":"..."}
// * This Worker verifies the order really exists in Firestore before it
//   sends anything, using a READ-ONLY service account whose JSON key lives
//   only in a Worker secret (FIREBASE_SERVICE_ACCOUNT). Orders are not
//   anonymous-readable in Firestore rules, so unauthenticated verification
//   is impossible by design — that is why the service account is needed.
// * The Telegram bot token and chat ID live only in Worker secrets
//   (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). Nothing secret is ever in the
//   storefront, the repo, catalog-meta.json, or Firestore settings.
// * There is deliberately NO shared secret / HMAC with the browser: any
//   secret shipped in client JavaScript is public, so it would prove
//   nothing. Abuse is bounded instead by: unguessable Firestore order IDs,
//   order must exist, order must be fresh (created < 30 min ago), one
//   notification per order ever (KV dedupe), per-IP + global rate limits,
//   and an Origin allowlist (browsers only; spoofable by non-browsers, so
//   it is a filter, not authentication). The worst a caller who somehow
//   learns a fresh order ID can do is trigger that order's own notification
//   once — the same message the store would send anyway.
// * The message is built from the Firestore document, never from request
//   data, so callers cannot inject fake order contents.
//
// Required bindings/secrets (see README.md):
//   secret  TELEGRAM_BOT_TOKEN        new bot token from BotFather
//   secret  TELEGRAM_CHAT_ID          chat/group id that receives orders
//   secret  FIREBASE_SERVICE_ACCOUNT  full JSON key of a read-only SA
//   kv      NOTIFY_KV                 dedupe store (free tier is enough)
// Optional vars:
//   var     ALLOWED_ORIGINS           comma list, default storefront origin
//   var     FIREBASE_PROJECT_ID       default aljoudy-58c8d

const DEFAULT_PROJECT_ID = 'aljoudy-58c8d';
const DEFAULT_ORIGINS = 'https://aljoudy2026.web.app';
const MAX_ORDER_AGE_MS = 30 * 60 * 1000; // notify only fresh orders
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const DEDUPE_TTL_SECONDS = 7 * 24 * 60 * 60;
const PENDING_TTL_SECONDS = 120;
const IP_LIMIT_PER_HOUR = 20;
const GLOBAL_LIMIT_PER_HOUR = 120;
const ORDER_ID_RE = /^[A-Za-z0-9_-]{10,64}$/;

// Module-level cache for the Google OAuth access token (per isolate).
let cachedToken = null; // { value, expiresAt }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/') {
      return json({ ok: true, service: 'aljoudy-order-notify' });
    }
    if (url.pathname !== '/notify') return json({ ok: false, error: 'not_found' }, 404);

    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, cors);
    if (!cors) return json({ ok: false, error: 'origin' }, 403);

    let body;
    try {
      const text = await request.text();
      if (text.length > 512) throw new Error('too_large');
      body = JSON.parse(text);
    } catch {
      return json({ ok: false, error: 'bad_json' }, 400, cors);
    }
    const orderId = typeof body?.orderId === 'string' ? body.orderId.trim() : '';
    if (!ORDER_ID_RE.test(orderId)) return json({ ok: false, error: 'bad_order_id' }, 400, cors);

    // Rate limits (best-effort, Cache API; per Cloudflare colo).
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (!(await rateLimit(`ip:${ip}`, IP_LIMIT_PER_HOUR)) ||
        !(await rateLimit('global', GLOBAL_LIMIT_PER_HOUR))) {
      return json({ ok: false, error: 'rate_limited' }, 429, cors);
    }

    // Dedupe: one notification per order, ever.
    const dedupeKey = `notified:${orderId}`;
    if (env.NOTIFY_KV) {
      const seen = await env.NOTIFY_KV.get(dedupeKey);
      if (seen) return json({ ok: true, duplicate: true }, 200, cors);
    }

    // Verify the order exists in Firestore (read-only service account).
    let order;
    try {
      order = await fetchOrder(env, orderId);
    } catch (err) {
      console.error('firestore verify failed', err?.message || err);
      return json({ ok: false, error: 'verify_failed' }, 502, cors);
    }
    if (!order) return json({ ok: false, error: 'order_not_found' }, 404, cors);

    // Freshness: refuse to (re)notify old orders.
    const createdMs = Date.parse(order.createdAt || '');
    const now = Date.now();
    if (!Number.isFinite(createdMs) || createdMs < now - MAX_ORDER_AGE_MS || createdMs > now + CLOCK_SKEW_MS) {
      return json({ ok: false, error: 'order_not_fresh' }, 422, cors);
    }

    // Claim the dedupe slot before sending to shrink the double-send race.
    if (env.NOTIFY_KV) {
      await env.NOTIFY_KV.put(dedupeKey, 'pending', { expirationTtl: PENDING_TTL_SECONDS });
    }

    try {
      await sendTelegram(env, buildMessage(orderId, order));
    } catch (err) {
      console.error('telegram send failed', err?.message || err);
      if (env.NOTIFY_KV) await env.NOTIFY_KV.delete(dedupeKey).catch(() => {});
      return json({ ok: false, error: 'telegram_failed' }, 502, cors);
    }

    if (env.NOTIFY_KV) {
      await env.NOTIFY_KV.put(dedupeKey, new Date().toISOString(), { expirationTtl: DEDUPE_TTL_SECONDS });
    }
    return json({ ok: true }, 200, cors);
  },
};

function json(obj, status = 200, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', ...(cors || {}) },
  });
}

// Returns CORS headers if Origin is allowed, null if a present Origin is
// not allowed. Requests with no Origin (curl etc.) pass the CORS check but
// still face rate limits + existence/freshness/dedupe verification.
function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS)
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

// Fixed-window counter in the Cache API. Best-effort only: caches are
// per-colo and entries can be evicted, so this blunts floods rather than
// guaranteeing an exact cap. Fails open if Cache API is unavailable.
async function rateLimit(key, limitPerHour) {
  try {
    if (typeof caches === 'undefined' || !caches.default) return true;
    const bucket = Math.floor(Date.now() / 3600000);
    const cacheKey = new Request(`https://ratelimit.invalid/${encodeURIComponent(key)}/${bucket}`);
    const hit = await caches.default.match(cacheKey);
    const count = hit ? Number(await hit.text()) || 0 : 0;
    if (count >= limitPerHour) return false;
    await caches.default.put(
      cacheKey,
      new Response(String(count + 1), { headers: { 'cache-control': 'max-age=3600' } }),
    );
    return true;
  } catch {
    return true;
  }
}

// --- Firestore verification via service-account OAuth (read-only) ---

async function fetchOrder(env, orderId) {
  const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID;
  const token = await googleAccessToken(env);
  const url =
    `https://firestore.googleapis.com/v1/projects/${projectId}` +
    `/databases/(default)/documents/orders/${encodeURIComponent(orderId)}`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`firestore ${res.status}`);
  const doc = await res.json();
  return firestoreFieldsToObject(doc.fields || {});
}

function firestoreFieldsToObject(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) out[k] = firestoreValue(v);
  return out;
}

function firestoreValue(v) {
  if (v == null || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(firestoreValue);
  if ('mapValue' in v) return firestoreFieldsToObject(v.mapValue.fields || {});
  return null;
}

async function googleAccessToken(env) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error('missing FIREBASE_SERVICE_ACCOUNT secret');
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore.readonly',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${b64urlBytes(new Uint8Array(sig))}`;

  const res = await fetch(claims.aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!res.ok) throw new Error(`google token ${res.status}`);
  const data = await res.json();
  cachedToken = {
    value: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return cachedToken.value;
}

function pemToArrayBuffer(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function b64url(str) {
  return b64urlBytes(new TextEncoder().encode(str));
}

function b64urlBytes(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// --- Telegram ---

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildMessage(orderId, o) {
  const shortId = orderId.slice(-6).toUpperCase();
  const items = Array.isArray(o.items) ? o.items : [];
  const itemLines = items.slice(0, 30).map((it) => {
    const variant = [it.color, it.size].filter(Boolean).join(' / ');
    return `• ${esc(it.name)}${variant ? ` (${esc(variant)})` : ''} × ${esc(it.qty)} = ${esc(it.lineTotal)} ج.م`;
  });
  const lines = [
    `🛒 <b>طلب جديد #${esc(shortId)}</b>`,
    `👤 ${esc(o.customerName)}`,
    `📞 ${esc(o.customerPhone)}`,
    o.governorateLabel ? `📍 ${esc(o.governorateLabel)}${o.address ? ' — ' + esc(o.address) : ''}` : '',
    ...itemLines,
    o.shipping != null ? `🚚 الشحن: ${esc(o.shipping)} ج.م` : '',
    `💰 <b>الإجمالي: ${esc(o.total)} ج.م</b>`,
    o.paymentMethod ? `💳 ${esc(o.paymentMethod)}` : '',
  ].filter(Boolean);
  return lines.join('\n').slice(0, 4000);
}

async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    throw new Error('missing telegram secrets');
  }
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) throw new Error(`telegram ${res.status}`);
}
