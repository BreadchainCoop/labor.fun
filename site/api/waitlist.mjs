// Many Hands waitlist endpoint (Vercel serverless function, served at /api/waitlist).
//
// The landing page posts { email, website } here. `website` is a hidden
// honeypot field: real visitors leave it empty, form-filling bots do not.
//
// Each sign-up is forwarded to a chat webhook so the team sees it where it
// already works. Set WAITLIST_WEBHOOK_URL in the Vercel project's environment
// variables to a Discord or Slack incoming-webhook URL; the format is picked
// from the URL. Without it, sign-ups are only written to the function logs.

const MAX_BODY_BYTES = 2048;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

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

export function webhookPayload(url, email, when) {
  const line = `New Many Hands waitlist sign-up: ${email} (${when})`;
  if (/hooks\.slack\.com/.test(url)) {
    // Escape Slack's control characters so the address shows as plain text.
    return { text: line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };
  }
  // Discord (default). Never let a submitted value ping anyone.
  return { content: line, allowed_mentions: { parse: [] } };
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
  const url = process.env.WAITLIST_WEBHOOK_URL;
  if (!url) {
    console.warn(`[waitlist] WAITLIST_WEBHOOK_URL not set; sign-up only logged: ${email} at ${when}`);
    return send(res, 200, { ok: true });
  }

  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(webhookPayload(url, email, when)),
    });
    if (!r.ok) throw new Error(`webhook responded ${r.status}`);
  } catch (err) {
    console.error(`[waitlist] could not forward sign-up ${email} at ${when}: ${err.message}`);
    return send(res, 502, { ok: false, error: 'Something went wrong. Please try again in a minute.' });
  }

  console.log(`[waitlist] sign-up forwarded at ${when}`);
  return send(res, 200, { ok: true });
}
