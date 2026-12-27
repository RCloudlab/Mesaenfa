// API del punto de venta. Todo el dinero se maneja en centavos (enteros).
const { db, tx, getSettings, setSetting, getSecret, audit, NO_VOLUME } = require('./db');
const auth = require('./auth');
const printer = require('./printer');
const push = require('./push');

const UNDO_MS = 3 * 60 * 1000;      // el mesero puede quitar lo que el mismo agrego en este lapso
const DAY_CUT_HOUR = 6;             // el "dia" del bar termina a las 6 am
const METHODS = ['Efectivo', 'Tarjeta', 'Transferencia'];
const PREP_MS = 18 * 60 * 60 * 1000; // lo no entregado deja de salir en preparacion despues de esto
const STATIONS = ['barra', 'cocina', 'no'];
const MAP = 100;                    // el mapa es un cuadrado de 100 x 100, igual que en public/app.js
const SETUP_CODE = process.env.SETUP_CODE || '';

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// ---------- validacion ----------
function text(v, max, label) {
  const s = String(v ?? '').trim();
  if (!s) throw new HttpError(400, `Falta ${label}`);
  if (s.length > max) throw new HttpError(400, `${label} es demasiado largo`);
  return s;
}
function optText(v, max) {
  return String(v ?? '').trim().slice(0, max);
}
function id(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Dato invalido');
  return n;
}
function pesosToCents(v) {
  const n = Math.round(Number(v) * 100);
  if (!Number.isFinite(n) || n < 0 || n > 100000000) throw new HttpError(400, 'Precio invalido');
  return n;
}
function color(v) {
  const s = String(v ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : '';
}
function barCode(v) {
  const s = String(v ?? '');
  if (s.length < 8 || s.length > 64) throw new HttpError(400, 'La clave del bar debe tener al menos 8 caracteres');
  return s;
}
function deviceLabel(c) {
  const given = optText(c.body.device_label, 30);
  if (given) return given;
  const ua = String(c.req.headers['user-agent'] || '');
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'Computadora';
}
// Tamaño y posicion de una mesa o zona, siempre dentro del mapa.
function box(b, min) {
  const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  const w = num(b.w, min, MAP);
  const h = num(b.h, min, MAP);
  return { x: num(b.x, 0, MAP - w), y: num(b.y, 0, MAP - h), w, h };
}
// Zonas del plano que no son mesas (entrada, baños, paredes...).
function zones() {
  try { return JSON.parse(getSecret('zones') || '[]'); } catch (e) { return []; }
}
function pin(v) {
  const s = String(v ?? '');
  if (!auth.PIN_RE.test(s)) throw new HttpError(400, 'El PIN debe ser de 4 numeros');
  return s;
}

// ---------- tiempo real (SSE) ----------
const clients = new Map();   // conexion -> { user, device }
function broadcast() {
  for (const res of clients.keys()) res.write('data: change\n\n');
}
// Aviso para una persona: a sus pantallas abiertas y a sus telefonos, menos al que lo provoco.
function notify(userId, exceptDevice, message) {
  for (const [res, who] of clients) {
    if (who.user === userId && (exceptDevice == null || who.device !== exceptDevice)) res.write(`event: aviso\ndata: ${JSON.stringify(message)}\n\n`);
  }
  push.send(userId, exceptDevice, message);
}
function sse(req, res) {
  const me = auth.sessionUser(req);
  if (!me) { res.writeHead(401); res.end(); return; }
  const dev = auth.deviceOf(req);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  clients.set(res, { user: me.id, device: dev ? dev.id : null });
  req.on('close', () => clients.delete(res));
}
setInterval(() => { for (const res of clients.keys()) res.write(': ping\n\n'); }, 25000).unref();

// ---------- consultas compartidas ----------
function orderView(orderId) {
  const o = db.prepare(`
    SELECT o.id, o.mesa_id, o.status, o.opened_at, o.closed_at, o.payment_method, o.received_cents,
           m.name AS mesa_name, u.name AS opened_name
    FROM orders o JOIN mesas m ON m.id = o.mesa_id JOIN users u ON u.id = o.opened_by
    WHERE o.id = ?`).get(orderId);
  if (!o) return null;
  o.lines = db.prepare(`
    SELECT product_id, name, price_cents, COUNT(*) AS qty, SUM(price_cents) AS amount_cents
    FROM order_items WHERE order_id = ? AND cancelled_at IS NULL
    GROUP BY product_id, name, price_cents ORDER BY MIN(id)`).all(orderId);
  o.total_cents = o.lines.reduce((s, l) => s + l.amount_cents, 0);
  o.rounds = db.prepare(`SELECT r.id, r.number, r.created_at, u.name AS by_name FROM rounds r JOIN users u ON u.id = r.created_by
    WHERE r.order_id = ? ORDER BY r.id`).all(orderId);
  const items = db.prepare(`SELECT id, round_id, product_id, name, note, station, ready_at, delivered_at
    FROM order_items WHERE order_id = ? AND cancelled_at IS NULL ORDER BY id`).all(orderId);
  for (const r of o.rounds) r.items = items.filter((i) => i.round_id === r.id);
  o.rounds = o.rounds.filter((r) => r.items.length);
  return o;
}

function openOrderOf(mesaId) {
  const row = db.prepare("SELECT id FROM orders WHERE mesa_id = ? AND status = 'open'").get(mesaId);
  return row ? orderView(row.id) : null;
}

function getOpenOrder(orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) throw new HttpError(404, 'La cuenta no existe');
  if (o.status !== 'open') throw new HttpError(409, 'La cuenta ya esta cerrada');
  return o;
}

