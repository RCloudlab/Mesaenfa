// Seguridad de acceso, en tres capas:
//  1. Telefono autorizado: solo entra un equipo que alguna vez puso la "clave del bar".
//  2. PIN de 4 numeros por persona (con hash scrypt).
//  3. Bloqueo por intentos fallidos.
const crypto = require('crypto');
const { db, getSecret, setSetting } = require('./db');

const SESSION_HOURS = 12;
const DEVICE_DAYS = 365;
const MAX_FAILS = 5;
const LOCK_MS = 60 * 1000;

const PIN_RE = /^\d{4}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;

// Detras del proxy de la nube la IP real y el https vienen en cabeceras.
const BEHIND_PROXY = !!(process.env.TRUST_PROXY || process.env.RAILWAY_ENVIRONMENT);

function clientIp(req) {
  if (BEHIND_PROXY) {
    const real = req.headers['x-real-ip'];
    if (real) return String(real).trim();
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (fwd.length) return fwd[fwd.length - 1];
  }
  return req.socket.remoteAddress || '';
}

function isHttps(req) {
  return BEHIND_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function scrypt(secret, salt) {
  return crypto.scryptSync(secret, salt, 32).toString('hex');
}

function safeEqualHex(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function safeEqualText(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function sha(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ---------- PIN ----------
function makePin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: scrypt(pin, salt) };
}

// Busca a que usuario pertenece el PIN. Son pocos usuarios, se compara contra todos.
function findByPin(pin, { includeInactive = false } = {}) {
  if (!PIN_RE.test(pin)) return null;
  const users = db.prepare('SELECT * FROM users' + (includeInactive ? '' : ' WHERE active = 1')).all();
  let found = null;
  for (const u of users) {
    if (safeEqualHex(scrypt(pin, u.pin_salt), u.pin_hash)) found = u;
  }
  return found;
}

// ---------- bloqueo por intentos (por IP) ----------
const attempts = new Map(); // ip -> { fails, until }

function lockRemaining(ip) {
  const a = attempts.get(ip);
  if (!a || !a.until) return 0;
  const left = a.until - Date.now();
  if (left <= 0) { attempts.delete(ip); return 0; }
  return Math.ceil(left / 1000);
}

function registerFail(ip) {
  const a = attempts.get(ip) || { fails: 0, until: 0 };
  a.fails += 1;
  if (a.fails >= MAX_FAILS) { a.until = Date.now() + LOCK_MS; a.fails = 0; }
  attempts.set(ip, a);
  if (attempts.size > 5000) attempts.clear(); // tope de memoria
}

function registerOk(ip) {
  attempts.delete(ip);
}

// Freno global a quien intente adivinar la clave del bar cambiando de IP:
// 20 fallos en una hora cierran el alta de telefonos 15 minutos.
// No afecta a los telefonos que ya estan autorizados.
let codeFails = [];
let codeLockedUntil = 0;

function codeLockRemaining() {
  return Math.max(0, Math.ceil((codeLockedUntil - Date.now()) / 1000));
}

function registerCodeFail() {
  const now = Date.now();
  codeFails = codeFails.filter((t) => now - t < 3600 * 1000);
  codeFails.push(now);
  if (codeFails.length >= 20) { codeLockedUntil = now + 15 * 60 * 1000; codeFails = []; }
}

// ---------- clave del bar y telefonos autorizados ----------
function deviceRequired() {
  return !!getSecret('device_hash');
}

function setDeviceCode(code) {
  const salt = crypto.randomBytes(16).toString('hex');
  setSetting('secret_device_salt', salt);
  setSetting('secret_device_hash', scrypt(code, salt));
}

function checkDeviceCode(code) {
  const hash = getSecret('device_hash');
  const salt = getSecret('device_salt');
  if (!hash || !salt || typeof code !== 'string' || !code) return false;
  return safeEqualHex(scrypt(code, salt), hash);
}

function createDevice(label) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const r = db.prepare('INSERT INTO devices(token_hash, label, created_at, last_seen) VALUES(?,?,?,?)')
    .run(sha(token), label, now, now);
  return { token, id: Number(r.lastInsertRowid) };
}

function deviceOf(req) {
  const token = readCookie(req, 'dev');
  if (!token || !TOKEN_RE.test(token)) return null;
  const d = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(sha(token));
  if (!d) return null;
  if (Date.now() - d.last_seen > 3600 * 1000) {
    db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
  }
  return d;
}

function revokeDevice(id) {
  db.prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
  db.prepare('DELETE FROM devices WHERE id = ?').run(id);
}

// ---------- sesiones ----------
function createSession(userId, deviceId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_HOURS * 3600 * 1000;
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token_hash, user_id, expires, device_id) VALUES(?,?,?,?)')
    .run(sha(token), userId, expires, deviceId ?? null);
  return token;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function sessionUser(req) {
  const token = readCookie(req, 'sid');
  if (!token || !TOKEN_RE.test(token)) return null;
  const row = db.prepare(`
    SELECT u.id, u.name, u.role, u.prep, s.device_id FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1`).get(sha(token), Date.now());
  if (!row) return null;
  if (deviceRequired()) {
    // La sesion solo vale en el telefono autorizado donde se abrio.
    const d = deviceOf(req);
    if (!d || d.id !== row.device_id) return null;
  }
  return { id: row.id, name: row.name, role: row.role, prep: !!row.prep };
}

function destroySession(req) {
  const token = readCookie(req, 'sid');
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

function destroyUserSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function cookie(req, name, token, maxAgeSeconds) {
  const base = `${name}=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? maxAgeSeconds : 0}`;
  return isHttps(req) ? base + '; Secure' : base;
}
const sessionCookie = (req, token) => cookie(req, 'sid', token, SESSION_HOURS * 3600);
const deviceCookie = (req, token) => cookie(req, 'dev', token, DEVICE_DAYS * 86400);

module.exports = {
  PIN_RE, BEHIND_PROXY, clientIp, isHttps, safeEqualText,
  makePin, findByPin, lockRemaining, registerFail, registerOk,
  codeLockRemaining, registerCodeFail,
  deviceRequired, setDeviceCode, checkDeviceCode, createDevice, deviceOf, revokeDevice,
  createSession, sessionUser, destroySession, destroyUserSessions, sessionCookie, deviceCookie,
};
