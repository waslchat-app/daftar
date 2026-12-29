'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'adminadmin200911@gmail.com').trim().toLowerCase();
const DB_URL = process.env.DATABASE_URL || '';

/* ---------------- database ---------------- */
let q = null;
let dbKind = 'none';

async function initDb() {
  if (DB_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: DB_URL,
      ssl: /localhost|127\.0\.0\.1/.test(DB_URL) ? false : { rejectUnauthorized: false },
      max: 5,
    });
    q = (sql, params) => pool.query(sql, params);
    dbKind = 'postgres';
  } else {
    const { PGlite } = require('@electric-sql/pglite');
    const p = new PGlite(process.env.PGLITE_DIR || '/tmp/pglite-data');
    await p.waitReady;
    q = (sql, params) => p.query(sql, params);
    dbKind = 'local';
  }
  const stmts = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phones JSONB NOT NULL DEFAULT '[]'::jsonb,
      emails JSONB NOT NULL DEFAULT '[]'::jsonb,
      address TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      extras JSONB NOT NULL DEFAULT '[]'::jsonb,
      birthday TEXT DEFAULT '',
      favorite BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_viewed_at TIMESTAMPTZ
    )`,
    `CREATE INDEX IF NOT EXISTS people_user_idx ON people(user_id)`,
    `CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BYTEA NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS photos_person_idx ON photos(person_id)`,
    `CREATE TABLE IF NOT EXISTS login_tries (
      id TEXT PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
  ];
  for (const s of stmts) await q(s);
}

/* ---------------- helpers ---------------- */
const newId = (p) => p + '_' + crypto.randomBytes(9).toString('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(pw, salt, 64).toString('hex');
  return 'scrypt$' + salt + '$' + key;
}
function checkPassword(pw, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const key = crypto.scryptSync(pw, parts[1], 64);
    const want = Buffer.from(parts[2], 'hex');
    return key.length === want.length && crypto.timingSafeEqual(key, want);
  } catch (e) { return false; }
}

const digits = (s) => String(s || '').replace(/[^0-9]/g, '');
function phoneKey(s) {
  const d = digits(s);
  if (d.length < 7) return '';
  return d.length > 9 ? d.slice(-9) : d;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function b64ToBuf(dataUrl) {
  const s = String(dataUrl || '');
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(s.trim());
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > 4 * 1024 * 1024) return null;
  return { mime: m[1].toLowerCase(), buf };
}

function personOut(row, extra) {
  return Object.assign({
    id: row.id,
    name: row.name,
    phones: row.phones || [],
    emails: row.emails || [],
    address: row.address || '',
    notes: row.notes || '',
    tags: row.tags || [],
    extras: row.extras || [],
    birthday: row.birthday || '',
    favorite: !!row.favorite,
    photoCount: Number(row.photo_count || 0),
    avatarId: row.avatar_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }, extra || {});
}

function cleanPerson(body) {
  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const phones = arr(body.phones)
    .map((p) => ({ label: str(p && p.label, 40), number: str(p && p.number, 40) }))
    .filter((p) => p.number.trim())
    .slice(0, 20);
  const emails = arr(body.emails)
    .map((e) => ({ label: str(e && e.label, 40), value: str(e && e.value, 120) }))
    .filter((e) => e.value.trim())
    .slice(0, 10);
  const tags = arr(body.tags).map((t) => str(t, 30).trim()).filter(Boolean).slice(0, 20);
  const extras = arr(body.extras)
    .map((x) => ({ label: str(x && x.label, 40), value: str(x && x.value, 300) }))
    .filter((x) => x.label.trim() || x.value.trim())
    .slice(0, 30);
  return {
    name: str(body.name, 120).trim(),
    phones, emails,
    address: str(body.address, 400).trim(),
    notes: str(body.notes, 4000).trim(),
    tags: Array.from(new Set(tags)),
    extras,
    birthday: str(body.birthday, 20).trim(),
    favorite: !!body.favorite,
  };
}

/* ---------------- app ---------------- */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '30mb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: true }));

function setSessionCookie(res, token) {
  res.setHeader('Set-Cookie', 'sid=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + 60 * 60 * 24 * 60 + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
}

async function currentUser(req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return null;
  const r = await q('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1', [token]);
  if (!r.rows.length) return null;
  const u = r.rows[0];
  return { id: u.id, email: u.email, role: u.role, status: u.status, token };
}

function publicUser(u) {
  return { id: u.id, email: u.email, role: u.role, status: u.status };
}

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('ERR', req.method, req.url, e && e.message);
  res.status(500).json({ error: 'server_error' });
});