function restoreStock(productId, n) {
  db.prepare('UPDATE products SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL').run(n, productId);
}

// Permite una accion restringida si quien la pide es admin o trae el PIN de un admin.
function authorizer(c) {
  if (c.me.role === 'admin') return c.me;
  if (c.body.admin_pin == null) return null;
  const left = auth.lockRemaining(c.lockKey);
  if (left) throw new HttpError(429, `Demasiados intentos. Espera ${left} s`);
  const u = auth.findByPin(String(c.body.admin_pin));
  if (!u || u.role !== 'admin') {
    auth.registerFail(c.lockKey);
    throw new HttpError(403, 'PIN de encargado incorrecto', { need_admin: true });
  }
  auth.registerOk(c.lockKey);
  return u;
}

function userCount() {
  return db.prepare('SELECT COUNT(*) n FROM users').get().n;
}

// ---------- rutas ----------
const routes = [];
function route(method, path, role, handler) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '(\\d+)'; }) + '$');
  routes.push({ method, re, keys, role, handler });
}

// Estado inicial: ¿hay que configurar?, ¿quien soy?
route('GET', '/api/state', null, (c) => {
  const s = getSettings();
  return {
    setup: userCount() === 0,
    needs_setup_code: !!SETUP_CODE,
    no_volume: NO_VOLUME,
    device: !auth.deviceRequired() || !!c.device,
    me: c.me,
    bar_name: s.bar_name,
    accent: s.accent,
  };
});

// Primera vez: crea al encargado. Solo funciona mientras no exista ningun usuario.
route('POST', '/api/setup', null, (c) => {
  const left = auth.lockRemaining(c.ip);
  if (left) throw new HttpError(429, `Demasiados intentos. Espera ${left} s`);
  if (NO_VOLUME) throw new HttpError(503, 'Falta agregar el Volume en Railway: sin él se borraría todo');
  // En la nube cualquiera puede abrir la direccion: el alta exige el codigo SETUP_CODE del servidor.
  if (auth.BEHIND_PROXY && !SETUP_CODE) throw new HttpError(403, 'Falta definir SETUP_CODE en el servidor');
  if (SETUP_CODE && !auth.safeEqualText(c.body.setup_code ?? '', SETUP_CODE)) {
    auth.registerFail(c.ip);
    throw new HttpError(403, 'Código de instalación incorrecto');
  }
  const name = text(c.body.name, 30, 'el nombre');
  const p = pin(c.body.pin);
  const code = barCode(c.body.bar_code);
  const userId = tx(() => {
    if (userCount() > 0) throw new HttpError(403, 'El sistema ya esta configurado');
    const { salt, hash } = auth.makePin(p);
    const r = db.prepare("INSERT INTO users(name, role, pin_hash, pin_salt) VALUES(?, 'admin', ?, ?)").run(name, hash, salt);
    return Number(r.lastInsertRowid);
  });
  if (c.body.bar_name) setSetting('bar_name', optText(c.body.bar_name, 40));
  auth.setDeviceCode(code);
  const dev = auth.createDevice(deviceLabel(c));
  audit(userId, 'configuracion', 'Alta inicial del encargado');
  c.addCookie(auth.deviceCookie(c.req, dev.token));
  c.addCookie(auth.sessionCookie(c.req, auth.createSession(userId, dev.id)));
  return { me: { id: userId, name, role: 'admin' }, bar_name: getSettings().bar_name };
});

// Autorizar este telefono con la clave del bar (una sola vez por equipo).
route('POST', '/api/device', null, (c) => {
  const left = auth.lockRemaining(c.ip) || auth.codeLockRemaining();
  if (left) throw new HttpError(429, `Demasiados intentos. Espera ${left} s`);
  if (!auth.checkDeviceCode(String(c.body.code ?? ''))) {
    auth.registerFail(c.ip);
    auth.registerCodeFail();
    audit(null, 'clave_incorrecta', 'Intento de autorizar un teléfono');
    throw new HttpError(403, 'Clave incorrecta');
  }
  auth.registerOk(c.ip);
  const label = deviceLabel(c);
  const dev = auth.createDevice(label);
  audit(null, 'telefono_autorizado', label);
  c.addCookie(auth.deviceCookie(c.req, dev.token));
  return { ok: true };
});

route('POST', '/api/login', null, (c) => {
  if (auth.deviceRequired() && !c.device) throw new HttpError(403, 'Teléfono no autorizado', { need_device: true });
  const left = auth.lockRemaining(c.lockKey);
  if (left) throw new HttpError(429, `Demasiados intentos. Espera ${left} s`);
  const u = auth.findByPin(String(c.body.pin ?? ''));
  if (!u) {
    auth.registerFail(c.lockKey);
    throw new HttpError(403, 'PIN incorrecto');
  }
  auth.registerOk(c.lockKey);
  c.addCookie(auth.sessionCookie(c.req, auth.createSession(u.id, c.device ? c.device.id : null)));
  return { me: { id: u.id, name: u.name, role: u.role, prep: !!u.prep } };
});

