import { DEFAULTS, getSettings, HttpError, json, readJson, rateLimit, randomHex } from './util.js';
import { availableSlots, createBooking, changeStatus, isDate, localNow } from './booking.js';
import * as auth from './auth.js';

const int = (v, min, max, msg) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isInteger(n) || n < min || n > max) throw new HttpError(400, msg);
  return n;
};
const text = (v, max, msg, required = true) => {
  const s = String(v ?? '').trim();
  if ((required && !s) || s.length > max) throw new HttpError(400, msg);
  return s;
};

const IMAGE_TYPES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/webp': (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45,
};
const MAX_IMAGE = 4 * 1024 * 1024;

async function readImage(file) {
  if (!file || typeof file === 'string') throw new HttpError(400, 'Choose a photo to upload.');
  if (file.size > MAX_IMAGE) throw new HttpError(413, 'That photo is too large. The limit is 4 MB.');
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(12, buf.byteLength));
  const type = Object.keys(IMAGE_TYPES).find((t) => IMAGE_TYPES[t](head));
  if (!type) throw new HttpError(415, 'That file is not a JPEG, PNG or WebP photo.');
  return { buf, type };
}

async function storeUpload(env, request) {
  let form;
  try { form = await request.formData(); } catch { throw new HttpError(400, 'Choose a photo to upload.'); }
  const full = await readImage(form.get('full')), small = await readImage(form.get('small'));
  const id = randomHex(16);
  await env.MEDIA.put(id, full.buf, { metadata: { type: full.type } });
  await env.MEDIA.put(id + '-s', small.buf, { metadata: { type: small.type } });
  return { src: '/media/' + id, src_small: '/media/' + id + '-s' };
}

async function dropMedia(env, db, urls) {
  for (const u of urls) {
    if (!u || !u.startsWith('/media/')) continue;
    await env.MEDIA.delete(u.slice(7));
  }
}

function validateService(b) {
  return [
    text(b.name, 80, 'Give the service a name (up to 80 characters).'),
    text(b.description, 400, 'Keep the description under 400 characters.', false),
    int(b.price_cents, 0, 100000000, 'Enter a price of 0 or more.'),
    int(b.duration, 5, 480, 'Duration must be a whole number of minutes, from 5 to 480.'),
    b.visible ? 1 : 0,
    int(b.sort ?? 0, -9999, 9999, 'Order must be a whole number.'),
  ];
}

function validateSettings(b) {
  const out = {};
  for (const [k, v] of Object.entries(b)) {
    if (!(k in DEFAULTS) || /_image/.test(k)) throw new HttpError(400, `Unknown setting: ${k}`);
    out[k] = text(v, 3000, 'One of the fields is too long.', false);
  }
  const need = (k, fn, msg) => { if (k in out && !fn(out[k])) throw new HttpError(400, msg); };
  const range = (a, z) => (v) => /^\d+$/.test(v) && +v >= a && +v <= z;
  need('business_name', (v) => v.length > 0, 'The business name cannot be empty.');
  for (const k of ['instagram', 'facebook', 'tiktok', 'map_url']) need(k, (v) => v === '' || /^https:\/\/[^\s]+$/.test(v), 'Links must start with https://');
  need('chairs', range(1, 20), 'Number of barbers must be from 1 to 20.');
  need('slot_interval', (v) => ['5', '10', '15', '20', '30', '60'].includes(v), 'Choose a valid time interval.');
  need('min_notice_hours', range(0, 168), 'Notice must be from 0 to 168 hours.');
  need('max_days_ahead', range(1, 365), 'Booking window must be from 1 to 365 days.');
  need('country_code', range(1, 999), 'Country code must be digits only, for example 27.');
  need('allow_indexing', (v) => v === '0' || v === '1', 'Invalid value.');
  need('booking_enabled', (v) => v === '0' || v === '1', 'Invalid value.');
  need('gallery_layout', (v) => ['grid', 'feature', 'strip'].includes(v), 'Choose a gallery layout.');
  need('timezone', (v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return !!v; } catch { return false; } }, 'That timezone is not recognised.');
  return out;
}

