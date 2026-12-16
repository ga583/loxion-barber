// End-to-end tests of the server against a throwaway local database.  Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loxion-test-'));
const PORT = 18787, base = `http://127.0.0.1:${PORT}`;
let proc, cookie = '';
const KEY = 'a'.repeat(64), KEY2 = 'b'.repeat(64), TOKEN = 'local-setup-code-1234';

async function start() {
  proc = spawn(process.execPath, ['dev/server.mjs'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT, SETUP_TOKEN: TOKEN }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => proc.stdout.once('data', r));
}
async function stop() { proc.kill(); await new Promise((r) => proc.once('exit', r)); }
before(start);
after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });

async function req(p, method = 'GET', body, { auth = true, origin = base } = {}) {
  const headers = { origin, connection: 'close' };
  if (auth && cookie) headers.cookie = cookie;
  if (body !== undefined && !(body instanceof FormData)) { body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  const r = await fetch(base + p, { method, body, headers });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const t = await r.text();
  let d = t; try { d = JSON.parse(t); } catch {}
  return { status: r.status, body: d, headers: r.headers };
}
const admin = (p, m, b, o) => req('/api/admin' + p, m, b, o);
const data = async () => (await admin('/data')).body;
function nextDay(weekday, skip = 0) {
  const d = new Date(Date.now() + 2 * 864e5);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 7 * skip);
  return d.toISOString().slice(0, 10);
}
const WED = nextDay(3);
let n = 0;
const book = (time, extra = {}) => req('/api/bookings', 'POST', { service: 1, date: WED, time, name: 'Test Customer', phone: '08210000' + String(++n).padStart(2, '0'), consent: true, ...extra });
const slots = async (date = WED, service = 1) => (await req(`/api/slots?service=${service}&date=${date}`)).body.slots;
const resetLimits = async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'loxion.sqlite')); db.exec('DELETE FROM rate_limits'); db.close();
};

test('homepage renders all sections from the database', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  for (const id of ['about', 'services', 'gallery', 'book', 'reviews', 'visit']) assert.match(r.body, new RegExp(`id="${id}"`));
  assert.ok(r.headers.get('content-security-policy'));
});
test('security: dashboard endpoints refuse anonymous requests', async () => {
  for (const [p, m] of [['/data', 'GET'], ['/backup', 'GET'], ['/settings', 'PUT'], ['/hours', 'PUT'], ['/services', 'POST'], ['/services/1', 'DELETE'], ['/gallery', 'POST'], ['/testimonials', 'POST'], ['/blocks', 'POST'], ['/restore', 'POST'], ['/password', 'POST']]) {
    assert.equal((await admin(p, m, m === 'GET' ? undefined : {})).status, 401, `${m} ${p}`);
  }
});
test('login: setup requires the correct setup code', async () => {
  assert.equal((await admin('/setup', 'POST', { token: 'wrong', email: 'o@example.com', key: KEY })).status, 403);
  assert.equal((await admin('/setup', 'POST', { token: TOKEN, email: 'o@example.com', key: KEY })).status, 200);
  assert.equal((await data()).services.length, 6);
});
test('login: session cookie is HttpOnly and SameSite=Strict; wrong password fails', async () => {
  assert.equal((await admin('/login', 'POST', { email: 'o@example.com', key: KEY2 })).status, 401);
  const r = await admin('/login', 'POST', { email: 'o@example.com', key: KEY });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});