async function requireUser(req, res) {
  const u = await currentUser(req);
  if (!u) { res.status(401).json({ error: 'auth' }); return null; }
  if (u.status === 'banned' || u.status === 'rejected') { res.status(403).json({ error: 'blocked', status: u.status }); return null; }
  return u;
}

async function requireActive(req, res) {
  const u = await requireUser(req, res);
  if (!u) return null;
  if (u.status !== 'approved') { res.status(403).json({ error: 'pending' }); return null; }
  return u;
}

async function requireOwner(req, res) {
  const u = await requireUser(req, res);
  if (!u) return null;
  if (u.role !== 'owner') { res.status(403).json({ error: 'owner_only' }); return null; }
  return u;
}

/* auth */
app.post('/api/signup', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'bad_email' });
  if (password.length < 6) return res.status(400).json({ error: 'weak_password' });
  const exists = await q('SELECT id FROM users WHERE lower(email) = $1', [email]);
  if (exists.rows.length) return res.status(409).json({ error: 'email_taken' });
  const isOwner = email === OWNER_EMAIL;
  const id = newId('u');
  await q('INSERT INTO users (id, email, password_hash, role, status) VALUES ($1,$2,$3,$4,$5)',
    [id, email, hashPassword(password), isOwner ? 'owner' : 'user', isOwner ? 'approved' : 'pending']);
  const token = crypto.randomBytes(32).toString('hex');
  await q('INSERT INTO sessions (token, user_id) VALUES ($1,$2)', [token, id]);
  setSessionCookie(res, token);
  res.json({ ok: true, user: { id, email, role: isOwner ? 'owner' : 'user', status: isOwner ? 'approved' : 'pending' } });
}));

app.post('/api/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const r = await q('SELECT * FROM users WHERE lower(email) = $1', [email]);
  if (!r.rows.length || !checkPassword(password, r.rows[0].password_hash)) {
    return res.status(401).json({ error: 'bad_login' });
  }
  const u = r.rows[0];
  if (u.status === 'banned') return res.status(403).json({ error: 'banned' });
  const token = crypto.randomBytes(32).toString('hex');
  await q('INSERT INTO sessions (token, user_id) VALUES ($1,$2)', [token, u.id]);
  setSessionCookie(res, token);
  res.json({ ok: true, user: publicUser(u) });
}));

app.post('/api/logout', wrap(async (req, res) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) await q('DELETE FROM sessions WHERE token = $1', [token]);
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
}));

app.get('/api/me', wrap(async (req, res) => {
  const u = await currentUser(req);
  if (!u) return res.status(401).json({ error: 'auth' });
  res.json({ user: publicUser(u) });
}));

app.post('/api/password', wrap(async (req, res) => {
  const u = await requireUser(req, res);
  if (!u) return null;
  const oldPw = String(req.body.oldPassword || '');
  const newPw = String(req.body.newPassword || '');
  if (newPw.length < 6) return res.status(400).json({ error: 'weak_password' });
  const r = await q('SELECT password_hash FROM users WHERE id = $1', [u.id]);
  if (!checkPassword(oldPw, r.rows[0].password_hash)) return res.status(401).json({ error: 'bad_login' });
  await q('UPDATE users SET password_hash = $1 WHERE id = $2', [hashPassword(newPw), u.id]);
  await q('DELETE FROM sessions WHERE user_id = $1 AND token <> $2', [u.id, u.token]);
  res.json({ ok: true });
}));

/* people */
const PERSON_SELECT = `SELECT p.*,
  (SELECT count(*) FROM photos ph WHERE ph.person_id = p.id) AS photo_count,
  (SELECT ph.id FROM photos ph WHERE ph.person_id = p.id ORDER BY ph.position, ph.created_at LIMIT 1) AS avatar_id
  FROM people p`;