function validateHours(list) {
  if (!Array.isArray(list) || list.length !== 7 || new Set(list.map((d) => d.weekday)).size !== 7) throw new HttpError(400, 'Send all seven days.');
  return list.map((d) => {
    const wd = int(d.weekday, 0, 6, 'Invalid day.');
    const open = int(d.open_min, 0, 1435, 'Enter an opening time for each day.');
    const close = int(d.close_min, 5, 1440, 'Enter a closing time for each day.');
    let bs = null, be = null;
    if (!d.closed && close <= open) throw new HttpError(400, 'Closing time must be later than opening time.');
    if (d.break_start != null || d.break_end != null) {
      bs = int(d.break_start, 0, 1435, 'Enter both a start and an end for the break.');
      be = int(d.break_end, 5, 1440, 'Enter both a start and an end for the break.');
      if (be <= bs) throw new HttpError(400, 'A break must end after it starts.');
    }
    return [wd, d.closed ? 1 : 0, open, close, bs, be];
  });
}

const BACKUP_TABLES = {
  settings: ['key', 'value'],
  services: ['id', 'name', 'description', 'price_cents', 'duration', 'visible', 'sort'],
  hours: ['weekday', 'closed', 'open_min', 'close_min', 'break_start', 'break_end'],
  blocks: ['id', 'date', 'start_min', 'end_min', 'note'],
  bookings: ['id', 'token', 'service_id', 'service_name', 'price_cents', 'duration', 'date', 'start_min', 'name', 'phone', 'email', 'notes', 'status', 'created_at', 'updated_at'],
  slot_locks: ['date', 'chair', 'cell', 'booking_id'],
  testimonials: ['id', 'author', 'quote', 'visible', 'sort'],
  gallery: ['id', 'src', 'src_small', 'caption', 'visible', 'sort'],
};

async function backup(db) {
  const names = Object.keys(BACKUP_TABLES);
  const res = await db.batch(names.map((t) => db.prepare(`SELECT ${BACKUP_TABLES[t].join(',')} FROM ${t}`)));
  return { format: 'loxion-backup-v1', created_at: new Date().toISOString(), tables: Object.fromEntries(names.map((t, i) => [t, res[i].results])) };
}

async function restore(db, body) {
  if (body.format !== 'loxion-backup-v1' || !body.tables) throw new HttpError(400, 'That file is not a LOXION BARBER backup.');
  const stmts = [];
  const names = Object.keys(BACKUP_TABLES);
  for (const t of [...names].reverse()) stmts.push(db.prepare(`DELETE FROM ${t}`));
  for (const t of names) {
    const rows = body.tables[t];
    if (!Array.isArray(rows)) throw new HttpError(400, 'That backup file is incomplete.');
    const cols = BACKUP_TABLES[t];
    const size = t === 'slot_locks' ? 8000 : 400;
    for (let i = 0; i < rows.length; i += size) {
      stmts.push(db.prepare(`INSERT INTO ${t} (${cols.join(',')}) SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(',')} FROM json_each(?)`).bind(JSON.stringify(rows.slice(i, i + size))));
    }
  }
  if (stmts.length > 48) throw new HttpError(413, 'This backup is too large to restore from the dashboard. See the recovery section of the README.');
  try { await db.batch(stmts); } catch { throw new HttpError(400, 'That backup file is damaged. Nothing was changed.'); }
}

