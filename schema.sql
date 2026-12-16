-- LOXION BARBER database schema (Cloudflare D1 / SQLite). Safe to run more than once.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  duration    INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 480),
  visible     INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0
);

-- weekday: 0 = Sunday ... 6 = Saturday. Times are minutes after midnight.
CREATE TABLE IF NOT EXISTS hours (
  weekday     INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  closed      INTEGER NOT NULL DEFAULT 0,
  open_min    INTEGER NOT NULL,
  close_min   INTEGER NOT NULL,
  break_start INTEGER,
  break_end   INTEGER
);

CREATE TABLE IF NOT EXISTS blocks (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  date      TEXT    NOT NULL,
  start_min INTEGER NOT NULL,
  end_min   INTEGER NOT NULL,
  note      TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS blocks_date ON blocks(date);

CREATE TABLE IF NOT EXISTS bookings (
  id           TEXT    PRIMARY KEY,
  token        TEXT    NOT NULL UNIQUE,
  service_id   INTEGER,
  service_name TEXT    NOT NULL,
  price_cents  INTEGER NOT NULL,
  duration     INTEGER NOT NULL,
  date         TEXT    NOT NULL,
  start_min    INTEGER NOT NULL,
  name         TEXT    NOT NULL,
  phone        TEXT    NOT NULL,
  email        TEXT    NOT NULL DEFAULT '',
  notes        TEXT    NOT NULL DEFAULT '',
  status       TEXT    NOT NULL CHECK (status IN ('pending','confirmed','rejected','cancelled')),
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_date ON bookings(date);
CREATE INDEX IF NOT EXISTS bookings_phone ON bookings(phone, status);

-- One row per 5-minute cell held by a pending or confirmed booking.
-- The primary key is what makes a double booking impossible, even when two
-- customers press "Request appointment" at the same instant.
CREATE TABLE IF NOT EXISTS slot_locks (
  date       TEXT    NOT NULL,
  chair      INTEGER NOT NULL,
  cell       INTEGER NOT NULL,
  booking_id TEXT    NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  PRIMARY KEY (date, chair, cell)
);
CREATE INDEX IF NOT EXISTS slot_locks_booking ON slot_locks(booking_id);

CREATE TABLE IF NOT EXISTS testimonials (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  author  TEXT    NOT NULL,
  quote   TEXT    NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1,
  sort    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS gallery (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  src       TEXT    NOT NULL,
  src_small TEXT    NOT NULL,
  caption   TEXT    NOT NULL DEFAULT '',
  visible   INTEGER NOT NULL DEFAULT 1,
  sort      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin (
  id       INTEGER PRIMARY KEY CHECK (id = 1),  -- enforces a single administrator
  email    TEXT NOT NULL,
  salt     TEXT NOT NULL,
  verifier TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT    PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key      TEXT    PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- Starting content. Everything below is a placeholder, editable in the dashboard.
INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', '0');

INSERT INTO services (name, description, price_cents, duration, sort)
SELECT * FROM (VALUES
  ('Classic Cut', 'Scissor or clipper cut, finished with a neck shave and styling.', 15000, 45, 1),
  ('Skin Fade', 'A clean fade down to the skin, blended by hand and lined up.', 18000, 45, 2),
  ('Chiskop', 'A full, even head shave with a hot towel finish.', 10000, 30, 3),
  ('Beard Sculpt', 'Shaping, trimming and razor detailing with beard oil.', 9000, 30, 4),
  ('Hot Towel Shave', 'A traditional straight-razor shave with hot towels and balm.', 14000, 40, 5),
  ('Cut and Beard', 'Any haircut with a full beard sculpt in one sitting.', 24000, 75, 6)
) WHERE (SELECT value FROM settings WHERE key = 'seeded') = '0';

INSERT OR IGNORE INTO hours VALUES
  (0, 1, 540, 840, NULL, NULL),
  (1, 1, 540, 1080, NULL, NULL),
  (2, 0, 540, 1080, NULL, NULL),
  (3, 0, 540, 1080, NULL, NULL),
  (4, 0, 540, 1080, NULL, NULL),
  (5, 0, 540, 1140, NULL, NULL),
  (6, 0, 480, 1020, NULL, NULL);

INSERT INTO testimonials (author, quote, sort)
SELECT * FROM (VALUES
  ('[Customer name]', '[Sample review] Replace this with a real review from one of your customers.', 1),
  ('[Customer name]', '[Sample review] A sentence or two about the cut, the service or the shop works best here.', 2),
  ('[Customer name]', '[Sample review] You can add, edit, hide or delete reviews from your dashboard.', 3)
) WHERE (SELECT value FROM settings WHERE key = 'seeded') = '0';

INSERT INTO gallery (src, src_small, caption, sort)
SELECT 'https://images.unsplash.com/photo-' || column1 || '?auto=format&fit=crop&w=1400&q=72&sat=-100',
       'https://images.unsplash.com/photo-' || column1 || '?auto=format&fit=crop&w=640&q=68&sat=-100', column2, column3
FROM (VALUES
  ('1503951914875-452162b0f3f1', 'In the chair', 1),
  ('1657105052497-f996284ffff8', 'Scissor work', 2),
  ('1647140655214-e4a2d914971f', 'The classic cut', 3),
  ('1621605815971-fbc98d665033', 'Tools of the trade', 4),
  ('1605497788044-5a32c7078486', 'The finish', 5),
  ('1783908688260-0c47404926f3', 'Precision', 6)
) WHERE (SELECT value FROM settings WHERE key = 'seeded') = '0';

UPDATE settings SET value = '1' WHERE key = 'seeded';