route('POST', '/api/logout', null, (c) => {
  push.forgetDevice(c.device && c.device.id);
  auth.destroySession(c.req);
  c.addCookie(auth.sessionCookie(c.req, null));
  return { ok: true };
});

route('GET', '/api/catalog', 'any', () => ({
  categories: db.prepare('SELECT id, name, icon, color, notes FROM categories WHERE active = 1 ORDER BY sort, id').all(),
  products: db.prepare(`
    SELECT p.id, p.category_id, p.name, p.icon, p.price_cents, p.stock,
      (SELECT COUNT(*) FROM order_items i WHERE i.product_id = p.id AND i.cancelled_at IS NULL AND i.added_at > ?) AS sold
    FROM products p JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND c.active = 1 ORDER BY p.name`).all(Date.now() - 30 * 86400 * 1000),
}));

route('GET', '/api/mesas', 'any', () => ({
  mesas: db.prepare(`
    SELECT m.id, m.name, m.icon, m.shape, m.x, m.y, m.w, m.h, m.seats, o.id AS order_id, o.opened_at,
      (SELECT COALESCE(SUM(price_cents), 0) FROM order_items WHERE order_id = o.id AND cancelled_at IS NULL) AS total_cents,
      (SELECT COUNT(*) FROM order_items WHERE order_id = o.id AND cancelled_at IS NULL AND delivered_at IS NULL) AS todo
    FROM mesas m LEFT JOIN orders o ON o.mesa_id = m.id AND o.status = 'open'
    WHERE m.active = 1 ORDER BY m.sort, m.id`).all(),
  zones: zones(),
  prep: prepRounds().length,
}));

route('GET', '/api/mesas/:id/order', 'any', (c) => {
  const mesa = db.prepare('SELECT id, name, icon FROM mesas WHERE id = ? AND active = 1').get(c.params.id);
  if (!mesa) throw new HttpError(404, 'La mesa no existe');
  return { mesa, order: openOrderOf(mesa.id) };
});