async function adminRoutes(request, env, path) {
  const db = env.DB, m = request.method;
  if (m !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin) throw new HttpError(403, 'Request blocked.');
  }
  if (path === '/session' && m === 'GET') {
    const has = await db.prepare('SELECT 1 FROM admin WHERE id = 1').first();
    return json({ setupNeeded: !has, loggedIn: await auth.isLoggedIn(db, request) });
  }
  if (path === '/setup' && m === 'POST') return auth.setup(db, env, request);
  if (path === '/login' && m === 'POST') return auth.login(db, request);

  // Everything below this line requires a valid session.
  if (!(await auth.isLoggedIn(db, request))) throw new HttpError(401, 'Please log in again.');

  if (path === '/logout' && m === 'POST') return auth.logout(db, request);
  if (path === '/password' && m === 'POST') return auth.changePassword(db, request);

  if (path === '/data' && m === 'GET') {
    const settings = await getSettings(db);
    const r = await db.batch([
      db.prepare('SELECT * FROM services ORDER BY sort, id'),
      db.prepare('SELECT * FROM hours ORDER BY weekday'),
      db.prepare('SELECT * FROM blocks WHERE date >= ? ORDER BY date, start_min').bind(localNow(settings.timezone).date),
      db.prepare('SELECT * FROM testimonials ORDER BY sort, id'),
      db.prepare('SELECT * FROM gallery ORDER BY sort, id'),
      db.prepare('SELECT * FROM bookings ORDER BY date DESC, start_min DESC LIMIT 2000'),
    ]);
    const [services, hours, blocks, testimonials, gallery, bookings] = r.map((x) => x.results);
    return json({ settings, services, hours, blocks, testimonials, gallery, bookings, now: localNow(settings.timezone) });
  }

  if (path === '/settings' && m === 'PUT') {
    const vals = validateSettings(await readJson(request));
    const stmts = Object.entries(vals).map(([k, v]) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, v));
    if (stmts.length) await db.batch(stmts);
    return json({ ok: true });
  }

  if (path === '/hours' && m === 'PUT') {
    const rows = validateHours((await readJson(request)).hours);
    await db.batch(rows.map((r) => db.prepare('INSERT OR REPLACE INTO hours VALUES (?,?,?,?,?,?)').bind(...r)));
    return json({ ok: true });
  }

  let k;
  if (path === '/services' && m === 'POST') {
    await db.prepare('INSERT INTO services (name, description, price_cents, duration, visible, sort) VALUES (?,?,?,?,?,?)').bind(...validateService(await readJson(request))).run();
    return json({ ok: true }, 201);
  }
  if ((k = path.match(/^\/services\/(\d+)$/))) {
    if (m === 'PUT') {
      const r = await db.prepare('UPDATE services SET name=?, description=?, price_cents=?, duration=?, visible=?, sort=? WHERE id=?').bind(...validateService(await readJson(request)), +k[1]).run();
      if (!r.meta.changes) throw new HttpError(404, 'That service no longer exists.');
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      await db.prepare('DELETE FROM services WHERE id = ?').bind(+k[1]).run();
      return json({ ok: true });
    }
  }

  if (path === '/blocks' && m === 'POST') {
    const b = await readJson(request);
    if (!isDate(b.date)) throw new HttpError(400, 'Choose a date.');
    const s = int(b.start_min, 0, 1435, 'Choose a start time.'), e = int(b.end_min, 5, 1440, 'Choose an end time.');
    if (e <= s) throw new HttpError(400, 'The end time must be later than the start time.');
    await db.prepare('INSERT INTO blocks (date, start_min, end_min, note) VALUES (?,?,?,?)').bind(b.date, s, e, text(b.note, 120, 'Keep the note under 120 characters.', false)).run();
    return json({ ok: true }, 201);
  }
  if ((k = path.match(/^\/blocks\/(\d+)$/)) && m === 'DELETE') {
    await db.prepare('DELETE FROM blocks WHERE id = ?').bind(+k[1]).run();
    return json({ ok: true });
  }

  if ((k = path.match(/^\/bookings\/([a-f0-9]{24})\/(approve|reject|cancel)$/)) && m === 'POST') {
    return json({ ok: true, status: await changeStatus(db, k[1], k[2]) });
  }
  if ((k = path.match(/^\/bookings\/([a-f0-9]{24})$/)) && m === 'DELETE') {
    const r = await db.prepare("DELETE FROM bookings WHERE id = ? AND status IN ('rejected','cancelled')").bind(k[1]).run();
    if (!r.meta.changes) throw new HttpError(409, 'Reject or cancel this booking before deleting it.');
    return json({ ok: true });
  }

  if (path === '/testimonials' && m === 'POST' || (k = path.match(/^\/testimonials\/(\d+)$/)) && m === 'PUT') {
    const b = await readJson(request);
    const v = [text(b.author, 80, 'Enter the customer’s name.'), text(b.quote, 800, 'Enter the review (up to 800 characters).'), b.visible ? 1 : 0, int(b.sort ?? 0, -9999, 9999, 'Order must be a whole number.')];
    if (m === 'POST') await db.prepare('INSERT INTO testimonials (author, quote, visible, sort) VALUES (?,?,?,?)').bind(...v).run();
    else await db.prepare('UPDATE testimonials SET author=?, quote=?, visible=?, sort=? WHERE id=?').bind(...v, +k[1]).run();
    return json({ ok: true });
  }
  if ((k = path.match(/^\/testimonials\/(\d+)$/)) && m === 'DELETE') {
    await db.prepare('DELETE FROM testimonials WHERE id = ?').bind(+k[1]).run();
    return json({ ok: true });
  }

  if (path === '/gallery' && m === 'POST') {
    const u = await storeUpload(env, request);
    await db.prepare('INSERT INTO gallery (src, src_small, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM gallery))').bind(u.src, u.src_small).run();
    return json({ ok: true }, 201);
  }
  if (path === '/gallery/order' && m === 'PUT') {
    const ids = (await readJson(request)).ids;
    if (!Array.isArray(ids) || !ids.every(Number.isInteger)) throw new HttpError(400, 'Invalid order.');
    await db.prepare('UPDATE gallery SET sort = (SELECT key FROM json_each(?1) WHERE value = gallery.id) WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids)).run();
    return json({ ok: true });
  }
  if ((k = path.match(/^\/gallery\/(\d+)(\/photo)?$/))) {
    const row = await db.prepare('SELECT * FROM gallery WHERE id = ?').bind(+k[1]).first();
    if (!row) throw new HttpError(404, 'That photo no longer exists.');
    if (k[2] && m === 'POST') {
      const u = await storeUpload(env, request);
      await db.prepare('UPDATE gallery SET src = ?, src_small = ? WHERE id = ?').bind(u.src, u.src_small, row.id).run();
      await dropMedia(env, db, [row.src, row.src_small]);
      return json({ ok: true });
    }
    if (!k[2] && m === 'PUT') {
      const b = await readJson(request);
      await db.prepare('UPDATE gallery SET caption = ?, visible = ? WHERE id = ?').bind(text(b.caption, 120, 'Keep the caption under 120 characters.', false), b.visible ? 1 : 0, row.id).run();
      return json({ ok: true });
    }
    if (!k[2] && m === 'DELETE') {
      await db.prepare('DELETE FROM gallery WHERE id = ?').bind(row.id).run();
      await dropMedia(env, db, [row.src, row.src_small]);
      return json({ ok: true });
    }
  }
  if ((k = path.match(/^\/image\/(hero|about)$/)) && m === 'POST') {
    const s = await getSettings(db), key = k[1] + '_image';
    const u = await storeUpload(env, request);
    await db.batch([
      db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').bind(key, u.src),
      db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').bind(key + '_small', u.src_small),
    ]);
    await dropMedia(env, db, [s[key], s[key + '_small']]);
    return json({ ok: true });
  }

  if (path === '/backup' && m === 'GET') return json(await backup(db));
  if (path === '/restore' && m === 'POST') { await restore(db, await readJson(request)); return json({ ok: true }); }
  if ((k = path.match(/^\/media\/([a-f0-9]{32}(?:-s)?)$/)) && m === 'PUT') {
    const buf = await request.arrayBuffer();
    const img = await readImage({ size: buf.byteLength, arrayBuffer: async () => buf });
    await env.MEDIA.put(k[1], img.buf, { metadata: { type: img.type } });
    return json({ ok: true });
  }

  throw new HttpError(404, 'Not found.');
}