test('login: repeated wrong passwords are rate limited', async () => {
  let last;
  for (let i = 0; i < 10; i++) last = await admin('/login', 'POST', { email: 'o@example.com', key: KEY2 }, { auth: false });
  assert.equal(last.status, 429);
  await resetLimits();
});
test('security: cross-site writes are blocked even with a valid cookie', async () => {
  assert.equal((await admin('/services/1', 'DELETE', undefined, { origin: 'https://evil.example' })).status, 403);
});
test('editing a service price shows on the public site', async () => {
  const s = (await data()).services[0];
  assert.equal((await admin('/services/1', 'PUT', { ...s, price_cents: 17500 })).status, 200);
  assert.match((await req('/')).body, /R175/);
});
test('adding and removing a service', async () => {
  assert.equal((await admin('/services', 'POST', { name: 'Kids Cut', price_cents: 8000, duration: 30, visible: true })).status, 201);
  const s = (await data()).services.find((x) => x.name === 'Kids Cut');
  assert.match((await req('/')).body, /Kids Cut/);
  assert.equal((await admin('/services/' + s.id, 'DELETE')).status, 200);
  assert.doesNotMatch((await req('/')).body, /Kids Cut/);
});
test('hidden services cannot be booked', async () => {
  const s = (await data()).services.find((x) => x.id === 6);
  await admin('/services/6', 'PUT', { ...s, visible: false });
  assert.equal((await book('10:00', { service: 6 })).status, 400);
  await admin('/services/6', 'PUT', { ...s, visible: true });
});
test('invalid service values are rejected', async () => {
  assert.equal((await admin('/services', 'POST', { name: 'X', price_cents: -1, duration: 30 })).status, 400);
  assert.equal((await admin('/services', 'POST', { name: 'X', price_cents: 1, duration: 0 })).status, 400);
});
test('editing opening hours changes the site and the available times', async () => {
  const hours = (await data()).hours.map((h) => (h.weekday === 3 ? { ...h, open_min: 600, close_min: 960, break_start: 780, break_end: 840 } : h));
  assert.equal((await admin('/hours', 'PUT', { hours })).status, 200);
  assert.match((await req('/')).body, /10:00 to 16:00/);
  const t = await slots();
  assert.equal(t[0], '10:00');
  assert.equal(t.at(-1), '15:15');
  assert.ok(t.includes('12:15') && !t.includes('12:30') && !t.includes('13:30') && t.includes('14:00'), 'break is respected');
  assert.deepEqual(await slots(nextDay(1)), [], 'closed day has no times');
});
test('opening hours validation', async () => {
  const hours = (await data()).hours.map((h) => (h.weekday === 3 ? { ...h, close_min: 500 } : h));
  assert.equal((await admin('/hours', 'PUT', { hours })).status, 400);
});
test('dates in the past and beyond the booking window have no times', async () => {
  assert.deepEqual(await slots('2020-01-01'), []);
  assert.deepEqual(await slots(nextDay(3, 20)), []);
});
let first;
test('submitting a booking creates a PENDING request, not a confirmed one', async () => {
  const r = await book('10:00');
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  first = (await data()).bookings[0];
  assert.equal(first.status, 'pending');
  assert.match((await req(r.body.url, 'GET', undefined, { auth: false })).body, /Awaiting approval/);
});
test('booking validation: name, phone, consent, email, honeypot, off-grid time', async () => {
  for (const bad of [{ name: '' }, { phone: '123' }, { consent: false }, { email: 'nope' }, { website: 'spam' }]) assert.equal((await book('14:00', bad)).status, 400, JSON.stringify(bad));
  assert.equal((await book('14:07')).status, 409);
  assert.equal((await book('03:00')).status, 409);
});
test('double booking: a pending request blocks the same and overlapping times', async () => {
  const t = await slots();
  for (const x of ['10:00', '10:15', '10:30']) assert.ok(!t.includes(x), x);
  assert.ok(t.includes('10:45'));
  assert.equal((await book('10:00')).status, 409);
  assert.equal((await book('10:30')).status, 409);
});
test('approving confirms the appointment and keeps the time blocked', async () => {
  assert.equal((await admin(`/bookings/${first.id}/approve`, 'POST', {})).body.status, 'confirmed');
  assert.match((await req('/booking/' + first.token)).body, /Confirmed/);
  assert.equal((await book('10:00')).status, 409);
  assert.equal((await admin(`/bookings/${first.id}/reject`, 'POST', {})).status, 409, 'cannot reject once confirmed');
});
test('cancelling a confirmed appointment frees the time', async () => {
  assert.equal((await admin(`/bookings/${first.id}/cancel`, 'POST', {})).body.status, 'cancelled');
  assert.ok((await slots()).includes('10:00'));
  assert.match((await req('/booking/' + first.token)).body, /Cancelled/);
});
test('rejecting marks the request and frees the time', async () => {
  const r = await book('11:00');
  assert.equal(r.status, 201);
  const b = (await data()).bookings.find((x) => r.body.url.endsWith(x.token));
  assert.equal((await admin(`/bookings/${b.id}/reject`, 'POST', {})).body.status, 'rejected');
  assert.match((await req(r.body.url)).body, /Not approved/);
  assert.ok((await slots()).includes('11:00'));
  assert.equal((await admin(`/bookings/${b.id}/approve`, 'POST', {})).status, 409, 'cannot approve once rejected');
});
test('double booking: 12 simultaneous requests for one time, exactly one wins', async () => {
  await resetLimits();
  const rs = await Promise.all(Array.from({ length: 12 }, () => book('14:00')));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  assert.equal(rs.filter((r) => r.status === 409).length, 11);
});
test('two barbers: exactly two people can hold the same time', async () => {
  await resetLimits();
  await admin('/settings', 'PUT', { chairs: '2' });
  assert.equal((await book('14:00')).status, 201);
  assert.equal((await book('14:00')).status, 409);
  await admin('/settings', 'PUT', { chairs: '1' });
  assert.ok(!(await slots()).includes('14:00'), 'reducing barbers does not reopen a held time');
});
test('one phone number cannot hold more than three pending requests', async () => {
  await resetLimits();
  const same = { phone: '083 999 8888', date: nextDay(3, 1) };
  for (const t of ['10:00', '11:00', '12:00']) assert.equal((await book(t, same)).status, 201);
  assert.equal((await book('14:00', same)).status, 429);
});
test('owner can block time, and unblock it', async () => {
  const date = nextDay(4);
  assert.equal((await admin('/blocks', 'POST', { date, start_min: 0, end_min: 1440 })).status, 201);
  assert.deepEqual(await slots(date), []);
  await admin('/blocks/' + (await data()).blocks[0].id, 'DELETE');
  assert.ok((await slots(date)).length);
});
test('turning online booking off closes it on the server too', async () => {
  await resetLimits();
  await admin('/settings', 'PUT', { booking_enabled: '0' });
  assert.equal((await book('15:00')).status, 403);
  assert.match((await req('/')).body, /Online booking is closed/);
  await admin('/settings', 'PUT', { booking_enabled: '1' });
});
test('security: customer details never appear on public pages or public endpoints', async () => {
  await resetLimits();
  const r = await book('15:00', { name: 'Private Person', phone: '0847776666', email: 'private@example.com' });
  assert.equal(r.status, 201);
  for (const p of ['/', r.body.url, `/api/slots?service=1&date=${WED}`, '/privacy']) assert.doesNotMatch((await req(p, 'GET', undefined, { auth: false })).body.toString?.() + JSON.stringify((await req(p, 'GET', undefined, { auth: false })).body), /Private Person|7776666|private@example/);
  assert.equal((await req('/booking/' + '0'.repeat(32))).status, 404);
});
test('security: admin credentials and setup code are not in any served file', async () => {
  for (const p of ['/', '/admin', '/admin/admin.js', '/site.js']) assert.doesNotMatch((await req(p)).body, new RegExp(`${TOKEN}|${KEY}`));
  assert.equal((await req('/../schema.sql')).status, 404);
});
test('business details update the site, and HTML in them is escaped', async () => {
  assert.equal((await admin('/settings', 'PUT', { phone: '011 000 0000', instagram: 'https://instagram.com/example', tagline: '<script>alert(1)</script>' })).status, 200);
  const h = (await req('/')).body;
  assert.match(h, /tel:0110000000/);
  assert.match(h, /href="https:\/\/instagram.com\/example"/);
  assert.match(h, /&lt;script&gt;alert\(1\)/);
  assert.doesNotMatch(h, /<script>alert/);
  assert.equal((await admin('/settings', 'PUT', { instagram: 'javascript:alert(1)' })).status, 400);
});
test('Google indexing is off until the owner switches it on', async () => {
  assert.match((await req('/robots.txt')).body, /Disallow: \/\n/);
  await admin('/settings', 'PUT', { allow_indexing: '1' });
  assert.doesNotMatch((await req('/')).body, /noindex/);
});
test('testimonials: add, edit, hide, remove', async () => {
  await admin('/testimonials', 'POST', { author: 'Sipho T', quote: 'Sharp fade.', visible: true });
  let t = (await data()).testimonials.find((x) => x.author === 'Sipho T');
  assert.match((await req('/')).body, /Sharp fade/);
  await admin('/testimonials/' + t.id, 'PUT', { ...t, quote: 'Sharpest fade.' });
  assert.match((await req('/')).body, /Sharpest fade/);
  await admin('/testimonials/' + t.id, 'PUT', { ...t, visible: false });
  assert.doesNotMatch((await req('/')).body, /fade\.<\/p><\/blockquote>/);
  await admin('/testimonials/' + t.id, 'DELETE');
  assert.ok(!(await data()).testimonials.find((x) => x.id === t.id));
});
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const form = (buf = PNG) => { const f = new FormData(); f.append('full', new Blob([buf]), 'f'); f.append('small', new Blob([buf]), 's'); return f; };
test('photographs: upload, serve, replace, hide, reorder, delete', async () => {
  assert.equal((await admin('/gallery', 'POST', form())).status, 201);
  let g = (await data()).gallery.at(-1);
  assert.equal((await req(g.src)).headers.get('content-type'), 'image/png');
  const old = g.src;
  assert.equal((await admin(`/gallery/${g.id}/photo`, 'POST', form())).status, 200);
  g = (await data()).gallery.find((x) => x.id === g.id);
  assert.notEqual(g.src, old);
  assert.equal((await req(old)).status, 404);
  const ids = (await data()).gallery.map((x) => x.id).reverse();
  await admin('/gallery/order', 'PUT', { ids });
  assert.deepEqual((await data()).gallery.map((x) => x.id), ids);
  await admin('/gallery/' + g.id, 'PUT', { caption: 'x', visible: false });
  assert.ok(!(await req('/')).body.includes(g.src));
  assert.equal((await admin('/gallery/' + g.id, 'DELETE')).status, 200);
  assert.equal((await req(g.src)).status, 404);
});
test('photographs: files that are not images are refused', async () => {
  assert.equal((await admin('/gallery', 'POST', form(Buffer.from('<svg onload=alert(1)>')))).status, 415);
});
test('photographs: hero and about photos can be replaced', async () => {
  for (const s of ['hero', 'about']) assert.equal((await admin('/image/' + s, 'POST', form())).status, 200);
  assert.match((await data()).settings.hero_image, /^\/media\//);
});
test('database persistence: everything survives a server restart', async () => {
  const before_ = await data();
  await stop(); await start();
  const after_ = await data();
  for (const k of ['settings', 'services', 'hours', 'bookings', 'gallery', 'testimonials']) assert.deepEqual(after_[k], before_[k], k);
});
test('re-running schema.sql does not duplicate or resurrect content', async () => {
  await admin('/services/5', 'DELETE');
  await stop(); await start(); // dev server re-applies schema.sql on start
  assert.equal((await data()).services.length, 5);
});
test('backup and restore round trip', async () => {
  const b = (await admin('/backup')).body;
  await admin('/services/1', 'DELETE');
  assert.equal((await admin('/restore', 'POST', b)).status, 200);
  assert.deepEqual((await admin('/backup')).body.tables, b.tables);
});
test('a damaged backup is refused and changes nothing', async () => {
  const b = (await admin('/backup')).body, broken = structuredClone(b);
  broken.tables.services[0].price_cents = -5;
  assert.equal((await admin('/restore', 'POST', broken)).status, 400);
  assert.deepEqual((await admin('/backup')).body.tables, b.tables);
});
test('changing the password logs out other sessions; logout ends the session', async () => {
  const oldCookie = cookie;
  assert.equal((await admin('/password', 'POST', { oldKey: KEY, newKey: KEY2 })).status, 200);
  const fresh = cookie;
  cookie = oldCookie;
  assert.equal((await admin('/data')).status, 401);
  cookie = fresh;
  assert.equal((await admin('/logout', 'POST', {})).status, 200);
  cookie = fresh;
  assert.equal((await admin('/data')).status, 401);
});
