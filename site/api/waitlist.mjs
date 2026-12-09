// Many Hands waitlist endpoint (Vercel serverless function, served at /api/waitlist).
//
// The landing page posts { email, website } here. `website` is a hidden
// honeypot field: real visitors leave it empty, form-filling bots do not.
//
// Sign-ups are stored in a Redis hash named "waitlist" (email -> first sign-up
// time) through the Upstash REST API, so no npm packages are needed. Connect an
// Upstash Redis database to the Vercel project (Storage tab); it sets
// KV_REST_API_URL and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL / _TOKEN).
// Browse the stored emails in the Upstash console's Data Browser.

const MAX_BODY_BYTES = 2048;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const HASH_KEY = 'waitlist';

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  // Vercel's Node runtime usually parses JSON already; fall back to reading the stream.
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) throw new Error('body too large');
  }
  return JSON.parse(raw || '{}');
}

// Store the email once; a repeat sign-up keeps the original time.
export async function storeSignup(email, when, env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('storage not configured (KV_REST_API_URL / KV_REST_API_TOKEN missing)');
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(['HSETNX', HASH_KEY, email, when]),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(`storage responded ${r.status}${data.error ? `: ${data.error}` : ''}`);
  return data.result === 1; // true = new sign-up, false = already on the list
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    return send(res, 400, { ok: false, error: 'Invalid request' });
  }

  // Honeypot filled in: pretend it worked so the bot moves on.
  if (body.website) return send(res, 200, { ok: true });

  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return send(res, 400, { ok: false, error: 'Please enter a valid email address.' });
  }

  const when = new Date().toISOString();
  try {
    const isNew = await storeSignup(email, when);
    console.log(`[waitlist] ${isNew ? 'new sign-up stored' : 'repeat sign-up'} at ${when}`);
  } catch (err) {
    // Log the address so a sign-up lost to an outage can still be recovered.
    console.error(`[waitlist] could not store sign-up ${email} at ${when}: ${err.message}`);
    return send(res, 503, { ok: false, error: 'Something went wrong. Please try again in a minute.' });
  }

  return send(res, 200, { ok: true });
}