app.get('/api/people', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const rows = (await q(PERSON_SELECT + ' WHERE p.user_id = $1 ORDER BY p.favorite DESC, p.name ASC', [u.id])).rows;
  let list = rows.map((r) => personOut(r));
  const term = String(req.query.q || '').trim();
  if (term) {
    const t = term.toLowerCase();
    const td = digits(term);
    list = list.filter((p) =>
      p.name.toLowerCase().includes(t) ||
      p.notes.toLowerCase().includes(t) ||
      p.address.toLowerCase().includes(t) ||
      p.tags.some((g) => String(g).toLowerCase().includes(t)) ||
      p.emails.some((e) => String(e.value).toLowerCase().includes(t)) ||
      p.extras.some((x) => (String(x.label) + ' ' + String(x.value)).toLowerCase().includes(t)) ||
      (td.length >= 2 && p.phones.some((ph) => digits(ph.number).includes(td)))
    );
  }
  res.json({ count: list.length, people: list });
}));

app.get('/api/recent', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const rows = (await q(PERSON_SELECT + ' WHERE p.user_id = $1 AND p.last_viewed_at IS NOT NULL ORDER BY p.last_viewed_at DESC LIMIT 12', [u.id])).rows;
  res.json({ people: rows.map((r) => personOut(r)) });
}));

app.get('/api/birthdays', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const rows = (await q(PERSON_SELECT + " WHERE p.user_id = $1 AND p.birthday <> ''", [u.id])).rows;
  const today = new Date();
  const list = [];
  for (const r of rows) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(r.birthday || '')) || /^(\d{2})-(\d{2})$/.exec(String(r.birthday || ''));
    if (!m) continue;
    const year = m.length === 4 ? Number(m[1]) : null;
    const month = Number(m[m.length - 2]);
    const day = Number(m[m.length - 1]);
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) continue;
    let next = new Date(today.getFullYear(), month - 1, day);
    const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (next < t0) next = new Date(today.getFullYear() + 1, month - 1, day);
    const days = Math.round((next - t0) / 86400000);
    const ymd = next.getFullYear() + '-' + String(next.getMonth() + 1).padStart(2, '0') + '-' + String(next.getDate()).padStart(2, '0');
    list.push(Object.assign(personOut(r), { daysUntil: days, nextDate: ymd, age: year ? next.getFullYear() - year : null }));
  }
  list.sort((a, b) => a.daysUntil - b.daysUntil);
  res.json({ people: list });
}));

async function duplicateCheck(userId, person, ignoreId) {
  const keys = new Set(person.phones.map((p) => phoneKey(p.number)).filter(Boolean));
  if (!keys.size) return null;
  const rows = (await q('SELECT id, name, phones FROM people WHERE user_id = $1 AND id <> $2', [userId, ignoreId || ''])).rows;
  for (const r of rows) {
    for (const ph of r.phones || []) {
      if (keys.has(phoneKey(ph.number))) return { id: r.id, name: r.name };
    }
  }
  return null;
}

app.post('/api/people', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const p = cleanPerson(req.body || {});
  if (!p.name) return res.status(400).json({ error: 'name_required' });
  if (!req.body.allowDuplicate) {
    const dup = await duplicateCheck(u.id, p);
    if (dup) return res.status(409).json({ error: 'duplicate', person: dup });
  }
  const id = newId('p');
  await q(`INSERT INTO people (id, user_id, name, phones, emails, address, notes, tags, extras, birthday, favorite, last_viewed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())`,
    [id, u.id, p.name, JSON.stringify(p.phones), JSON.stringify(p.emails), p.address, p.notes,
      JSON.stringify(p.tags), JSON.stringify(p.extras), p.birthday, p.favorite]);
  const photos = Array.isArray(req.body.photos) ? req.body.photos.slice(0, 10) : [];
  let pos = 0;
  for (const dataUrl of photos) {
    const img = b64ToBuf(dataUrl);
    if (!img) continue;
    await q('INSERT INTO photos (id, person_id, user_id, mime, bytes, position) VALUES ($1,$2,$3,$4,$5,$6)',
      [newId('ph'), id, u.id, img.mime, img.buf, pos++]);
  }
  res.json({ ok: true, id });
}));

app.get('/api/people/:id', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const r = await q(PERSON_SELECT + ' WHERE p.id = $1 AND p.user_id = $2', [req.params.id, u.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
  await q('UPDATE people SET last_viewed_at = now() WHERE id = $1', [req.params.id]);
  const photos = (await q('SELECT id, position FROM photos WHERE person_id = $1 ORDER BY position, created_at', [req.params.id])).rows;
  res.json({ person: personOut(r.rows[0], { photos: photos.map((x) => x.id) }) });
}));

