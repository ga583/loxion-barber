// Local preview server. No installs needed: Node 22.13+ only.
//   node dev/server.mjs        then open http://localhost:8787  (dashboard: /admin)
// It runs the same src/ code as production, with SQLite standing in for D1 and a folder for KV.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || path.join(root, '.local-data');
fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true });
const sql = new DatabaseSync(path.join(dataDir, 'loxion.sqlite'));
sql.exec('PRAGMA foreign_keys = ON');
sql.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'));

class Stmt {
  constructor(q, args = []) { this.q = q; this.args = args; }
  bind(...args) { return new Stmt(this.q, args); }
  exec() {
    const st = sql.prepare(this.q);
    const params = /\?\d/.test(this.q) ? [Object.fromEntries(this.args.map((v, i) => ['?' + (i + 1), v]))] : this.args;
    if (/^\s*SELECT/i.test(this.q) || /RETURNING/i.test(this.q)) return { results: st.all(...params).map((r) => ({ ...r })), meta: { changes: 0 } };
    const r = st.run(...params);
    return { results: [], meta: { changes: Number(r.changes) } };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first() { return this.exec().results[0] ?? null; }
}
const DB = {
  prepare: (q) => new Stmt(q),
  async batch(stmts) {
    sql.exec('BEGIN');
    try { const out = stmts.map((s) => s.exec()); sql.exec('COMMIT'); return out; }
    catch (e) { sql.exec('ROLLBACK'); throw e; }
  },
};
const mediaPath = (k) => path.join(dataDir, 'media', k.replace(/[^a-f0-9s-]/g, ''));
const MEDIA = {
  async put(k, buf, o) { fs.writeFileSync(mediaPath(k), Buffer.from(buf)); fs.writeFileSync(mediaPath(k) + '.type', o.metadata.type); },
  async delete(k) { for (const f of [mediaPath(k), mediaPath(k) + '.type']) fs.rmSync(f, { force: true }); },
  async getWithMetadata(k) {
    if (!fs.existsSync(mediaPath(k))) return { value: null, metadata: null };
    return { value: fs.readFileSync(mediaPath(k)), metadata: { type: fs.readFileSync(mediaPath(k) + '.type', 'utf8') } };
  },
};
const env = { DB, MEDIA, SETUP_TOKEN: process.env.SETUP_TOKEN || 'local-setup-code-1234' };

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const pub = path.join(root, 'public');
function asset(p) {
  if (p === '/admin' || p === '/admin/') p = '/admin/index.html';
  const f = path.join(pub, path.normalize(p));
  if (!f.startsWith(pub + path.sep) || path.basename(f) === '_headers' || !fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
  return f;
}
const port = process.env.PORT || 8787;
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const f = req.method === 'GET' && asset(url.pathname);
    if (f) { res.writeHead(200, { 'content-type': TYPES[path.extname(f)] }); return res.end(fs.readFileSync(f)); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const init = { method: req.method, headers: req.headers };
    if (chunks.length) init.body = Buffer.concat(chunks);
    const out = await worker.fetch(new Request(url, init), env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) { console.error(e); res.writeHead(500); res.end('dev server error'); }
}).listen(port, () => {
  console.log(`LOXION BARBER is running\n  Website:    http://localhost:${port}\n  Dashboard:  http://localhost:${port}/admin\n  Setup code (first visit to the dashboard): ${env.SETUP_TOKEN}`);
});