// Manda un pedido: abre la cuenta si no hay y guarda todo junto como una ronda.
function addRound(c, uid, list) {
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'El pedido esta vacio');
  if (list.length > 200) throw new HttpError(400, 'Son demasiados productos en un solo pedido');
  const order = tx(() => {
    const mesa = db.prepare('SELECT id FROM mesas WHERE id = ? AND active = 1').get(c.params.id);
    if (!mesa) throw new HttpError(404, 'La mesa no existe');
    const dup = db.prepare('SELECT order_id FROM rounds WHERE uid = ?').get(uid)
      || db.prepare('SELECT order_id FROM order_items WHERE uid = ?').get(text(list[0].uid, 64, 'el identificador'));
    if (dup) return orderView(dup.order_id); // reintento del telefono: ya estaba guardado
    const now = Date.now();
    let o = db.prepare("SELECT id FROM orders WHERE mesa_id = ? AND status = 'open'").get(mesa.id);
    if (!o) o = { id: Number(db.prepare('INSERT INTO orders(mesa_id, opened_by, opened_at) VALUES(?,?,?)').run(mesa.id, c.me.id, now).lastInsertRowid) };
    const number = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM rounds WHERE order_id = ?').get(o.id).n;
    const roundId = Number(db.prepare('INSERT INTO rounds(order_id, number, created_by, created_at, uid) VALUES(?,?,?,?,?)').run(o.id, number, c.me.id, now, uid).lastInsertRowid);
    const product = db.prepare(`SELECT p.*, CASE WHEN p.station = '' THEN c.station ELSE p.station END AS place
      FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?`);
    const insert = db.prepare(`INSERT INTO order_items(order_id, round_id, product_id, name, price_cents, note, station, added_by, added_at, uid, ready_at, delivered_at, delivered_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const it of list) {
      const p = product.get(id(it && it.product_id));
      if (!p || !p.active) throw new HttpError(404, `${p ? p.name : 'Un producto'} ya no esta disponible`);
      // Lo que no se prepara (cover, descorche) nace entregado.
      const done = p.place === 'no' ? now : null;
      insert.run(o.id, roundId, p.id, p.name, p.price_cents, optText(it.note, 160), p.place, c.me.id, now, text(it.uid, 64, 'el identificador'), done, done, done && c.me.id);
      // Stock libre: se descuenta si el producto lo lleva, pero nunca bloquea la venta.
      db.prepare('UPDATE products SET stock = stock - 1 WHERE id = ? AND stock IS NOT NULL').run(p.id);
    }
    return orderView(o.id);
  });
  broadcast();
  return { order };
}
route('POST', '/api/mesas/:id/rounds', 'any', (c) => addRound(c, text(c.body.uid, 64, 'el identificador'), c.body.items));
// Version anterior de la pantalla: un producto a la vez.
route('POST', '/api/mesas/:id/items', 'any', (c) => addRound(c, text(c.body.uid, 64, 'el identificador'), [c.body]));

// ---------- preparacion ----------
// Rondas con algo por preparar, de la mas vieja a la mas nueva. Incluye mesas que ya pagaron.
function prepRounds() {
  const items = db.prepare(`
    SELECT i.id, i.round_id, i.name, i.note, i.station, i.cancelled_at, p.icon,
           r.number, r.created_at, u.name AS by_name, m.name AS mesa_name, o.status
    FROM rounds r JOIN order_items i ON i.round_id = r.id JOIN orders o ON o.id = r.order_id
    JOIN mesas m ON m.id = o.mesa_id JOIN users u ON u.id = r.created_by JOIN products p ON p.id = i.product_id
    WHERE r.created_at > ? AND i.delivered_at IS NULL AND o.status <> 'cancelled' ORDER BY r.id, i.id`).all(Date.now() - PREP_MS);
  const rounds = new Map();
  for (const i of items) {
    if (!rounds.has(i.round_id)) {
      rounds.set(i.round_id, { id: i.round_id, number: i.number, created_at: i.created_at, by_name: i.by_name, mesa_name: i.mesa_name, paid: i.status === 'paid', items: [] });
    }
    rounds.get(i.round_id).items.push({
      id: i.id, name: i.name, note: i.note, station: i.station, icon: i.icon, cancelled: !!i.cancelled_at,
    });
  }
  return [...rounds.values()].filter((r) => r.items.some((i) => !i.cancelled));
}
route('GET', '/api/prep', 'any', () => ({ rounds: prepRounds() }));

// Marca productos como listos: con eso quedan entregados y se le avisa a quien los pidio.
// "pending" los regresa a preparacion (para deshacer).
route('POST', '/api/prep/mark', 'any', (c) => {
  const ids = Array.isArray(c.body.items) ? c.body.items.slice(0, 300).map(id) : [];
  const state = String(c.body.state);
  if (!ids.length || !['done', 'pending', 'ready', 'delivered'].includes(state)) throw new HttpError(400, 'Dato invalido');
  const back = state === 'pending';
  const now = Date.now();
  const changed = [];
  tx(() => {
    const done = db.prepare('UPDATE order_items SET ready_at = ?, delivered_at = ?, delivered_by = ? WHERE id = ? AND cancelled_at IS NULL AND delivered_at IS NULL');
    const undo = db.prepare('UPDATE order_items SET ready_at = NULL, delivered_at = NULL, delivered_by = NULL WHERE id = ? AND cancelled_at IS NULL AND delivered_at IS NOT NULL');
    for (const i of ids) if ((back ? undo.run(i) : done.run(now, now, c.me.id, i)).changes) changed.push(i);
  });
  if (changed.length) {
    broadcast();
    for (const i of changed) queueNotice(i, back, c.device ? c.device.id : null);
  }
  return { ok: true, changed };
});

// Los avisos esperan un momento: junta en uno solo lo que se marca seguido de la misma ronda
// y no alcanza a salir si se toca Deshacer.
const NOTICE_MS = 5500;
const notices = new Map();   // ronda -> { items, device, timer }
function queueNotice(itemId, back, device) {
  const row = db.prepare('SELECT round_id FROM order_items WHERE id = ?').get(itemId);
  if (!row || !row.round_id) return;
  const n = notices.get(row.round_id) || { items: new Set() };
  notices.set(row.round_id, n);
  if (back) n.items.delete(itemId); else n.items.add(itemId);
  n.device = device;
  clearTimeout(n.timer);
  n.timer = setTimeout(() => { notices.delete(row.round_id); sendNotice(row.round_id, n); }, NOTICE_MS);
}
function sendNotice(roundId, n) {
  if (!n.items.size) return;
  const r = db.prepare(`SELECT r.created_by, r.number, m.id AS mesa_id, m.name FROM rounds r
    JOIN orders o ON o.id = r.order_id JOIN mesas m ON m.id = o.mesa_id WHERE r.id = ?`).get(roundId);
  const items = db.prepare('SELECT id, name, note, delivered_at FROM order_items WHERE round_id = ? AND cancelled_at IS NULL ORDER BY id').all(roundId);
  const count = new Map();
  for (const i of items) {
    if (!n.items.has(i.id) || !i.delivered_at) continue;
    const label = i.name + (i.note ? ` (${i.note})` : '');
    count.set(label, (count.get(label) || 0) + 1);
  }
  if (!count.size) return;
  const left = items.filter((i) => !i.delivered_at).length;
  const mesa = /^\d+$/.test(r.name) ? 'Mesa ' + r.name : r.name;
  notify(r.created_by, n.device, {
    round: roundId,
    mesa: r.mesa_id,
    title: `${mesa}: ${left ? 'sale una parte' : 'ya está listo'}`,
    body: [...count].map(([label, qty]) => `${qty} ${label}`).join(', ').slice(0, 600) + (left ? `. Faltan ${left}` : ''),
  });
}

route('GET', '/api/push', 'any', () => ({ key: push.publicKey() }));
route('POST', '/api/push', 'any', (c) => {
  const k = c.body.keys && typeof c.body.keys === 'object' ? c.body.keys : {};
  const ok = push.subscribe({ endpoint: String(c.body.endpoint ?? ''), p256dh: String(k.p256dh ?? ''), auth: String(k.auth ?? '') }, c.me.id, c.device ? c.device.id : null);
  if (!ok) throw new HttpError(400, 'Este teléfono no acepta avisos');
  return { ok: true };
});

// Quitar una unidad. El mesero solo puede quitar lo que el mismo acaba de agregar;
// despues de eso hace falta el encargado. Nada se borra: queda marcado y registrado.
route('POST', '/api/orders/:id/remove', 'any', (c) => {
  const productId = id(c.body.product_id);
  const price = Number(c.body.price_cents);
  const admin = authorizer(c);
  const order = tx(() => {
    const o = getOpenOrder(c.params.id);
    const item = db.prepare(`
      SELECT * FROM order_items
      WHERE order_id = ? AND product_id = ? AND price_cents = ? AND cancelled_at IS NULL
      ORDER BY delivered_at IS NOT NULL, id DESC LIMIT 1`).get(o.id, productId, price);
    if (!item) throw new HttpError(404, 'Ese producto ya no esta en la cuenta');
    const own = item.added_by === c.me.id && Date.now() - item.added_at < UNDO_MS;
    if (!admin && !own) throw new HttpError(403, 'Pide al encargado que lo quite', { need_admin: true });
    const by = admin ? admin.id : c.me.id;
    db.prepare('UPDATE order_items SET cancelled_at = ?, cancelled_by = ? WHERE id = ?').run(Date.now(), by, item.id);
    restoreStock(item.product_id, 1);
    const mesa = db.prepare('SELECT name FROM mesas WHERE id = ?').get(o.mesa_id);
    audit(by, 'quitar_producto', `${item.name} $${(item.price_cents / 100).toFixed(2)} de ${mesa.name}` +
      (by !== c.me.id ? ` (pidio ${c.me.name})` : ''));
    const left = db.prepare('SELECT COUNT(*) n FROM order_items WHERE order_id = ? AND cancelled_at IS NULL').get(o.id).n;
    if (left === 0) {
      // Cuenta vacia: se cierra para liberar la mesa.
      db.prepare("UPDATE orders SET status = 'cancelled', closed_at = ?, closed_by = ?, total_cents = 0 WHERE id = ?")
        .run(Date.now(), by, o.id);
      return null;
    }
    return orderView(o.id);
  });
  broadcast();
  return { order };
});

route('POST', '/api/orders/:id/pay', 'any', (c) => {
  const method = String(c.body.method ?? '');
  if (!METHODS.includes(method)) throw new HttpError(400, 'Forma de pago invalida');
  const received = method === 'Efectivo' && c.body.received_cents != null ? Number(c.body.received_cents) : null;
  const order = tx(() => {
    const o = getOpenOrder(c.params.id);
    const view = orderView(o.id);
    if (view.lines.length === 0) throw new HttpError(409, 'La cuenta esta vacia');
    // Si otro telefono agrego algo mientras se cobraba, no se cierra con un total viejo.
    if (c.body.total_cents != null && Number(c.body.total_cents) !== view.total_cents) {
      throw new HttpError(409, 'La cuenta cambió, revisa el total');
    }
    if (received !== null && (!Number.isInteger(received) || received < view.total_cents || received > 100000000)) {
      throw new HttpError(400, 'Lo recibido no alcanza');
    }
    db.prepare("UPDATE orders SET status = 'paid', closed_at = ?, closed_by = ?, total_cents = ?, payment_method = ?, received_cents = ? WHERE id = ?")
      .run(Date.now(), c.me.id, view.total_cents, method, received, o.id);
    audit(c.me.id, 'cobrar', `${view.mesa_name} $${(view.total_cents / 100).toFixed(2)} ${method}`);
    return orderView(o.id);
  });
  broadcast();
  return { order };
});

// Cancelar la cuenta completa: solo encargado (o con su PIN).
route('POST', '/api/orders/:id/cancel', 'any', (c) => {
  const admin = authorizer(c);
  if (!admin) throw new HttpError(403, 'Pide al encargado que la cancele', { need_admin: true });
  tx(() => {
    const o = getOpenOrder(c.params.id);
    const view = orderView(o.id);
    const now = Date.now();
    const items = db.prepare('SELECT product_id FROM order_items WHERE order_id = ? AND cancelled_at IS NULL').all(o.id);
    for (const it of items) restoreStock(it.product_id, 1);
    db.prepare('UPDATE order_items SET cancelled_at = ?, cancelled_by = ? WHERE order_id = ? AND cancelled_at IS NULL')
      .run(now, admin.id, o.id);
    db.prepare("UPDATE orders SET status = 'cancelled', closed_at = ?, closed_by = ?, total_cents = 0 WHERE id = ?")
      .run(now, admin.id, o.id);
    audit(admin.id, 'cancelar_cuenta', `${view.mesa_name} $${(view.total_cents / 100).toFixed(2)}` +
      (admin.id !== c.me.id ? ` (pidio ${c.me.name})` : ''));
  });
  broadcast();
  return { ok: true };
});

route('POST', '/api/orders/:id/print', 'any', async (c) => {
  const view = orderView(c.params.id);
  if (!view || view.status === 'cancelled') throw new HttpError(404, 'La cuenta no existe');
  if (view.lines.length === 0) throw new HttpError(409, 'La cuenta esta vacia');
  const settings = getSettings();
  const result = await printer.print(printer.ticketCuenta(view, settings), settings);
  if (result.printed) db.prepare('UPDATE orders SET printed_at = ? WHERE id = ?').run(Date.now(), view.id);
  return result;
});

// ---------- administracion (solo encargado) ----------
route('GET', '/api/admin/data', 'admin', (c) => ({
  devices: db.prepare('SELECT id, label, created_at, last_seen FROM devices ORDER BY last_seen DESC').all()
    .map((d) => ({ ...d, current: !!c.device && c.device.id === d.id })),
  categories: db.prepare('SELECT * FROM categories ORDER BY sort, id').all(),
  products: db.prepare('SELECT * FROM products ORDER BY name').all(),
  users: db.prepare('SELECT id, name, role, prep, active FROM users ORDER BY id').all(),
  settings: getSettings(),
}));

route('POST', '/api/admin/products', 'admin', (c) => {
  const b = c.body;
  const name = text(b.name, 40, 'el nombre');
  const icon = optText(b.icon, 8);
  const categoryId = id(b.category_id);
  const price = pesosToCents(b.price);
  const active = b.active === false ? 0 : 1;
  const station = STATIONS.includes(b.station) ? b.station : '';
  let stock = null;
  if (b.stock !== null && b.stock !== undefined && String(b.stock).trim() !== '') {
    stock = Number(b.stock);
    if (!Number.isInteger(stock) || Math.abs(stock) > 1000000) throw new HttpError(400, 'Stock invalido');
  }
  if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId)) throw new HttpError(400, 'Categoria invalida');
  if (b.id) {
    const old = db.prepare('SELECT * FROM products WHERE id = ?').get(id(b.id));
    if (!old) throw new HttpError(404, 'El producto no existe');
    db.prepare('UPDATE products SET name=?, icon=?, category_id=?, price_cents=?, stock=?, active=?, station=? WHERE id=?')
      .run(name, icon, categoryId, price, stock, active, b.station === undefined ? old.station : station, old.id);
    if (old.price_cents !== price) {
      audit(c.me.id, 'cambio_precio', `${name}: $${(old.price_cents / 100).toFixed(2)} -> $${(price / 100).toFixed(2)}`);
    }
    if (old.stock !== stock) audit(c.me.id, 'cambio_stock', `${name}: ${old.stock ?? 'libre'} -> ${stock ?? 'libre'}`);
    if (old.active !== active) audit(c.me.id, active ? 'activar_producto' : 'ocultar_producto', name);
  } else {
    db.prepare('INSERT INTO products(name, icon, category_id, price_cents, stock, active, station) VALUES(?,?,?,?,?,?,?)')
      .run(name, icon, categoryId, price, stock, active, station);
    audit(c.me.id, 'nuevo_producto', `${name} $${(price / 100).toFixed(2)}`);
  }
  broadcast();
  return { ok: true };
});

route('POST', '/api/admin/categories', 'admin', (c) => {
  const b = c.body;
  const name = text(b.name, 30, 'el nombre');
  const icon = optText(b.icon, 8);
  const sort = Number.isInteger(Number(b.sort)) ? Number(b.sort) : 0;
  const active = b.active === false ? 0 : 1;
  const col = color(b.color);
  const station = STATIONS.includes(b.station) ? b.station : 'barra';
  const notes = String(b.notes ?? '').split(',').map((n) => n.trim().slice(0, 24)).filter(Boolean).slice(0, 16).join(', ');
  if (b.id) {
    db.prepare('UPDATE categories SET name=?, icon=?, sort=?, active=?, color=?, station=?, notes=? WHERE id=?').run(name, icon, sort, active, col, station, notes, id(b.id));
  } else {
    db.prepare('INSERT INTO categories(name, icon, sort, active, color, station, notes) VALUES(?,?,?,?,?,?,?)').run(name, icon, sort, active, col, station, notes);
  }
  broadcast();
  return { ok: true };
});

// Guarda el plano completo de una vez: o queda todo, o no cambia nada.
// Una mesa quitada solo se desactiva: sus ventas siguen en el corte.
route('POST', '/api/admin/floor', 'admin', (c) => {
  const list = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter((x) => x && typeof x === 'object') : []);
  const mesas = list(c.body.mesas, 300);
  const drawn = list(c.body.zones, 60).map((z) => ({ name: optText(z.name, 14), ...box(z, 2) }));
  tx(() => {
    for (const m of mesas) {
      if (m.active === false) {
        const mesaId = id(m.id);
        const old = db.prepare('SELECT name FROM mesas WHERE id = ?').get(mesaId);
        if (!old) continue;
        if (db.prepare("SELECT id FROM orders WHERE mesa_id = ? AND status = 'open'").get(mesaId)) {
          throw new HttpError(409, `${old.name} tiene una cuenta abierta`);
        }
        db.prepare('UPDATE mesas SET active = 0 WHERE id = ?').run(mesaId);
        audit(c.me.id, 'quitar_mesa', old.name);
        continue;
      }
      const name = text(m.name, 12, 'el nombre de una mesa');
      const icon = optText(m.icon, 8);
      const shape = m.shape === 'round' ? 'round' : 'sq';
      const b = box(m, 10);
      const seats = m.seats == null ? null : Math.min(40, Math.max(0, Math.round(Number(m.seats) || 0)));
      if (m.id) {
        db.prepare('UPDATE mesas SET name=?, icon=?, shape=?, x=?, y=?, w=?, h=?, seats=COALESCE(?, seats) WHERE id=?').run(name, icon, shape, b.x, b.y, b.w, b.h, seats, id(m.id));
      } else {
        db.prepare('INSERT INTO mesas(name, icon, shape, x, y, w, h, seats) VALUES(?,?,?,?,?,?,?,?)').run(name, icon, shape, b.x, b.y, b.w, b.h, seats ?? 4);
      }
    }
    const dup = db.prepare('SELECT name FROM mesas WHERE active = 1 GROUP BY lower(name) HAVING COUNT(*) > 1').get();
    if (dup) throw new HttpError(409, `Hay dos mesas con el nombre ${dup.name}`);
    setSetting('secret_zones', JSON.stringify(drawn));
  });
  broadcast();
  return { ok: true };
});

route('POST', '/api/admin/users', 'admin', (c) => {
  const b = c.body;
  const name = text(b.name, 30, 'el nombre');
  const role = b.role === 'admin' ? 'admin' : 'mesero';
  const prep = b.role === 'prep' ? 1 : 0;
  const active = b.active === false ? 0 : 1;
  const newPin = b.pin ? pin(b.pin) : null;
  tx(() => {
    const userId = b.id ? id(b.id) : null;
    if (newPin) {
      const owner = auth.findByPin(newPin, { includeInactive: true });
      if (owner && owner.id !== userId) throw new HttpError(409, 'Ese PIN ya lo usa otra persona');
    }
    if (userId) {
      const old = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      if (!old) throw new HttpError(404, 'El usuario no existe');
      const losesAdmin = old.role === 'admin' && old.active && (role !== 'admin' || !active);
      if (losesAdmin) {
        const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;
        if (admins <= 1) throw new HttpError(409, 'Debe quedar al menos un encargado activo');
      }
      db.prepare('UPDATE users SET name=?, role=?, prep=?, active=? WHERE id=?').run(name, role, prep, active, userId);
      if (newPin) {
        const { salt, hash } = auth.makePin(newPin);
        db.prepare('UPDATE users SET pin_hash=?, pin_salt=? WHERE id=?').run(hash, salt, userId);
      }
      // Si cambio PIN, rol o se desactivo, se cierran sus sesiones abiertas.
      if (newPin || old.role !== role || !active) {
        if (userId !== c.me.id) auth.destroyUserSessions(userId);
      }
      audit(c.me.id, 'editar_usuario', `${name} (${role}${active ? '' : ', inactivo'}${newPin ? ', PIN nuevo' : ''})`);
    } else {
      if (!newPin) throw new HttpError(400, 'Falta el PIN');
      const { salt, hash } = auth.makePin(newPin);
      db.prepare('INSERT INTO users(name, role, prep, pin_hash, pin_salt, active) VALUES(?,?,?,?,?,?)').run(name, role, prep, hash, salt, active);
      audit(c.me.id, 'nuevo_usuario', `${name} (${role})`);
    }
  });
  return { ok: true };
});

route('POST', '/api/admin/settings', 'admin', (c) => {
  const b = c.body;
  setSetting('bar_name', text(b.bar_name, 40, 'el nombre del bar'));
  const host = optText(b.printer_host, 60);
  if (host && !/^[a-zA-Z0-9.\-]+$/.test(host)) throw new HttpError(400, 'Direccion de impresora invalida');
  setSetting('printer_host', host);
  const port = Number(b.printer_port) || 9100;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Puerto invalido');
  setSetting('printer_port', port);
  setSetting('printer_cols', Number(b.printer_cols) === 32 ? 32 : 48);
  setSetting('ticket_header', optText(b.ticket_header, 90));
  setSetting('ticket_footer', optText(b.ticket_footer, 60));
  setSetting('ticket_tip', b.ticket_tip ? '1' : '0');
  if (color(b.accent)) setSetting('accent', color(b.accent));
  if (b.bar_code) {
    auth.setDeviceCode(barCode(b.bar_code));
    audit(c.me.id, 'clave_del_bar', 'Se cambió la clave del bar');
  }
  audit(c.me.id, 'ajustes', 'Cambio de ajustes');
  broadcast();
  return { ok: true };
});

// Quitar un telefono autorizado (perdido, robado o de alguien que ya no trabaja ahi).
route('POST', '/api/admin/devices/:id/revoke', 'admin', (c) => {
  if (c.device && c.device.id === c.params.id) throw new HttpError(409, 'No puedes quitar el teléfono que estás usando');
  const d = db.prepare('SELECT label FROM devices WHERE id = ?').get(c.params.id);
  if (!d) throw new HttpError(404, 'Ese teléfono ya no está');
  push.forgetDevice(c.params.id);
  auth.revokeDevice(c.params.id);
  audit(c.me.id, 'telefono_quitado', d.label);
  return { ok: true };
});

route('POST', '/api/admin/print-test', 'admin', async () => {
  const settings = getSettings();
  return printer.print(printer.ticketPrueba(settings), settings);
});

function businessDate(ms) {
  const d = new Date(ms - DAY_CUT_HOUR * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function buildReport(dateStr) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') ? dateStr : businessDate(Date.now());
  const [y, m, d] = date.split('-').map(Number);
  const from = new Date(y, m - 1, d, DAY_CUT_HOUR).getTime();
  const to = new Date(y, m - 1, d + 1, DAY_CUT_HOUR).getTime();
  const byMethod = db.prepare(`
    SELECT payment_method AS method, COUNT(*) AS count, SUM(total_cents) AS total_cents
    FROM orders WHERE status = 'paid' AND closed_at >= ? AND closed_at < ?
    GROUP BY payment_method ORDER BY payment_method`).all(from, to);
  const byProduct = db.prepare(`
    SELECT i.name, COUNT(*) AS qty, SUM(i.price_cents) AS amount_cents
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.status = 'paid' AND o.closed_at >= ? AND o.closed_at < ? AND i.cancelled_at IS NULL
    GROUP BY i.name ORDER BY amount_cents DESC`).all(from, to);
  const byWaiter = db.prepare(`
    SELECT u.name, COUNT(*) AS count, SUM(o.total_cents) AS total_cents
    FROM orders o JOIN users u ON u.id = o.opened_by
    WHERE o.status = 'paid' AND o.closed_at >= ? AND o.closed_at < ?
    GROUP BY u.id ORDER BY total_cents DESC`).all(from, to);
  const cancelled = db.prepare(`
    SELECT i.name, i.price_cents, i.cancelled_at AS at, u.name AS by_name, m.name AS mesa_name
    FROM order_items i JOIN orders o ON o.id = i.order_id JOIN mesas m ON m.id = o.mesa_id
    LEFT JOIN users u ON u.id = i.cancelled_by
    WHERE i.cancelled_at >= ? AND i.cancelled_at < ? ORDER BY i.cancelled_at DESC`).all(from, to);
  const log = db.prepare(`
    SELECT a.action, a.detail, a.at, u.name AS by_name
    FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.at >= ? AND a.at < ? AND a.action <> 'cobrar' ORDER BY a.at DESC LIMIT 200`).all(from, to);
  const open = db.prepare(`
    SELECT COUNT(DISTINCT o.id) AS count, COALESCE(SUM(i.price_cents), 0) AS total_cents
    FROM orders o LEFT JOIN order_items i ON i.order_id = o.id AND i.cancelled_at IS NULL
    WHERE o.status = 'open'`).get();
  return {
    date,
    by_method: byMethod,
    by_product: byProduct,
    by_waiter: byWaiter,
    cancelled,
    log,
    open,
    count: byMethod.reduce((s, r) => s + r.count, 0),
    total_cents: byMethod.reduce((s, r) => s + r.total_cents, 0),
  };
}

route('GET', '/api/admin/report', 'admin', (c) => buildReport(c.query.get('date')));

route('POST', '/api/admin/report/print', 'admin', async (c) => {
  const settings = getSettings();
  return printer.print(printer.ticketCorte(buildReport(c.body.date), settings), settings);
});

// ---------- despacho ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (ch) => {
      size += ch.length;
      if (size > 64 * 1024) { reject(new HttpError(413, 'Peticion demasiado grande')); req.destroy(); return; }
      chunks.push(ch);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch { reject(new HttpError(400, 'Peticion invalida')); }
    });
    req.on('error', reject);
  });
}

function json(res, status, body, extraHeaders) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(body));
}

async function handleApi(req, res, url) {
  const headers = {};
  try {
    if (url.pathname === '/api/events' && req.method === 'GET') return sse(req, res);

    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) throw new HttpError(404, 'No encontrado');

    if (req.method !== 'GET') {
      // Anti-CSRF: solo JSON y solo desde la misma pagina.
      if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Peticion invalida');
      const origin = req.headers.origin;
      if (origin) {
        let host = null;
        try { host = new URL(origin).host; } catch { /* origen invalido */ }
        if (host !== req.headers.host) throw new HttpError(403, 'Origen no permitido');
      }
    }

    const me = auth.sessionUser(req);
    if (r.role && !me) throw new HttpError(401, 'Sesion terminada');
    if (r.role === 'admin' && me.role !== 'admin') throw new HttpError(403, 'Solo el encargado puede hacer esto');

    const m = url.pathname.match(r.re);
    const params = {};
    r.keys.forEach((k, i) => { params[k] = Number(m[i + 1]); });

    const device = auth.deviceOf(req);
    const c = {
      req,
      me,
      params,
      query: url.searchParams,
      body: req.method === 'GET' ? {} : await readBody(req),
      ip: auth.clientIp(req),
      device,
      lockKey: device ? 'tel-' + device.id : auth.clientIp(req),
      addCookie: (value) => { (headers['Set-Cookie'] = headers['Set-Cookie'] || []).push(value); },
    };
    const out = await r.handler(c);
    json(res, 200, out, headers);
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message, ...e.extra }, headers);
    console.error(e);
    json(res, 500, { error: 'Error interno' }, headers);
  }
}

module.exports = { handleApi };