app.put('/api/people/:id', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const own = await q('SELECT id FROM people WHERE id = $1 AND user_id = $2', [req.params.id, u.id]);
  if (!own.rows.length) return res.status(404).json({ error: 'not_found' });
  const p = cleanPerson(req.body || {});
  if (!p.name) return res.status(400).json({ error: 'name_required' });
  if (!req.body.allowDuplicate) {
    const dup = await duplicateCheck(u.id, p, req.params.id);
    if (dup) return res.status(409).json({ error: 'duplicate', person: dup });
  }
  await q(`UPDATE people SET name=$1, phones=$2, emails=$3, address=$4, notes=$5, tags=$6, extras=$7, birthday=$8, favorite=$9, updated_at=now()
           WHERE id=$10 AND user_id=$11`,
    [p.name, JSON.stringify(p.phones), JSON.stringify(p.emails), p.address, p.notes,
      JSON.stringify(p.tags), JSON.stringify(p.extras), p.birthday, p.favorite, req.params.id, u.id]);
  const photos = Array.isArray(req.body.photos) ? req.body.photos.slice(0, 10) : [];
  if (photos.length) {
    const maxRow = await q('SELECT COALESCE(max(position), -1) AS m FROM photos WHERE person_id = $1', [req.params.id]);
    let pos = Number(maxRow.rows[0].m) + 1;
    for (const dataUrl of photos) {
      const img = b64ToBuf(dataUrl);
      if (!img) continue;
      await q('INSERT INTO photos (id, person_id, user_id, mime, bytes, position) VALUES ($1,$2,$3,$4,$5,$6)',
        [newId('ph'), req.params.id, u.id, img.mime, img.buf, pos++]);
    }
  }
  res.json({ ok: true });
}));

app.post('/api/people/:id/favorite', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const r = await q('UPDATE people SET favorite = NOT favorite, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING favorite', [req.params.id, u.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, favorite: r.rows[0].favorite });
}));

app.delete('/api/people/:id', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const r = await q('DELETE FROM people WHERE id = $1 AND user_id = $2', [req.params.id, u.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, deleted: r.rowCount });
}));

app.get('/api/photos/:id', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const r = await q('SELECT mime, bytes FROM photos WHERE id = $1 AND user_id = $2', [req.params.id, u.id]);
  if (!r.rows.length) return res.status(404).end();
  res.setHeader('Content-Type', r.rows[0].mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.end(Buffer.from(r.rows[0].bytes));
}));

app.delete('/api/photos/:id', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  await q('DELETE FROM photos WHERE id = $1 AND user_id = $2', [req.params.id, u.id]);
  res.json({ ok: true });
}));

/* export / import */
app.get('/api/export', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const rows = (await q(PERSON_SELECT + ' WHERE p.user_id = $1 ORDER BY p.name ASC', [u.id])).rows;
  const out = [];
  for (const r of rows) {
    const ph = (await q('SELECT id, mime, bytes, position FROM photos WHERE person_id = $1 ORDER BY position, created_at', [r.id])).rows;
    out.push(Object.assign(personOut(r), {
      photos: ph.map((x) => 'data:' + x.mime + ';base64,' + Buffer.from(x.bytes).toString('base64')),
    }));
  }
  const payload = { app: 'daftar', version: 1, exportedAt: new Date().toISOString(), count: out.length, people: out };
  const name = 'daftar-' + new Date().toISOString().slice(0, 10) + '.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
  res.send(JSON.stringify(payload));
}));

app.post('/api/import', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const body = req.body || {};
  const list = Array.isArray(body.people) ? body.people : Array.isArray(body) ? body : null;
  if (!list) return res.status(400).json({ error: 'bad_file' });
  let added = 0, skipped = 0, photos = 0;
  for (const raw of list.slice(0, 2000)) {
    const p = cleanPerson(raw || {});
    if (!p.name) { skipped++; continue; }
    const dup = await duplicateCheck(u.id, p);
    if (dup) { skipped++; continue; }
    const id = newId('p');
    await q(`INSERT INTO people (id, user_id, name, phones, emails, address, notes, tags, extras, birthday, favorite, last_viewed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())`,
      [id, u.id, p.name, JSON.stringify(p.phones), JSON.stringify(p.emails), p.address, p.notes,
        JSON.stringify(p.tags), JSON.stringify(p.extras), p.birthday, p.favorite]);
    let pos = 0;
    for (const dataUrl of (Array.isArray(raw.photos) ? raw.photos.slice(0, 10) : [])) {
      const img = b64ToBuf(dataUrl);
      if (!img) continue;
      await q('INSERT INTO photos (id, person_id, user_id, mime, bytes, position) VALUES ($1,$2,$3,$4,$5,$6)',
        [newId('ph'), id, u.id, img.mime, img.buf, pos++]);
      photos++;
    }
    added++;
  }
  res.json({ ok: true, added, skipped, photos });
}));

