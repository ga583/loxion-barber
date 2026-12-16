export const DEFAULTS = {
  business_name: 'LOXION BARBER',
  tagline: 'A premium classic barbershop.',
  hero_text: 'Precise cuts, straight-razor shaves and time in the chair that is yours alone.',
  about_title: 'The craft, done properly',
  about_text: 'Loxion Barber is built on the old standards of the trade: a clean shop, sharp tools and a barber who listens before he picks up the clippers.\n\n[Placeholder] Replace this with your own story in the dashboard: how the shop started, who is behind the chair and what you want customers to know.',
  phone: '[Phone number]',
  whatsapp: '[WhatsApp number]',
  email: '[Email address]',
  address: '[Street address]\n[Township / suburb]\n[City, postal code]',
  map_url: '',
  instagram: '', facebook: '', tiktok: '',
  hero_image: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=1920&q=72&sat=-100',
  hero_image_small: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=800&q=68&sat=-100',
  about_image: 'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?auto=format&fit=crop&w=1400&q=72&sat=-100',
  about_image_small: 'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?auto=format&fit=crop&w=700&q=68&sat=-100',
  seo_title: 'LOXION BARBER | Premium classic barbershop',
  seo_description: 'Haircuts, fades, beard work and hot towel shaves at LOXION BARBER. View prices and request an appointment online.',
  allow_indexing: '0',
  gallery_layout: 'grid',
  booking_enabled: '1',
  chairs: '1',
  slot_interval: '15',
  min_notice_hours: '2',
  max_days_ahead: '30',
  currency: 'R',
  country_code: '27',
  timezone: 'Africa/Johannesburg',
};

export async function getSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  const s = { ...DEFAULTS };
  for (const r of results) if (r.key in DEFAULTS) s[r.key] = r.value;
  return s;
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });

export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const fmtTime = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

export const fmtPrice = (cents, currency) =>
  currency + (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100));

export function fmtDate(date) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(date + 'T00:00:00Z'));
}

export function randomHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function readJson(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
  try {
    const v = await request.json();
    if (!v || typeof v !== 'object') throw 0;
    return v;
  } catch { throw new HttpError(400, 'That request could not be read.'); }
}

// Fixed-window rate limiter stored in the database. Keys are hashed, so no raw IPs are kept.
export async function rateLimit(db, request, bucket, max, windowSec, message) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const key = await sha256(bucket + '|' + ip);
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2 + ?3)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ?2 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ?2 THEN ?2 + ?3 ELSE reset_at END
     RETURNING count`
  ).bind(key, now, windowSec).first();
  if (row.count > max) throw new HttpError(429, message);
}
