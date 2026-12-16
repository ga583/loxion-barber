import { HttpError, json, randomHex, sha256, safeEqual, readJson, rateLimit } from './util.js';

const COOKIE = 'loxion_session';
const TTL = 60 * 60 * 24 * 14;

function cookieHeader(request, value, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function sessionToken(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
  return m ? m[1] : null;
}

export async function isLoggedIn(db, request) {
  const t = sessionToken(request);
  if (!t) return false;
  const row = await db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').bind(await sha256(t), Math.floor(Date.now() / 1000)).first();
  return !!row;
}

async function startSession(db, request) {
  const token = randomHex(32), now = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').bind(now),
    db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').bind(await sha256(token), now + TTL),
  ]);
  return json({ ok: true }, 200, { 'set-cookie': cookieHeader(request, token, TTL) });
}

// The browser stretches the password with PBKDF2 (600k rounds) and sends the derived key.
// The server stores only a salted hash of that key, which keeps the Worker well inside
// Cloudflare's free-plan CPU limit.
function checkKey(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new HttpError(400, 'That request could not be read.');
}
function checkEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, 'Enter a valid email address.');
  return e;
}

export async function setup(db, env, request) {
  await rateLimit(db, request, 'setup', 8, 900, 'Too many attempts. Wait 15 minutes and try again.');
  const body = await readJson(request);
  if (!env.SETUP_TOKEN || env.SETUP_TOKEN.length < 16) throw new HttpError(403, 'Setup is switched off. Set a SETUP_TOKEN secret of at least 16 characters first.');
  if (!safeEqual(await sha256(String(body.token || '')), await sha256(env.SETUP_TOKEN))) throw new HttpError(403, 'That setup code is not correct.');
  const email = checkEmail(body.email);
  checkKey(body.key);
  const salt = randomHex(16);
  await db.batch([
    db.prepare('INSERT OR REPLACE INTO admin (id, email, salt, verifier) VALUES (1, ?, ?, ?)').bind(email, salt, await sha256(salt + body.key)),
    db.prepare('DELETE FROM sessions'),
  ]);
  return startSession(db, request);
}

export async function login(db, request) {
  await rateLimit(db, request, 'login', 8, 900, 'Too many attempts. Wait 15 minutes and try again.');
  const body = await readJson(request);
  checkKey(body.key);
  const row = await db.prepare('SELECT * FROM admin WHERE id = 1').first();
  const ok = row && row.email === String(body.email || '').trim().toLowerCase() && safeEqual(row.verifier, await sha256(row.salt + body.key));
  if (!ok) throw new HttpError(401, 'That email or password is not correct.');
  return startSession(db, request);
}

export async function logout(db, request) {
  const t = sessionToken(request);
  if (t) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(t)).run();
  return json({ ok: true }, 200, { 'set-cookie': cookieHeader(request, '', 0) });
}

export async function changePassword(db, request) {
  await rateLimit(db, request, 'password', 8, 900, 'Too many attempts. Wait 15 minutes and try again.');
  const body = await readJson(request);
  checkKey(body.oldKey); checkKey(body.newKey);
  const row = await db.prepare('SELECT * FROM admin WHERE id = 1').first();
  if (!safeEqual(row.verifier, await sha256(row.salt + body.oldKey))) throw new HttpError(403, 'Your current password is not correct.');
  const salt = randomHex(16);
  await db.batch([
    db.prepare('UPDATE admin SET salt = ?, verifier = ? WHERE id = 1').bind(salt, await sha256(salt + body.newKey)),
    db.prepare('DELETE FROM sessions'),
  ]);
  return startSession(db, request);
}
