import { HttpError, randomHex, fmtTime } from './util.js';

const CELL = 5; // minutes
const DAY = 86400000;

export function localNow(tz, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

const dayNumber = (s) => Date.parse(s + 'T00:00:00Z') / DAY;

export async function availableSlots(db, settings, service, date) {
  if (settings.booking_enabled !== '1') return [];
  const now = localNow(settings.timezone);
  const ahead = dayNumber(date) - dayNumber(now.date);
  if (ahead < 0 || ahead > +settings.max_days_ahead) return [];

  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const [h, b, l] = await db.batch([
    db.prepare('SELECT * FROM hours WHERE weekday = ?').bind(weekday),
    db.prepare('SELECT start_min, end_min FROM blocks WHERE date = ?').bind(date),
    db.prepare('SELECT chair, cell FROM slot_locks WHERE date = ?').bind(date),
  ]);
  const day = h.results[0];
  if (!day || day.closed) return [];

  const closed = b.results.map((x) => [x.start_min, x.end_min]);
  if (day.break_start != null) closed.push([day.break_start, day.break_end]);
  const taken = new Map();
  for (const r of l.results) {
    if (!taken.has(r.cell)) taken.set(r.cell, new Set());
    taken.get(r.cell).add(r.chair);
  }
  const chairs = +settings.chairs;
  const earliest = ahead * -1440 + now.min + +settings.min_notice_hours * 60;
  const out = [];
  for (let t = day.open_min; t + service.duration <= day.close_min; t += +settings.slot_interval) {
    const end = t + service.duration;
    if (t < earliest) continue;
    if (closed.some(([s, e]) => t < e && end > s)) continue;
    const free = [];
    for (let c = 1; c <= chairs; c++) free.push(c);
    let ok = true;
    const busy = new Set();
    for (let cell = Math.floor(t / CELL) * CELL; cell < end; cell += CELL) {
      const set = taken.get(cell);
      if (!set) continue;
      if (set.size >= chairs) { ok = false; break; }
      set.forEach((c) => busy.add(c));
    }
    const open = free.filter((c) => !busy.has(c));
    if (ok && open.length) out.push({ min: t, time: fmtTime(t), chairs: open });
  }
  return out;
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, max + 1);

export function validateCustomer(input, settings) {
  const name = clean(input.name, 80).replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new HttpError(400, 'Enter your name.');
  let phone = clean(input.phone, 30).replace(/[\s().-]/g, '');
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  if (/^0\d{9}$/.test(phone)) phone = '+' + settings.country_code + phone.slice(1);
  if (!/^\+?\d{9,15}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number, for example 082 123 4567.');
  const email = clean(input.email, 160);
  if (email && (email.length > 160 || !/^[^\s@,;?&]+@[^\s@,;?&]+\.[^\s@,;?&]+$/.test(email))) throw new HttpError(400, 'Check your email address, or leave it empty.');
  const notes = clean(input.notes, 500);
  if (notes.length > 500) throw new HttpError(400, 'Keep your note under 500 characters.');
  if (input.consent !== true) throw new HttpError(400, 'Tick the box so we may use your details for this booking.');
  return { name, phone, email, notes };
}

export async function createBooking(db, settings, input) {
  if (settings.booking_enabled !== '1') throw new HttpError(403, 'Online booking is closed at the moment. Please contact the shop.');
  const c = validateCustomer(input, settings);
  if (!isDate(input.date)) throw new HttpError(400, 'Choose a date.');
  const service = await db.prepare('SELECT * FROM services WHERE id = ? AND visible = 1').bind(Number(input.service) || 0).first();
  if (!service) throw new HttpError(400, 'That service is no longer available. Choose another.');

  const today = localNow(settings.timezone).date;
  const open = await db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE phone = ? AND status = 'pending' AND date >= ?").bind(c.phone, today).first();
  if (open.n >= 3) throw new HttpError(429, 'You already have three requests awaiting approval. Please wait for the shop to reply.');

  const slot = (await availableSlots(db, settings, service, input.date)).find((s) => s.time === input.time);
  if (!slot) throw new HttpError(409, 'That time is no longer available. Please choose another.');

  const start = slot.min, end = start + service.duration;
  const from = Math.floor(start / CELL) * CELL;
  for (const chair of slot.chairs) {
    const id = randomHex(12), token = randomHex(16), ts = new Date().toISOString();
    try {
      const res = await db.batch([
        // Capacity is re-checked inside the same transaction that takes the lock.
        db.prepare(
          `INSERT INTO bookings (id, token, service_id, service_name, price_cents, duration, date, start_min, name, phone, email, notes, status, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13, ?13
           WHERE (SELECT COALESCE(MAX(n), 0) FROM (SELECT COUNT(*) AS n FROM slot_locks WHERE date = ?7 AND cell >= ?14 AND cell < ?15 GROUP BY cell)) < ?16`
        ).bind(id, token, service.id, service.name, service.price_cents, service.duration, input.date, start, c.name, c.phone, c.email, c.notes, ts, from, end, +settings.chairs),
        db.prepare(
          `INSERT INTO slot_locks (date, chair, cell, booking_id)
           WITH RECURSIVE cells(x) AS (SELECT ?1 UNION ALL SELECT x + ${CELL} FROM cells WHERE x + ${CELL} < ?2)
           SELECT ?3, ?4, x, ?5 FROM cells WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ?5)`
        ).bind(from, end, input.date, chair, id),
      ]);
      if (res[0].meta.changes) return { token };
    } catch (e) {
      if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e;
      // Someone else took this chair a moment ago; try the next one.
    }
  }
  throw new HttpError(409, 'That time was just taken. Please choose another.');
}

const TRANSITIONS = {
  approve: { from: ['pending'], to: 'confirmed' },
  reject: { from: ['pending'], to: 'rejected' },
  cancel: { from: ['pending', 'confirmed'], to: 'cancelled' },
};

export async function changeStatus(db, id, action) {
  const t = TRANSITIONS[action];
  if (!t) throw new HttpError(404, 'Unknown action.');
  const marks = t.from.map(() => '?').join(',');
  const stmts = [
    db.prepare(`UPDATE bookings SET status = ?, updated_at = ? WHERE id = ? AND status IN (${marks})`).bind(t.to, new Date().toISOString(), id, ...t.from),
  ];
  if (t.to !== 'confirmed') {
    stmts.push(db.prepare("DELETE FROM slot_locks WHERE booking_id = ?1 AND EXISTS (SELECT 1 FROM bookings WHERE id = ?1 AND status IN ('rejected','cancelled'))").bind(id));
  }
  const res = await db.batch(stmts);
  if (!res[0].meta.changes) throw new HttpError(409, 'This booking has already been updated. Refresh to see its current status.');
  return t.to;
}
