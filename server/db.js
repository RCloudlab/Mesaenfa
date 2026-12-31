// Base de datos SQLite (modulo integrado de Node, sin dependencias).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const { MENU, DEMO, CARTA_2, RENAMED_2 } = require('./menu');

// En Railway los datos viven en el volumen (RAILWAY_VOLUME_MOUNT_PATH); en local, en data/.
const DATA_DIR = process.env.BARPOS_DATA || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data');
// En Railway sin volumen el disco se borra en cada despliegue: se avisa y no se permite el alta.
const NO_VOLUME = !!process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_VOLUME_MOUNT_PATH && !process.env.BARPOS_DATA;
if (NO_VOLUME) console.error('FALTA EL VOLUMEN: los datos se borran en cada despliegue. En Railway: clic derecho en el servicio, Attach volume, ruta /data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'barpos.db'));
// WAL + synchronous FULL: aguanta apagones sin corromper ni perder ventas confirmadas.
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','mesero')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  stock INTEGER,                       -- NULL = sin control de stock
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS mesas (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  mesa_id INTEGER NOT NULL REFERENCES mesas(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  opened_by INTEGER NOT NULL REFERENCES users(id),
  opened_at INTEGER NOT NULL,
  closed_by INTEGER REFERENCES users(id),
  closed_at INTEGER,
  total_cents INTEGER,
  payment_method TEXT,
  printed_at INTEGER
);
-- Solo una cuenta abierta por mesa.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_per_mesa ON orders(mesa_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS orders_closed ON orders(closed_at);
-- Una fila por unidad vendida; guarda nombre y precio del momento.
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  added_by INTEGER NOT NULL REFERENCES users(id),
  added_at INTEGER NOT NULL,
  cancelled_by INTEGER REFERENCES users(id),
  cancelled_at INTEGER,
  uid TEXT NOT NULL UNIQUE             -- evita duplicados si el telefono reintenta
);
CREATE INDEX IF NOT EXISTS items_order ON order_items(order_id);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Telefonos autorizados para entrar (ver auth.js).
db.exec(`
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
`);

// Cada vez que se manda un pedido es una ronda de la cuenta.
db.exec(`
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  number INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  uid TEXT NOT NULL UNIQUE             -- evita duplicados si el telefono reintenta
);
CREATE INDEX IF NOT EXISTS rounds_order ON rounds(order_id);
CREATE INDEX IF NOT EXISTS rounds_at ON rounds(created_at);
`);

// Telefonos que aceptaron recibir avisos (ver push.js).
db.exec(`
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  device_id INTEGER
);
`);

// Migraciones: columnas agregadas despues de la primera version.
function addColumn(table, column, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  return true;
}
addColumn('sessions', 'device_id', 'INTEGER');
addColumn('categories', 'color', "TEXT NOT NULL DEFAULT ''");
addColumn('mesas', 'icon', "TEXT NOT NULL DEFAULT ''");
addColumn('mesas', 'shape', "TEXT NOT NULL DEFAULT 'sq'");
addColumn('mesas', 'x', 'INTEGER');
addColumn('mesas', 'y', 'INTEGER');
addColumn('mesas', 'w', 'INTEGER');
addColumn('mesas', 'h', 'INTEGER');
addColumn('users', 'prep', 'INTEGER NOT NULL DEFAULT 0');          // entra directo a la pantalla de preparacion
addColumn('products', 'station', "TEXT NOT NULL DEFAULT ''");       // barra, cocina, no; vacio = la de su categoria
addColumn('categories', 'notes', "TEXT NOT NULL DEFAULT ''");       // comentarios rapidos, separados por coma
const newStations = addColumn('categories', 'station', "TEXT NOT NULL DEFAULT 'barra'");
addColumn('order_items', 'round_id', 'INTEGER');
addColumn('order_items', 'note', "TEXT NOT NULL DEFAULT ''");
addColumn('order_items', 'station', "TEXT NOT NULL DEFAULT 'barra'");
addColumn('order_items', 'ready_at', 'INTEGER');
addColumn('order_items', 'delivered_at', 'INTEGER');
addColumn('order_items', 'delivered_by', 'INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS items_round ON order_items(round_id)');
// Antes habia un paso intermedio "por entregar"; ahora lo que esta listo ya cuenta como entregado.
db.exec('UPDATE order_items SET delivered_at = ready_at WHERE delivered_at IS NULL AND ready_at IS NOT NULL');
const newSeats = addColumn('mesas', 'seats', 'INTEGER NOT NULL DEFAULT 4');   // para cuantas personas
addColumn('orders', 'received_cents', 'INTEGER');
addColumn('orders', 'customer', "TEXT NOT NULL DEFAULT ''");         // a nombre de quien esta la cuenta
addColumn('orders', 'mesa_label', 'TEXT');                          // como se llamaba la mesa al cerrar la cuenta
addColumn('mesas', 'area', "TEXT NOT NULL DEFAULT ''");             // zona: Techo, Periqueras, Pasto...

// Plantillas del plano (ver floor.js) y pagos: una cuenta puede cobrarse con varias formas de pago.
db.exec(`
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  days TEXT NOT NULL DEFAULT '',        -- dias en que se usa, 0 = domingo; vacio = los que sobran
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  received_cents INTEGER                -- con cuanto pago, solo efectivo
);
CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);
INSERT INTO payments(order_id, method, amount_cents, received_cents)
  SELECT id, payment_method, total_cents, received_cents FROM orders o
  WHERE status = 'paid' AND payment_method IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payments WHERE order_id = o.id);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const DEFAULT_SETTINGS = {
  bar_name: 'Mi Bar',
  printer_host: '',
  printer_port: '9100',
  printer_cols: '48',
  ticket_footer: 'Gracias por su visita',
  accent: '#ff4b2b',
  ticket_header: '',
  ticket_tip: '1',
};

function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  // Las claves "secret_*" nunca salen por aqui.
  for (const r of db.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'secret_%'").all()) out[r.key] = r.value;
  return out;
}

function getSecret(key) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get('secret_' + key);
  return r ? r.value : null;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value));
}

function audit(userId, action, detail) {
  db.prepare('INSERT INTO audit_log(user_id, action, detail, at) VALUES(?,?,?,?)')
    .run(userId ?? null, action, detail || '', Date.now());
}

// Carga el menu base (menu.js) una sola vez por version de la carta. Al bar que traia el menu inventado de la
// primera version se le retira: lo que nadie edito toma el precio de la carta o se oculta
// (nada se borra, sus ventas siguen en el corte). Lo que el encargado cambio se respeta.
// Version 1: menu inventado. 2: primera carta. 3: carta completa, con botellas y shots.
function loadMenu() {
  const version = getSecret('menu');
  if (version === '3') return;
  tx(() => {
    const free = new Set();   // productos de versiones anteriores que nadie ha tocado
    if (version === '1') {
      for (const p of db.prepare('SELECT id, name, price_cents FROM products WHERE active = 1 AND stock IS NULL').all()) {
        if (DEMO[p.name] * 100 === p.price_cents) free.add(p.id);
      }
      for (const pid of free) db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(pid);
    } else if (version === '2') {
      // Salio de la carta. Solo se oculta si nadie lo cambio.
      db.prepare("UPDATE products SET active = 0 WHERE name = 'Tradicional Cristalino' AND price_cents = 14000 AND stock IS NULL").run();
      for (const [from, to] of Object.entries(RENAMED_2)) db.prepare('UPDATE products SET name = ? WHERE name = ?').run(to, from);
      // Se actualiza lo que conserva el precio de la primera carta y vuelve lo inventado que se oculto.
      for (const p of db.prepare('SELECT id, name, price_cents, active FROM products WHERE stock IS NULL').all()) {
        if ((p.active ? CARTA_2 : DEMO)[p.name] * 100 === p.price_cents) free.add(p.id);
      }
    }
    if (version) db.prepare('UPDATE categories SET sort = sort + ?').run(MENU.length);
    MENU.forEach(([name, icon, color, station, notes, prods], i) => {
      const old = db.prepare('SELECT id, notes FROM categories WHERE name = ? COLLATE NOCASE').get(name);
      const catId = old ? old.id
        : Number(db.prepare('INSERT INTO categories(name, icon, sort, color, station) VALUES(?,?,?,?,?)').run(name, icon, i, color, station).lastInsertRowid);
      db.prepare('UPDATE categories SET sort = ?, notes = ? WHERE id = ?').run(i, (old && old.notes) || notes, catId);
      for (const [pn, pi, price] of prods) {
        const cents = price * 100;
        const p = db.prepare('SELECT id FROM products WHERE name = ? COLLATE NOCASE').get(pn);
        if (!p) db.prepare('INSERT INTO products(category_id, name, icon, price_cents) VALUES(?,?,?,?)').run(catId, pn, pi, cents);
        else if (free.has(p.id)) {
          db.prepare("UPDATE products SET category_id = ?, name = ?, icon = ?, price_cents = ?, active = 1, station = '' WHERE id = ?").run(catId, pn, pi, cents, p.id);
        }
      }
    });
    setSetting('secret_menu', '3');
  });
}
loadMenu();

// Al estrenar las rondas: lo vendido antes de esa version ya se sirvio.
if (newStations) db.exec('UPDATE order_items SET ready_at = added_at, delivered_at = added_at WHERE delivered_at IS NULL');

// Plano del bar, segun el croquis del local. El mapa es un cuadrado de 100 x 100:
// [x, y, ancho, alto]. El primer lugar es la mesa larga del centro.
const PLAN = [
  [24, 28, 32, 16],
  [4, 4, 16, 16], [28, 4, 16, 16], [52, 4, 16, 16], [80, 4, 16, 16],
  [4, 28, 16, 16], [60, 28, 16, 16], [80, 28, 16, 16],
  [12, 48, 16, 16], [32, 48, 16, 16],
  [80, 48, 16, 16], [80, 72, 16, 16],
  [12, 68, 12, 12], [32, 68, 12, 12], [12, 84, 12, 12], [32, 84, 12, 12],
];

// Se aplica una sola vez: acomoda las mesas que ya existan (conservan sus cuentas)
// y crea las que falten. Despues el encargado las mueve como quiera.
function applyPlan() {
  const version = getSecret('plan');
  if (version === '2') return;
  tx(() => {
    if (version === '1') squarePlan();
    else {
      const [bar, queue] = splitBar();
      let next = Math.max(0, ...queue.map((m) => Number((m.name.match(/\d+/) || [0])[0]))) + 1;
      PLAN.forEach(([x, y, w, h], i) => {
        const m = i === 0 ? bar : queue.shift();
        if (m) {
          const name = m.name.replace(/^mesa\s+(?=\d+$)/i, '');
          db.prepare("UPDATE mesas SET name = ?, shape = 'sq', x = ?, y = ?, w = ?, h = ? WHERE id = ?").run(name, x, y, w, h, m.id);
        } else {
          db.prepare('INSERT INTO mesas(name, sort, x, y, w, h) VALUES(?,?,?,?,?,?)').run(i === 0 ? 'Barra' : String(next++), i, x, y, w, h);
        }
      });
      db.prepare('UPDATE mesas SET x = 56, y = 80, w = 16, h = 16 WHERE w IS NULL').run();
    }
    setSetting('secret_plan', '2');
  });
}

function splitBar() {
  const all = db.prepare('SELECT * FROM mesas WHERE active = 1 ORDER BY sort, id').all();
  const bar = all.find((m) => /barra/i.test(m.name));
  return [bar, all.filter((m) => m !== bar)];
}

// Paso del mapa anterior (100 x 140 y formas fijas) al cuadrado. Si las mesas siguen
// donde venian, toman el plano nuevo; si ya las movieron, se respeta su acomodo.
function squarePlan() {
  const OLD = [[26, 44], [5, 8], [29, 9], [52, 10], [78, 12], [6, 47], [59, 47], [79, 43], [15, 71], [37, 71],
    [78, 75], [79, 98], [15, 101], [33, 100], [16, 119], [33, 118]];
  const SIZE = { sq: [18, 20, 16, 16], round: [18, 20, 16, 16], wide: [32, 20, 32, 16], tall: [18, 42, 16, 32], small: [13, 13, 12, 12] };
  const set = db.prepare('UPDATE mesas SET shape = ?, x = ?, y = ?, w = ?, h = ? WHERE id = ?');
  const [bar, rest] = splitBar();
  const list = [bar, ...rest];
  const same = !!bar && list.length === OLD.length
    && list.every((m, i) => Math.abs(m.x - OLD[i][0]) <= 6 && Math.abs(m.y - OLD[i][1]) <= 6);
  const fit = (center, size) => Math.min(100 - size, Math.max(0, Math.round((center - size / 2) / 2) * 2));
  for (const m of db.prepare('SELECT * FROM mesas').all()) {
    const i = list.findIndex((t) => t && t.id === m.id);
    const [ow, oh, w, h] = SIZE[m.shape] || SIZE.sq;
    if (same && i >= 0) set.run('sq', ...PLAN[i], m.id);
    else set.run(m.shape === 'round' ? 'round' : 'sq', fit(m.x + ow / 2, w), fit((m.y + oh / 2) / 1.4, h), w, h, m.id);
  }
}
applyPlan();
if (newSeats) db.exec('UPDATE mesas SET seats = CASE WHEN max(w, h) >= 28 THEN 8 WHEN max(w, h) < 14 THEN 2 ELSE 4 END');

// Categorias sin color (bases anteriores).
const CAT_COLORS = ['#ffb020', '#ff5d8f', '#b98bff', '#4cc9f0', '#ff8a3d', '#7bd88f'];
db.prepare("SELECT id FROM categories WHERE color = '' ORDER BY sort, id").all().forEach((c, i) => {
  db.prepare('UPDATE categories SET color = ? WHERE id = ?').run(CAT_COLORS[i % CAT_COLORS.length], c.id);
});

module.exports = { db, tx, getSettings, setSetting, getSecret, audit, DATA_DIR, NO_VOLUME };