/* owner panel */
app.get('/api/admin/users', wrap(async (req, res) => {
  const u = await requireOwner(req, res);
  if (!u) return null;
  const rows = (await q(`SELECT u.id, u.email, u.role, u.status, u.created_at,
      (SELECT count(*) FROM people p WHERE p.user_id = u.id) AS people_count,
      (SELECT count(*) FROM photos ph WHERE ph.user_id = u.id) AS photos_count
      FROM users u ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, u.created_at DESC`, [])).rows;
  res.json({
    users: rows.map((r) => ({
      id: r.id, email: r.email, role: r.role, status: r.status,
      createdAt: r.created_at, peopleCount: Number(r.people_count), photosCount: Number(r.photos_count),
    })),
  });
}));

app.post('/api/admin/users/:id/status', wrap(async (req, res) => {
  const u = await requireOwner(req, res);
  if (!u) return null;
  const status = String(req.body.status || '');
  if (!['approved', 'pending', 'rejected', 'banned'].includes(status)) return res.status(400).json({ error: 'bad_status' });
  const target = await q('SELECT id, role FROM users WHERE id = $1', [req.params.id]);
  if (!target.rows.length) return res.status(404).json({ error: 'not_found' });
  if (target.rows[0].role === 'owner') return res.status(400).json({ error: 'owner_locked' });
  await q('UPDATE users SET status = $1 WHERE id = $2', [status, req.params.id]);
  if (status !== 'approved') await q('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
  res.json({ ok: true });
}));

app.post('/api/admin/users/:id/role', wrap(async (req, res) => {
  const u = await requireOwner(req, res);
  if (!u) return null;
  const role = String(req.body.role || '');
  if (!['user', 'owner'].includes(role)) return res.status(400).json({ error: 'bad_role' });
  const target = await q('SELECT role FROM users WHERE id = $1', [req.params.id]);
  if (!target.rows.length) return res.status(404).json({ error: 'not_found' });
  if (target.rows[0].role === 'owner' && role !== 'owner') return res.status(400).json({ error: 'owner_locked' });
  await q('UPDATE users SET role = $1, status = $2 WHERE id = $3', [role, 'approved', req.params.id]);
  res.json({ ok: true });
}));

app.delete('/api/admin/users/:id', wrap(async (req, res) => {
  const u = await requireOwner(req, res);
  if (!u) return null;
  const target = await q('SELECT role FROM users WHERE id = $1', [req.params.id]);
  if (!target.rows.length) return res.status(404).json({ error: 'not_found' });
  if (target.rows[0].role === 'owner') return res.status(400).json({ error: 'owner_locked' });
  await q('DELETE FROM photos WHERE user_id = $1', [req.params.id]);
  await q('DELETE FROM people WHERE user_id = $1', [req.params.id]);
  await q('DELETE FROM sessions WHERE user_id = $1', [req.params.id]);
  await q('DELETE FROM users WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/health', wrap(async (req, res) => {
  const r = await q('SELECT count(*) AS c FROM users');
  res.json({ ok: true, db: dbKind, users: Number(r.rows[0].c), owner: OWNER_EMAIL });
}));

app.get('/api/stats', wrap(async (req, res) => {
  const u = await requireActive(req, res);
  if (!u) return null;
  const r = await q('SELECT count(*) AS people, (SELECT count(*) FROM photos WHERE user_id = $1) AS photos FROM people WHERE user_id = $1', [u.id]);
  res.json({ people: Number(r.rows[0].people), photos: Number(r.rows[0].photos) });
}));

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

initDb().then(() => {
  app.listen(PORT, () => console.log('daftar listening on ' + PORT + ' db=' + dbKind));
}).catch((e) => {
  console.error('db init failed', e);
  process.exit(1);
});