export async function handleApi(request, env, url) {
  const db = env.DB;
  try {
    if (url.pathname.startsWith('/api/admin/')) return await adminRoutes(request, env, url.pathname.slice(10));
    if (url.pathname === '/api/slots' && request.method === 'GET') {
      const date = url.searchParams.get('date');
      if (!isDate(date)) throw new HttpError(400, 'Choose a date.');
      const service = await db.prepare('SELECT * FROM services WHERE id = ? AND visible = 1').bind(Number(url.searchParams.get('service')) || 0).first();
      if (!service) throw new HttpError(400, 'That service is no longer available. Choose another.');
      const slots = await availableSlots(db, await getSettings(db), service, date);
      return json({ slots: slots.map((s) => s.time) });
    }
    if (url.pathname === '/api/bookings' && request.method === 'POST') {
      const body = await readJson(request);
      if (body.website) throw new HttpError(400, 'That request could not be sent.'); // honeypot
      await rateLimit(db, request, 'booking', 15, 3600, 'Too many booking attempts from this connection. Try again in an hour, or contact the shop.');
      const { token } = await createBooking(db, await getSettings(db), body);
      return json({ ok: true, status: 'pending', url: '/booking/' + token }, 201);
    }
    if (url.pathname === '/api/testimonials' && request.method === 'POST') {
  const body = await readJson(request);
  if (body.website) throw new HttpError(400, 'That request could not be sent.');

  await rateLimit(db, request, 'review', 5, 3600,
    'Too many review attempts. Please try again later.');

  const author = text(body.author, 80, 'Enter your name.');
  const quote = text(body.quote, 800, 'Enter your review.');
  const rating = int(body.rating, 1, 5, 'Choose a rating from 1 to 5.');

  await db.prepare(
    `INSERT INTO testimonials (author, quote, rating, visible, sort)
     VALUES (?, ?, ?, 0, (SELECT COALESCE(MAX(sort), 0) + 1 FROM testimonials))`
  ).bind(author, quote, rating).run();

  return json({ ok: true }, 201);
    }
    throw new HttpError(404, 'Not found.');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server. Try again in a moment.' }, 500);
  }
}
