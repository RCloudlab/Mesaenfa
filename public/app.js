'use strict';
// Pantalla del punto de venta. Sin librerias: todo se sirve desde el mismo servidor.

const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const $toast = document.getElementById('toast');
const $print = document.getElementById('print');

const METHODS = [['Efectivo', 'cash'], ['Tarjeta', 'card'], ['Transferencia', 'phone']];
const MESA_ICONS = ['', '👑', '🎱', '🎤', '🎵', '🔥', '⭐', '🍾', '🍸', '🍺'];
const COLORS = ['#ff4b2b', '#ff8a3d', '#ffb020', '#7bd88f', '#4cc9f0', '#b98bff', '#ff5d8f', '#e8ddd3'];
// El mapa es un cuadrado de 100 x 100 (igual que en server/api.js) con cuadricula de 2.
const MAP = 100;
const GRID = 2;
// Lo que se puede agregar al plano ademas de mesas: nombre, ancho y alto. Sin nombre es una pared.
const ZONES = [['Entrada', 20, 8], ['Barra', 30, 10], ['Baños', 18, 10], ['Escenario', 24, 14], ['DJ', 14, 10], ['Pista', 26, 22],
  ['Billar', 22, 12], ['Terraza', 26, 16], ['VIP', 22, 18], ['Cocina', 20, 10], ['Caja', 14, 8], ['Bodega', 18, 10],
  ['Escaleras', 20, 8], ['Fumadores', 24, 10], ['Planta', 8, 8], ['', 30, 2]];
const STATIONS = [['barra', 'Barra'], ['cocina', 'Cocina'], ['no', 'No se prepara']];
// Dias de la semana como los da Date.getDay(), empezando en lunes.
const DAYS = [[1, 'L', 'lunes'], [2, 'M', 'martes'], [3, 'M', 'miércoles'], [4, 'J', 'jueves'], [5, 'V', 'viernes'], [6, 'S', 'sábado'], [0, 'D', 'domingo']];
const AREA_COLORS = ['#4cc9f0', '#ffb020', '#7bd88f', '#b98bff', '#ff5d8f', '#e8ddd3'];
const LATE_MIN = 10;   // minutos para marcar una ronda como atrasada
const TOP = 'top';   // categoria especial: lo que mas se vende

const S = {
  view: 'loading',
  me: null,
  bar: '',
  accent: '#ff4b2b',
  setupCode: false,
  mesas: [],
  zones: [],
  areas: [],           // zonas de mesas: { name, color }
  floorView: 'mapa',   // como se eligen las mesas: 'mapa' o 'tarjetas'
  catalog: { categories: [], products: [] },
  mesa: null,
  order: null,
  cat: null,
  offline: false,
  edit: null,          // plantilla en edicion (ver startEdit)
  lastTap: null,
  drafts: {},          // pedidos sin enviar, por mesa: [{ k, p, name, price, qty, notes }]
  names: {},           // a nombre de quien, por mesa, mientras no se envia el primer pedido
  parts: null,         // pagos anotados de la cuenta que se esta cobrando: { id, list }
  act: null,           // renglon del pedido al que se le ponen los comentarios
  prep: [],            // rondas por preparar
  prepCount: 0,
  station: 'todo',
  admin: { tab: 'productos', data: null, report: null },
};

try { S.floorView = localStorage.getItem('floorView') === 'tarjetas' ? 'tarjetas' : 'mapa'; } catch (e) { /* sin permiso */ }
try { S.station = localStorage.getItem('station') || 'todo'; } catch (e) { /* sin permiso */ }
try { S.drafts = JSON.parse(localStorage.getItem('drafts') || '{}'); } catch (e) { S.drafts = {}; }
try { S.names = JSON.parse(localStorage.getItem('names') || '{}'); } catch (e) { S.names = {}; }

// ---------- utilidades ----------
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'vars') for (const n in v) e.style.setProperty(n, v[n]);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : String(kid));
  }
  return e;
}

function money(cents) {
  const v = cents / 100;
  return '$' + v.toLocaleString('es-MX', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
}

function hour(ms) {
  return new Date(ms).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
}

function day(ms) {
  return new Date(ms).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

// crypto.randomUUID no existe en http (red local), asi que se arma a mano.
function uid() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

// "3" se lee "Techo 3" o, sin zona, "Mesa 3"; "Barra" o "VIP" se quedan igual.
function mesaLabel(name, area) {
  return /^\d+$/.test(name) ? (area || 'Mesa') + ' ' + name : name;
}
const labelOf = (t) => mesaLabel(t.name, t.area);

function since(ms) {
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (min < 60) return min + ' min';
  return Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0');
}

function applyTheme() {
  const hex = /^#[0-9a-f]{6}$/i.test(S.accent || '') ? S.accent : '#ff4b2b';
  document.documentElement.style.setProperty('--accent', hex);
  document.title = S.bar || 'Bar';
}

let toastTimer;
// Con accion, el aviso lleva un boton (por ejemplo Deshacer) y dura mas.
function toast(msg, label, action) {
  $toast.replaceChildren(h('span', {}, msg));
  if (action) $toast.append(h('button', { onclick: () => { $toast.className = ''; action(); } }, label));
  $toast.className = 'on' + (action ? ' act' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.className = ''; }, action ? 5000 : 2200);
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(path, body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    const err = new Error('Sin conexión');
    err.network = true;
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* respuesta vacia */ }
  S.offline = false;
  if (!res.ok) {
    const err = new Error(data.error || 'Algo salió mal');
    err.status = res.status;
    err.data = data;
    if (res.status === 401 && S.me) {
      S.me = null;
      closeAll();
      start();
    }
    throw err;
  }
  return data;
}

// Copia en el telefono de lo ultimo que se vio, para seguir tomando pedidos sin internet.
function saveBoot() {
  try {
    localStorage.setItem('boot', JSON.stringify({ me: S.me, bar: S.bar, accent: S.accent, catalog: S.catalog, mesas: S.mesas, zones: S.zones, areas: S.areas }));
  } catch (e) { /* sin espacio */ }
}
function readBoot() {
  try { return JSON.parse(localStorage.getItem('boot') || 'null'); } catch (e) { return null; }
}

// ---------- ventanas ----------
const modals = [];
function openModal(draw, opts) {
  const shade = h('div', { class: 'shade' });
  const m = {
    shade,
    draw,
    live: !!(opts && opts.live),
    close() {
      const i = modals.indexOf(m);
      if (i < 0) return;
      modals.splice(i, 1);
      shade.remove();
      if (opts && opts.onclose) opts.onclose();
    },
  };
  shade.addEventListener('click', (e) => { if (e.target === shade) m.close(); });
  modals.push(m);
  $modal.append(shade);
  paint(m);
  return m;
}
function paint(m) {
  if (!m.sheet) {
    m.sheet = h('div', { class: 'sheet' });
    m.shade.append(m.sheet);
  }
  const top = m.sheet.scrollTop;
  m.sheet.replaceChildren(...[m.draw(m)].flat(Infinity).filter((x) => x != null && x !== false));
  m.sheet.scrollTop = top;
}
function closeAll() {
  while (modals.length) modals[modals.length - 1].close();
}
function head(title, onclose) {
  return h('div', { class: 'head' }, h('h2', {}, title), onclose && h('button', { class: 'icon', 'aria-label': 'Cerrar', onclick: onclose }, glyph('close')));
}

// Teclado de PIN: llama onDone(pin) al completar 4 digitos; si falla muestra el mensaje.
function pinPad(onDone) {
  let v = '';
  let busy = false;
  const dots = h('div', { class: 'dots' });
  const msg = h('div', { class: 'msg' });
  const draw = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h('i', { class: i < v.length ? 'on' : '' })));
  const press = async (k) => {
    if (busy || !k) return;
    if (k === '⌫') v = v.slice(0, -1);
    else if (v.length < 4) v += k;
    msg.textContent = '';
    draw();
    if (v.length === 4) {
      busy = true;
      const pin = v;
      try { await onDone(pin); } catch (e) { msg.textContent = e.message; }
      v = '';
      busy = false;
      draw();
    }
  };
  draw();
  const keys = h('div', { class: 'keys' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k) =>
    h('button', { class: k ? '' : 'blank', 'aria-label': k === '⌫' ? 'Borrar' : k, onclick: () => press(k) }, k)));
  return [dots, keys, msg];
}

// Ejecuta fn(); si el servidor pide encargado, abre el teclado y reintenta con su PIN.
async function withAdmin(fn) {
  try {
    return await fn();
  } catch (e) {
    if (!(e.data && e.data.need_admin)) throw e;
    return new Promise((resolve) => {
      let result;
      const m = openModal(() => [
        head('PIN de encargado', () => m.close()),
        h('div', { class: 'center' }, pinPad(async (pin) => {
          result = await fn(pin);
          m.close();
        })),
      ], { onclose: () => resolve(result) });
    });
  }
}

// ---------- cola de pedidos (aguanta cortes de internet) ----------
let queue = [];
try { queue = JSON.parse(localStorage.getItem('queue') || '[]'); } catch (e) { queue = []; }
// Cada entrada es una ronda { t: mesa, u, items: [{ p, u, n }], lines }. Las de la version anterior eran de un producto.
queue = queue.map((q) => (q.items ? q : { t: q.t, u: q.u, items: [{ p: q.p, u: q.u, n: '' }], lines: [] }));
let flushing = false;
function saveQueue() {
  try { localStorage.setItem('queue', JSON.stringify(queue)); } catch (e) { /* sin espacio */ }
}

// Redibuja solo las pantallas de operacion; en formularios se perderia lo escrito.
function repaint() {
  if (S.view === 'mesa' || S.view === 'prep' || (S.view === 'mesas' && !S.edit)) render();
}

async function flush() {
  if (flushing || !S.me) return;
  flushing = true;
  while (queue.length) {
    const it = queue[0];
    try {
      const r = await api(`/api/mesas/${it.t}/rounds`, { uid: it.u, customer: it.c, items: it.items.map((i) => ({ product_id: i.p, uid: i.u, note: i.n })) });
      queue.shift();
      saveQueue();
      if (S.mesa && S.mesa.id === it.t) S.order = r.order;
      repaint();
    } catch (e) {
      if (e.network) {
        S.offline = true;
        flushing = false;
        repaint();
        setTimeout(flush, 3000);
        return;
      }
      if (e.status === 401) { flushing = false; return; } // se reenvia al volver a entrar
      queue.shift();
      saveQueue();
      // No se pierde nada: lo que no entro regresa a "sin enviar".
      S.drafts[it.t] = [...it.lines, ...(S.drafts[it.t] || [])];
      if (it.c && !S.names[it.t]) S.names[it.t] = it.c;
      saveDrafts();
      toast('No se envió: ' + e.message);
      repaint();
    }
  }
  flushing = false;
}

function pendingHere() {
  return S.mesa && queue.some((q) => q.t === S.mesa.id);
}

function pendingCount() {
  return queue.reduce((n, q) => n + q.items.length, 0);
}

// Cuenta que se muestra: lo guardado en el servidor + lo que aun esta en cola.
function lines() {
  const out = (S.order ? S.order.lines : []).map((l) => ({ ...l }));
  for (const q of queue) {
    if (!S.mesa || q.t !== S.mesa.id) continue;
    for (const it of q.items) {
      const p = S.catalog.products.find((x) => x.id === it.p);
      if (!p) continue;
      let l = out.find((x) => x.product_id === p.id && x.price_cents === p.price_cents);
      if (!l) {
        l = { product_id: p.id, name: p.name, price_cents: p.price_cents, qty: 0, amount_cents: 0 };
        out.push(l);
      }
      l.qty += 1;
      l.amount_cents += p.price_cents;
    }
  }
  return out;
}

// ---------- datos ----------
// Categorias con algo que vender. Con catalogo grande, primero va "Top".
function shownCats() {
  const { categories, products } = S.catalog;
  const cats = categories.filter((c) => products.some((p) => p.category_id === c.id));
  if (products.length > 12 && products.filter((p) => p.sold > 0).length >= 6) {
    cats.unshift({ id: TOP, name: 'Top', icon: '🔥', color: S.accent });
  }
  return cats;
}
function shownProducts() {
  const all = S.catalog.products;
  if (S.cat === TOP) return all.filter((p) => p.sold > 0).sort((a, b) => b.sold - a.sold).slice(0, 12);
  return all.filter((p) => p.category_id === S.cat);
}
function catColor(id) {
  return (S.catalog.categories.find((c) => c.id === id) || {}).color || S.accent;
}
function pickCat() {
  const cats = shownCats();
  if (!cats.some((c) => c.id === S.cat)) S.cat = cats.length ? cats[0].id : null;
}
async function loadCatalog() {
  S.catalog = await api('/api/catalog');
  pickCat();
  saveBoot();
}
async function loadMesas() {
  const r = await api('/api/mesas');
  S.mesas = r.mesas;
  S.zones = r.zones;
  S.areas = r.areas || [];
  S.prepCount = r.prep;
  saveBoot();
}
async function loadOrder() {
  const r = await api(`/api/mesas/${S.mesa.id}/order`);
  S.mesa = r.mesa;
  S.order = r.order;
}
async function loadAdmin() {
  S.admin.data = await api('/api/admin/data');
  S.bar = S.admin.data.settings.bar_name;
  S.accent = S.admin.data.settings.accent;
  applyTheme();
}
async function loadReport(date) {
  S.admin.report = await api('/api/admin/report' + (date ? '?date=' + date : ''));
}

// ---------- tiempo real ----------
let events;
let refreshTimer;
function connectEvents() {
  if (events) events.close();
  events = new EventSource('/api/events');
  events.onopen = () => { refresh(); flush(); };
  events.addEventListener('aviso', (e) => showNotice(JSON.parse(e.data)));
  events.onmessage = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 150);
  };
}
async function refresh() {
  if (!S.me || S.view === 'admin' || S.edit) return;
  try {
    if (S.view === 'mesas') await loadMesas();
    else if (S.view === 'prep') await loadPrep();
    else if (S.view === 'mesa') { await loadCatalog(); await loadOrder(); }
    render();
  } catch (e) { /* se reintenta con el siguiente aviso */ }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { refresh(); flush(); keepAwake(); }
});

// ---------- navegacion ----------
function render() {
  const keep = ['.cats', '.tabs', '.side'].map((q) => {
    const e = $app.querySelector(q);
    return e && [q, e.scrollLeft, e.scrollTop];
  });
  $app.replaceChildren(views[S.view]());
  for (const k of keep) {
    const e = k && $app.querySelector(k[0]);
    if (e) { e.scrollLeft = k[1]; e.scrollTop = k[2]; }
  }
  for (const m of modals) if (m.live) paint(m);
}

function show(view) {
  S.view = view;
  render();
}

async function go(view) {
  try {
    if (view === 'mesas') await loadMesas();
    if (view === 'mesa') await loadOrder();
    if (view === 'prep') { S.prepSeen = null; await loadPrep(); }
    if (view === 'admin') { await loadAdmin(); await loadReport(); }
  } catch (e) {
    if (!S.me) return;
    if (e.network) {
      // Sin internet: se sigue con lo que hay guardado en el telefono.
      S.offline = true;
      if (view === 'admin') { toast('Sin conexión'); return; }
    } else {
      toast(e.message);
      if (view !== 'mesas') return;
    }
  }
  S.view = view;
  window.scrollTo(0, 0);
  render();
  keepAwake();
}

async function enter() {
  connectEvents();
  syncPush();
  try { await loadCatalog(); } catch (e) { if (!e.network) toast(e.message); }
  await go(S.me.prep ? 'prep' : 'mesas');
  flush();
}

async function start() {
  const working = S.me && ['mesa', 'mesas', 'prep'].includes(S.view);
  let st;
  try {
    st = await api('/api/state');
  } catch (e) {
    if (S.view === 'loading' || S.view === 'down') {
      const b = e.network ? readBoot() : null;
      if (b && b.me) {
        // Arranque sin internet con la copia guardada.
        Object.assign(S, { me: b.me, bar: b.bar, accent: b.accent, catalog: b.catalog, mesas: b.mesas, zones: b.zones || [], areas: b.areas || [] });
        pickCat();
        applyTheme();
        S.offline = true;
        S.view = 'mesas';
      } else {
        S.view = 'down';
      }
      render();
    }
    setTimeout(start, 4000);
    return;
  }
  S.bar = st.bar_name;
  S.accent = st.accent;
  S.setupCode = st.needs_setup_code;
  S.noVolume = !!st.no_volume;
  applyTheme();
  if (st.setup) { S.me = null; show('setup'); return; }
  if (!st.device) { S.me = null; show('device'); return; }
  if (!st.me) { S.me = null; show('login'); return; }
  S.me = st.me;
  if (working) {
    // Volvio el internet a media operacion: no se mueve la pantalla.
    connectEvents();
    try { await loadCatalog(); } catch (e) { /* se reintenta */ }
    await refresh();
    flush();
  } else {
    enter();
  }
}

async function logout() {
  try { await api('/api/logout', {}); } catch (e) { if (e.network) { toast('Sin conexión'); return; } }
  if (events) events.close();
  S.me = null;
  S.edit = null;
  try { localStorage.removeItem('boot'); } catch (e) { /* nada */ }
  show('login');
}

// ---------- acciones de la comanda ----------
function saveDrafts() {
  for (const t in S.drafts) if (!S.drafts[t].length) delete S.drafts[t];
  try { localStorage.setItem('drafts', JSON.stringify(S.drafts)); localStorage.setItem('names', JSON.stringify(S.names)); } catch (e) { /* sin espacio */ }
}
function draft() {
  return S.drafts[S.mesa.id] || [];
}
const countOf = (list) => list.reduce((n, l) => n + l.qty, 0);
const totalOf = (list) => list.reduce((n, l) => n + l.qty * l.price, 0);
const newLine = (p, qty, notes) => ({ k: uid(), p: p.id, name: p.name, price: p.price_cents, qty, notes });

// Tocar un producto lo junta en el pedido; no sale a preparacion hasta tocar Enviar.
function addProduct(productId) {
  const p = S.catalog.products.find((x) => x.id === productId);
  if (!p) { toast('Ya no está disponible'); return; }
  const list = S.drafts[S.mesa.id] = draft();
  let l = list.find((x) => x.k === S.act && x.p === p.id) || list.find((x) => x.p === p.id && !x.notes.length);
  if (l) l.qty += 1;
  else { l = newLine(p, 1, []); list.push(l); }
  S.act = l.k;
  S.lastTap = { id: productId, at: Date.now() };
  saveDrafts();
  render();
}
function lessDraft(l) {
  l.qty -= 1;
  if (l.qty <= 0) S.drafts[S.mesa.id] = draft().filter((x) => x !== l);
  saveDrafts();
  render();
}
function lessProduct(productId) {
  const mine = draft().filter((l) => l.p === productId);
  lessDraft(mine.find((l) => l.k === S.act) || mine[mine.length - 1]);
}
function toggleNote(l, note) {
  l.notes = l.notes.includes(note) ? l.notes.filter((n) => n !== note) : [...l.notes, note];
  saveDrafts();
  render();
}
// "2 Cubas" y solo una va sin hielo: se aparta una en su propio renglon.
function splitOne(l) {
  l.qty -= 1;
  const one = { ...l, k: uid(), qty: 1, notes: [...l.notes] };
  draft().push(one);
  S.act = one.k;
  saveDrafts();
  render();
}
function notesFor(productId) {
  const p = S.catalog.products.find((x) => x.id === productId);
  const c = p && S.catalog.categories.find((x) => x.id === p.category_id);
  return ((c && c.notes) || '').split(',').map((n) => n.trim()).filter(Boolean);
}
// Botones de comentarios del renglon en curso: se elige, no se escribe.
function noteChips(l) {
  const all = notesFor(l.p);
  return [
    ...[...all, ...l.notes.filter((n) => !all.includes(n))].map((n) => h('button', {
      class: l.notes.includes(n) ? 'on' : '', 'aria-pressed': String(l.notes.includes(n)), onclick: () => toggleNote(l, n),
    }, n)),
    l.qty > 1 && all.length > 0 && h('button', { class: 'split', onclick: () => splitOne(l) }, 'Solo a 1'),
  ];
}

function sendRound(mesaId, list) {
  const items = list.flatMap((l) => Array.from({ length: l.qty }, () => ({ p: l.p, u: uid(), n: l.notes.join(', ') })));
  if (items.length > 200) { toast('Son demasiados, envíalo en partes'); return false; }
  queue.push({ t: mesaId, u: uid(), c: S.names[mesaId] || '', items, lines: list });
  delete S.names[mesaId];
  saveDrafts();
  saveQueue();
  flush();
  return true;
}
// ---------- a nombre de quien esta la cuenta ----------
function customerHere() {
  if (S.order) return S.order.customer || '';
  const sent = queue.find((q) => q.t === S.mesa.id && q.c);
  return S.names[S.mesa.id] || (sent && sent.c) || '';
}
function askName() {
  const input = h('input', { maxLength: 30, autocomplete: 'off', value: customerHere(), placeholder: 'Nombre', 'aria-label': 'Nombre' });
  const save = async (m) => {
    const name = input.value.trim();
    if (!S.order && pendingHere()) { toast('Espera a que se envíe el pedido'); return; }
    try {
      if (S.order) S.order = (await api(`/api/orders/${S.order.id}/customer`, { customer: name })).order;
      else { S.names[S.mesa.id] = name; saveDrafts(); }
      m.close();
      render();
    } catch (e) { toast(e.message); }
  };
  const m = openModal(() => [
    head('¿A nombre de quién?', () => m.close()),
    input,
    h('button', { class: 'primary add', onclick: () => save(m) }, 'Guardar'),
  ]);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(m); });
  input.focus();
}

function sendDraft() {
  const n = countOf(draft());
  if (!n || !sendRound(S.mesa.id, draft())) return;
  delete S.drafts[S.mesa.id];
  S.act = null;
  saveDrafts();
  render();
  toast(S.offline ? 'Se envía al volver la señal' : `Pedido enviado: ${n}`);
}

// Al salir de la mesa con algo sin enviar se pregunta, para que no se quede olvidado.
function leaveMesa() {
  const n = countOf(draft());
  const out = () => { closeAll(); S.act = null; go('mesas'); };
  if (!n) { out(); return; }
  openModal((m) => [
    head('Falta enviar el pedido', () => m.close()),
    draftList(false),
    h('button', { class: 'primary wide', onclick: () => { sendDraft(); out(); } }, h('span', {}, 'Enviar'), h('span', {}, n)),
    h('div', { class: 'row gap' },
      h('button', { onclick: out }, 'Dejar para después'),
      h('button', { class: 'bad', onclick: () => { delete S.drafts[S.mesa.id]; saveDrafts(); out(); } }, 'Borrar')),
  ]);
}

function draftList(edit) {
  return h('div', { class: 'draft' }, draft().map((l) => h('div', { class: 'dline' },
    h('div', { class: 'line' },
      h(edit ? 'button' : 'div', { class: 'nm', onclick: edit ? () => { S.act = S.act === l.k ? null : l.k; render(); } : null },
        edit ? l.name : `${l.qty} ${l.name}`, l.notes.length > 0 ? h('small', { class: 'nt' }, l.notes.join(', ')) : edit && notesFor(l.p).length > 0 && l.k !== S.act && h('small', {}, 'Agregar comentario')),
      edit && h('div', { class: 'step' },
        h('button', { 'aria-label': 'Quitar uno', onclick: () => lessDraft(l) }, '−'),
        h('span', {}, l.qty),
        h('button', { 'aria-label': 'Agregar uno', onclick: () => { l.qty += 1; saveDrafts(); render(); } }, '+'))),
    edit && l.k === S.act && notesFor(l.p).length > 0 && h('div', { class: 'chips' }, noteChips(l)))));
}

async function removeOne(line) {
  if (flushing || pendingHere()) { toast('Espera a que se envíe el pedido'); return; }
  if (!S.order) return;
  const orderId = S.order.id;
  try {
    const r = await withAdmin((pin) => api(`/api/orders/${orderId}/remove`, {
      product_id: line.product_id, price_cents: line.price_cents, admin_pin: pin,
    }));
    if (r) { S.order = r.order; render(); }
  } catch (e) { toast(e.message); }
}

// "Otra ronda": repite la ultima ronda de la mesa con todo y comentarios.
function roundItems() {
  if (!S.order || !S.order.rounds || pendingHere()) return [];
  for (const r of [...S.order.rounds].reverse()) {
    const list = groupItems(r.items.filter((i) => i.station !== 'no'))
      .map((g) => ({ g, p: S.catalog.products.find((x) => x.id === g.product_id) })).filter((x) => x.p)
      .map(({ g, p }) => newLine(p, g.qty, g.note ? g.note.split(', ') : []));
    if (list.length) return list;
  }
  return [];
}
function roundDialog() {
  const list = roundItems();
  if (!list.length) return;
  openModal((m) => [
    head('Otra ronda', () => m.close()),
    h('div', { class: 'round' }, list.map((l) => {
      const p = S.catalog.products.find((x) => x.id === l.p);
      return h('div', { vars: { '--c': catColor(p.category_id) } }, glyph(p.icon), h('b', {}, l.qty), h('span', {}, l.name, l.notes.length > 0 && h('small', { class: 'nt' }, l.notes.join(', '))));
    })),
    h('button', {
      class: 'primary wide',
      onclick: () => { m.close(); if (sendRound(S.mesa.id, list)) { toast('Ronda enviada'); render(); } },
    }, h('span', {}, 'Enviar'), h('span', {}, money(totalOf(list)))),
    h('button', {
      class: 'add',
      onclick: () => { m.close(); S.drafts[S.mesa.id] = [...draft(), ...list]; S.act = list[list.length - 1].k; saveDrafts(); render(); },
    }, 'Cambiar algo'),
  ]);
}

// ---------- rondas ----------
// Junta los iguales (mismo producto y comentario) de una ronda.
function groupItems(items) {
  const out = new Map();
  for (const i of items) {
    const key = [i.name, i.note, !!i.cancelled].join('|');
    const g = out.get(key) || { product_id: i.product_id, name: i.name, note: i.note, icon: i.icon, cancelled: !!i.cancelled, qty: 0, items: [] };
    g.qty += 1;
    g.items.push(i);
    out.set(key, g);
  }
  return [...out.values()];
}
let marking = false;
// Marcar como listo es el ultimo paso: ya cuenta como entregado y se avisa a quien lo pidio.
async function mark(items, by) {
  if (marking) return;
  marking = true;
  try {
    const r = await api('/api/prep/mark', { items: items.map((i) => i.id), state: 'done' });
    toast(by ? `Listo, se avisa a ${by}` : 'Listo', 'Deshacer', r.changed.length > 0 && (async () => {
      try {
        await api('/api/prep/mark', { items: r.changed, state: 'pending' });
        refresh();
      } catch (e) { toast(e.message); }
    }));
    await refresh();
  } catch (e) { toast(e.message); }
  marking = false;
}

// Rondas de la mesa: arriba lo que falta por servir; lo entregado queda plegado.
function mesaRounds() {
  const rounds = (S.order && S.order.rounds) || [];
  const waiting = queue.filter((q) => q.t === S.mesa.id);
  const open = rounds.filter((r) => r.items.some((i) => !i.delivered_at));
  const done = rounds.filter((r) => r.items.every((i) => i.delivered_at));
  const title = (r, right) => h('div', { class: 'rhead' }, h('b', {}, 'Ronda ' + r.number), h('span', {}, `${hour(r.created_at)}, ${r.by_name}`), right);
  return [
    waiting.length > 0 && h('div', { class: 'rnd' }, h('div', { class: 'rhead' }, h('b', {}, 'Enviando'), h('span', {}, `${waiting.reduce((n, q) => n + q.items.length, 0)} productos`))),
    open.length > 0 && h('h3', {}, 'Falta servir'),
    open.map((r) => {
      const left = r.items.filter((i) => !i.delivered_at);
      return h('div', { class: 'rnd' }, title(r, left.length < r.items.length && h('i', { class: 'st' }, `faltan ${left.length}`)),
        groupItems(left).map((g) => h('button', { class: 'ritem', 'aria-label': 'Ya se entregó ' + g.name, onclick: () => mark(g.items) },
          h('b', {}, g.qty), h('span', {}, g.name, g.note && h('small', { class: 'nt' }, g.note)), h('i', { class: 'box' }))),
        h('button', { class: 'mid deliver', onclick: () => mark(left) }, glyph('check'), 'Ya se entregó'));
    }),
    done.length > 0 && h('details', { open: !!S.showDone, ontoggle: (e) => { S.showDone = e.target.open; } },
      h('summary', {}, done.length === 1 ? '1 ronda entregada' : `${done.length} rondas entregadas`),
      done.map((r) => h('div', { class: 'rnd' }, title(r),
        groupItems(r.items).map((g) => h('div', { class: 'ritem' }, h('b', {}, g.qty), h('span', {}, g.name, g.note && h('small', { class: 'nt' }, g.note))))))),
  ];
}

// ---------- avisos ----------
const $avisos = document.getElementById('avisos');
function goMesa(id) {
  const t = S.me && !S.edit && S.mesas.find((m) => m.id === id);
  if (t) { closeAll(); openMesa(t); }
}
// Pedido listo, con la app abierta: se queda hasta tocarlo o un minuto.
function showNotice(d) {
  const old = $avisos.querySelector(`[data-r="${Number(d.round)}"]`);
  if (old) old.remove();
  const el = h('div', { class: 'aviso', 'data-r': Number(d.round) },
    h('button', { class: 'go', onclick: () => { el.remove(); goMesa(d.mesa); } }, glyph('bell'), h('span', {}, h('b', {}, d.title), h('small', {}, d.body))),
    h('button', { class: 'icon', 'aria-label': 'Cerrar aviso', onclick: () => el.remove() }, glyph('close')));
  $avisos.append(el);
  while ($avisos.children.length > 4) $avisos.firstChild.remove();
  setTimeout(() => el.remove(), 60000);
  beep();
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}

// Notificaciones con el telefono bloqueado: piden https y, en iPhone, la app agregada a inicio.
const isIOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function syncPush(ask) {
  if (!canPush()) return;
  try {
    if (ask && await Notification.requestPermission() !== 'granted') { toast('Los avisos quedaron apagados'); render(); return; }
    if (Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push');
    const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    // Si la llave del servidor cambio (otra instalacion), la suscripcion anterior ya no sirve.
    const same = sub && sub.options.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).join() === bytes.join();
    if (sub && !same) { await sub.unsubscribe(); sub = null; }
    sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    await api('/api/push', sub.toJSON());
    if (ask) { toast('Avisos activados'); render(); }
  } catch (e) { if (ask) toast('No se pudieron activar los avisos'); }
}
function pushBar() {
  if (canPush() && Notification.permission === 'default') {
    return h('button', { class: 'pushbar', onclick: () => syncPush(true) }, glyph('bell'), h('span', {}, 'Activar avisos de pedido listo'));
  }
  if (isIOS && !isInstalled() && window.isSecureContext) {
    return h('div', { class: 'pushbar' }, glyph('bell'), h('span', {}, 'Para recibir avisos: Compartir, Agregar a inicio'));
  }
  return null;
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.mesa) goMesa(e.data.mesa); });

// ---------- preparacion ----------
let audio;
document.addEventListener('pointerdown', () => {
  // El iPhone solo deja sonar despues de un toque.
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch (e) { /* sin sonido */ }
});
function beep() {
  if (!audio || audio.state !== 'running') return;
  for (const [at, hz] of [[0, 880], [0.18, 1175]]) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.25, audio.currentTime + at);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.16);
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + at);
    o.stop(audio.currentTime + at + 0.17);
  }
}
// La pantalla de preparacion no se apaga sola (donde el telefono lo permite).
let wake = null;
async function keepAwake() {
  try {
    if (S.view === 'prep' && !document.hidden) {
      if (!wake || wake.released) wake = await navigator.wakeLock.request('screen');
    } else if (wake) { const w = wake; wake = null; await w.release(); }
  } catch (e) { /* no disponible */ }
}

const inStation = (i) => S.station === 'todo' || i.station === S.station;
async function loadPrep() {
  S.prep = (await api('/api/prep')).rounds;
  const mine = S.prep.filter((r) => r.items.some((i) => inStation(i) && !i.cancelled)).map((r) => r.id);
  // S.prepSeen es la ronda mas nueva que ya se vio: solo suena con lo que llega despues.
  const newest = Math.max(0, ...S.prep.map((r) => r.id));
  if (S.prepSeen != null && mine.some((id) => id > S.prepSeen)) beep();
  S.prepSeen = Math.max(S.prepSeen || 0, newest);
}

// Dibuja el ticket con los mismos bloques que usa la termica (ver server/printer.js).
function ticketEl(r) {
  const draw = {
    brand: (b) => h('div', { class: 't-brand' }, b.s),
    big: (b) => h('div', { class: 't-big' }, b.s),
    center: (b) => h('div', { class: 't-center' + (b.bold ? ' b' : '') }, b.s),
    lr: (b) => h('div', { class: 't-lr' + (b.bold ? ' b' : '') }, h('span', {}, b.l), h('span', {}, b.r)),
    cols: () => h('div', { class: 't-item t-cols' }, h('span', {}, 'Cant'), h('span', {}, 'Producto'), h('span', {}, 'Importe')),
    item: (b) => h('div', { class: 't-item' }, h('span', {}, b.qty),
      h('span', {}, b.name, b.unit && b.qty > 1 && h('small', {}, b.unit + ' c/u')), h('span', {}, b.amount)),
    total: (b) => h('div', { class: 't-total' }, h('span', {}, b.l), h('span', {}, b.r)),
    rule: () => h('div', { class: 't-rule' }),
    double: () => h('div', { class: 't-rule t-double' }),
    gap: () => h('div', { class: 't-gap' }),
  };
  return h('div', { class: 'ticket' + (r.cols === 32 ? ' narrow' : '') }, r.ticket.map((b) => (draw[b.t] ? draw[b.t](b) : null)));
}

// Si no hay impresora de red, se muestra el ticket y se imprime desde el telefono (AirPrint).
function showPrint(r) {
  if (r.printed) { toast('Imprimiendo'); return; }
  openModal((m) => [
    head(r.error || 'Ticket', () => m.close()),
    h('div', { class: 'paper' }, ticketEl(r)),
    h('button', {
      class: 'primary wide mid',
      onclick: () => { $print.replaceChildren(ticketEl(r)); window.print(); },
    }, glyph('print'), 'Imprimir'),
  ]);
}

function ready() {
  if (draft().length) { toast('Primero envía o borra lo que está sin enviar'); return false; }
  if (!S.order || pendingHere()) { toast('Aún hay pedidos por enviar, espera un momento'); return false; }
  return true;
}

async function printOrder(orderId) {
  if (!orderId && !ready()) return;
  try { showPrint(await api(`/api/orders/${orderId || S.order.id}/print`, {})); } catch (e) { toast(e.message); }
}

// Billetes con los que probablemente paguen: los que alcanzan, sin repetir.
function billOptions(total) {
  const out = new Set();
  for (const bill of [5000, 10000, 20000, 50000, 100000]) out.add(Math.ceil(total / bill) * bill);
  out.delete(total);
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

function payDialog() {
  if (!ready()) return;
  const orderId = S.order.id;
  const total = S.order.total_cents;
  const mesa = S.mesa;
  const customer = S.order.customer;
  const missing = groupItems((S.order.rounds || []).flatMap((r) => r.items).filter((i) => !i.delivered_at).map((i) => ({ ...i, note: '' })));
  // Pago dividido: lo anotado se conserva aunque se cierre la ventana, hasta cobrar.
  if (!S.parts || S.parts.id !== orderId) S.parts = { id: orderId, list: [] };
  const parts = S.parts.list;
  const left = () => total - parts.reduce((n, p) => n + p.amount_cents, 0);
  if (left() < 0) parts.length = 0;   // la cuenta bajo: se anota de nuevo
  let split = parts.length > 0;
  let cash = 0;        // lo que se cobra en efectivo; 0 = se esta escogiendo la forma de pago
  let received = 0;
  let busy = false;
  const pay = async (m, list) => {
    if (busy) return;
    busy = true;
    try {
      await api(`/api/orders/${orderId}/pay`, { total_cents: total, ...(list.length === 1 ? list[0] : { payments: list }) });
      closeAll();
      S.order = null;
      S.parts = null;
      await go('mesas');
      paidDialog(orderId, mesa, total, list);
    } catch (e) {
      toast(e.network ? 'Sin conexión: revisa si la mesa ya quedó cobrada' : e.message);
      if (e.status === 409) { m.close(); refresh(); }
    }
    busy = false;
  };
  const take = (m, method, amount) => {
    const p = { method, amount_cents: amount, received_cents: method === 'Efectivo' ? received : null };
    if (!split) { pay(m, [p]); return; }
    parts.push(p);
    cash = 0;
    paint(m);
  };
  const askCash = (m, amount) => { cash = amount; received = amount; paint(m); };
  const cents = (input) => Math.round(Number(input.value.replace(/[^0-9.]/g, '')) * 100) || 0;

  openModal((m) => {
    const title = [head(`Cobrar ${labelOf(mesa)}${customer ? ', ' + customer : ''}`, () => m.close()), h('div', { class: 'due' }, money(cash || total)),
      !cash && missing.length > 0 && h('p', { class: 'missing' }, 'Falta servir: ' + missing.map((g) => `${g.qty} ${g.name}`).join(', '))];
    const methods = (pick) => h('div', { class: 'methods' }, METHODS.map(([name, ico]) => h('button', { onclick: () => pick(name) }, glyph(ico), name)));

    if (cash) {
      const change = h('b');
      const done = h('button', { class: 'primary wide mid', onclick: () => take(m, 'Efectivo', cash) }, glyph('check'), split ? 'Agregar' : 'Cobrar');
      const input = h('input', { inputMode: 'decimal', maxLength: 9, placeholder: 'Otra cantidad', autocomplete: 'off', 'aria-label': 'Otra cantidad' });
      const opts = [[cash, 'Exacto'], ...billOptions(cash).map((v) => [v, money(v)])];
      const buttons = opts.map(([v, label]) => h('button', { onclick: () => { received = v; input.value = ''; update(); } }, label));
      const update = () => {
        const ok = received >= cash;
        change.textContent = ok ? money(received - cash) : 'Falta ' + money(cash - received);
        done.disabled = !ok;
        buttons.forEach((b, i) => { b.className = opts[i][0] === received ? 'on' : ''; });
      };
      input.addEventListener('input', () => { received = input.value.trim() ? cents(input) : cash; update(); });
      update();
      return [title, h('label', {}, '¿Con cuánto paga?'), h('div', { class: 'bills' }, buttons), input,
        h('div', { class: 'change' }, h('span', {}, 'Cambio'), change), done,
        h('button', { class: 'add', onclick: () => { cash = 0; paint(m); } }, 'Regresar')];
    }

    if (!split) {
      return [title, methods((name) => (name === 'Efectivo' && total > 0 ? askCash(m, total) : take(m, name, total))),
        total > 0 && h('button', { class: 'add', onclick: () => { split = true; paint(m); } }, 'Dividir el pago')];
    }

    const rest = left();
    const list = h('div', { class: 'parts' }, parts.map((p, i) => h('div', { class: 'stat' },
      h('span', {}, p.method), h('b', {}, money(p.amount_cents)),
      h('button', { class: 'icon', 'aria-label': 'Quitar pago', onclick: () => { parts.splice(i, 1); paint(m); } }, glyph('close')))));
    if (!rest) return [title, list, h('button', { class: 'primary wide mid', onclick: () => pay(m, parts) }, glyph('check'), 'Cobrar')];
    const amount = h('input', { inputMode: 'decimal', maxLength: 9, placeholder: money(rest), autocomplete: 'off', 'aria-label': 'Cantidad de este pago' });
    return [title, list,
      h('div', { class: 'change' }, h('span', {}, 'Falta'), h('b', {}, money(rest))),
      h('label', {}, '¿Cuánto de este pago?'),
      h('div', { class: 'pair' }, amount, h('button', { onclick: () => { amount.value = String(Math.ceil(rest / 2) / 100); } }, 'Mitad')),
      h('p', { class: 'note' }, 'Vacío = todo lo que falta'),
      methods((name) => {
        const v = amount.value.trim() ? cents(amount) : rest;
        if (v <= 0 || v > rest) { toast(v > rest ? 'Es más de lo que falta' : 'Revisa la cantidad'); return; }
        if (name === 'Efectivo') askCash(m, v); else take(m, name, v);
      }),
      !parts.length && h('button', { class: 'add', onclick: () => { split = false; paint(m); } }, 'Un solo pago')];
  });
}

function paidDialog(orderId, mesa, total, list) {
  const change = list.reduce((n, p) => n + (p.received_cents ? p.received_cents - p.amount_cents : 0), 0);
  openModal((m) => [
    h('div', { class: 'paid' },
      glyph('check'),
      h('h2', {}, labelOf(mesa) + ' cobrada'),
      h('p', {}, list.length === 1 ? `${money(total)} · ${list[0].method}` : money(total)),
      list.length > 1 && list.map((p) => h('p', {}, `${p.method} ${money(p.amount_cents)}`)),
      change > 0 && h('div', { class: 'change' }, h('span', {}, 'Cambio'), h('b', {}, money(change)))),
    h('div', { class: 'row' },
      h('button', { class: 'mid', onclick: () => printOrder(orderId) }, glyph('receipt'), 'Recibo'),
      h('button', { class: 'primary', onclick: () => m.close() }, 'Listo')),
  ]);
}

async function cancelOrder() {
  if (!ready() || !confirm('¿Cancelar toda la cuenta?')) return;
  const orderId = S.order.id;
  try {
    const r = await withAdmin((pin) => api(`/api/orders/${orderId}/cancel`, { admin_pin: pin }));
    if (r) { closeAll(); S.order = null; toast('Cuenta cancelada'); go('mesas'); }
  } catch (e) { toast(e.message); }
}

// Contenido de la cuenta: hoja de abajo en telefono, panel fijo en tablet.
function accountBody(onclose) {
  const ls = lines();
  const total = ls.reduce((s, l) => s + l.amount_cents, 0);
  const who = customerHere();
  const title = head(onclose ? (who ? 'Cuenta de ' + who : 'Cuenta') : `Cuenta de ${labelOf(S.mesa)}${who ? ', ' + who : ''}`, onclose);
  const d = draft();
  const unsent = d.length > 0 && [
    h('h3', {}, 'Sin enviar'),
    draftList(true),
    h('button', { class: 'primary wide', onclick: sendDraft }, h('span', {}, 'Enviar pedido'), h('span', {}, money(totalOf(d)))),
  ];
  if (!ls.length) return [title, unsent || h('div', { class: 'empty' }, 'Toca un producto para empezar el pedido')];
  const icon = (id) => (S.catalog.products.find((p) => p.id === id) || {});
  return [
    title,
    unsent,
    mesaRounds(),
    h('h3', {}, 'Cuenta'),
    h('div', { class: 'lines' }, ls.map((l) => {
      const p = icon(l.product_id);
      return h('div', { class: 'line', vars: { '--c': catColor(p.category_id) } },
        glyph(p.icon),
        h('div', { class: 'nm' }, l.name, h('small', {}, money(l.price_cents))),
        h('div', { class: 'step' },
          h('button', { 'aria-label': 'Quitar uno', onclick: () => removeOne(l) }, '−'),
          h('span', {}, l.qty),
          h('button', { 'aria-label': 'Agregar uno', onclick: () => { addProduct(l.product_id); toast('Quedó en Sin enviar'); } }, '+')),
        h('div', { class: 'amt' }, money(l.amount_cents)));
    })),
    h('div', { class: 'total' }, h('span', {}, 'Total'), h('b', {}, money(total))),
    h('div', { class: 'row' },
      h('button', { class: 'mid', onclick: () => printOrder() }, glyph('receipt'), 'Ticket'),
      h('button', { class: 'primary mid', onclick: payDialog }, glyph('cash'), 'Cobrar')),
    h('button', { class: 'bad', onclick: cancelOrder }, 'Cancelar cuenta'),
  ];
}

function accountSheet() {
  openModal((m) => accountBody(() => m.close()), { live: true });
}

// ---------- mapa de mesas ----------
function placeBox(el, b) {
  for (const k of ['x', 'y', 'w', 'h']) el.style.setProperty('--' + k, b[k]);
}

function openMesa(t) {
  S.mesa = { id: t.id, name: t.name, area: t.area, icon: t.icon };
  if (!S.drafts[t.id]) delete S.names[t.id];   // nombre de alguien que al final no pidio
  S.order = null;
  S.cat = null;   // cada mesa empieza en la primera categoria
  S.act = null;
  pickCat();
  go('mesa');
}

function mesaFace(t) {
  const busy = !!t.order_id;
  return [
    t.icon && t.icon !== '🪑' && glyph(t.icon),
    h('span', { class: 'nm' + (/^\d+$/.test(t.name) ? '' : ' word') }, t.name),
    !busy && t.seats > 0 && h('span', { class: 'cap' }, glyph('user'), t.seats),
    busy && h('span', { class: 'amt' }, money(t.total_cents)),
    busy && (t.customer ? h('span', { class: 'ago who' }, t.customer) : h('span', { class: 'ago' }, since(t.opened_at))),
  ];
}
function mesaButton(t, cls) {
  const busy = !!t.order_id;
  return h('button', {
    class: cls + (busy ? ' busy' : ''),
    vars: { '--z': areaColor(t.area) },
    'aria-label': labelOf(t) + (t.customer ? ', ' + t.customer : '') + (busy ? ', ocupada, ' + money(t.total_cents) : ', libre') + (t.todo ? `, faltan ${t.todo} por servir` : '') + (S.drafts[t.id] ? ', pedido sin enviar' : '') + (t.seats ? `, ${t.seats} personas` : ''),
    onclick: () => openMesa(t),
  }, mesaFace(t),
  S.drafts[t.id] ? h('span', { class: 'todo unsent' }, '!')
    : t.todo > 0 && h('span', { class: 'todo' }, t.todo),
  cls === 'card' && busy && t.seats > 0 && h('span', { class: 'cap corner' }, glyph('user'), t.seats));
}
const areaColor = (name) => (S.areas.find((a) => a.name === name) || {}).color || '#f7ece4';
// Cada zona se pinta en el piso alrededor de sus mesas, sin tener que dibujarla.
function areaLayers(areas, mesas) {
  return areas.map((a) => {
    const mine = mesas.filter((m) => m.area === (a.k || a.name));
    return mine.length > 0 && h('div', { class: 'area', 'aria-hidden': 'true', vars: { '--z': a.color } }, mine.map((m) => {
      const x = Math.max(0, m.x - 4);
      const y = Math.max(0, m.y - 4);
      const el = h('i');
      placeBox(el, { x, y, w: Math.min(MAP, m.x + m.w + 4) - x, h: Math.min(MAP, m.y + m.h + 4) - y });
      return el;
    }));
  }).filter(Boolean);
}
function legend(areas) {
  return areas.length > 0 && h('div', { class: 'legend' }, areas.map((a) => h('span', { vars: { '--z': a.color } }, h('i'), a.name)));
}
function mesaClass(t) {
  return 'mesa' + (t.shape === 'round' ? ' circle' : '') + (t.w < 15 || t.h < 15 ? ' small' : '');
}
function zoneClass(z) {
  return 'zone' + (z.name ? '' : ' wall') + (z.h > z.w * 1.6 ? ' upright' : '');
}

// Sillas alrededor de la mesa: tantas como personas caben.
function seatsEl(t) {
  // Primero se llenan los lados largos y luego los cortos; si no caben, se aprietan en los largos.
  const [long, short] = t.w >= t.h ? [['n', 's'], ['w', 'e']] : [['w', 'e'], ['n', 's']];
  const room = [Math.max(1, Math.floor(Math.max(t.w, t.h) / 6)), Math.max(1, Math.floor(Math.min(t.w, t.h) / 6))];
  const count = { n: 0, s: 0, w: 0, e: 0 };
  for (let i = 0; i < (t.seats ?? 4); i++) {
    const side = i < room[0] * 2 ? long[i % 2] : i < (room[0] + room[1]) * 2 ? short[i % 2] : long[i % 2];
    count[side]++;
  }
  const el = h('div', { class: 'seats' + (t.order_id ? ' busy' : ''), 'aria-hidden': 'true' },
    Object.keys(count).map((side) => count[side] > 0 && h('span', { class: side }, Array.from({ length: count[side] }, () => h('i')))));
  placeBox(el, t);
  return el;
}

// Cada zona se reconoce por su nombre y lleva su propio dibujo.
const ZONE_LOOK = [[/entrada|puerta|salida/i, 'door', 'exit'], [/barra/i, 'bar', '🍸'], [/ba[nñ]o|wc/i, 'wc', 'wc'],
  [/escenario|tarima/i, 'stage', '🎤'], [/^dj/i, 'stage', '🎵'],
  [/caja/i, 'till', 'cash'], [/billar/i, 'pool', '🎱'], [/pista/i, 'dance', '⭐'], [/terraza|jard[ií]n/i, 'garden', 'plant'], [/planta/i, 'plant', 'plant'],
  [/vip/i, 'vip', '👑'], [/cocina/i, 'room', '🍔'], [/bodega/i, 'room', '🍾'], [/escalera/i, 'stairs', 'stairs'], [/fuma/i, 'room', '🚬']];
function zoneEl(z) {
  const look = ZONE_LOOK.find(([re]) => re.test(z.name));
  const el = h('div', { class: zoneClass(z) + (look ? ' z-' + look[1] : '') }, look && glyph(look[2]), z.name && h('span', {}, z.name));
  placeBox(el, z);
  return el;
}

function floorMap() {
  return h('div', { class: 'map' },
    areaLayers(S.areas, S.mesas),
    S.zones.map(zoneEl),
    S.mesas.map(seatsEl),
    S.mesas.map((t) => { const el = mesaButton(t, mesaClass(t)); placeBox(el, t); return el; }));
}
function floorCards() {
  const list = [...S.mesas].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }));
  const cards = (ts) => h('div', { class: 'cards' }, ts.map((t) => mesaButton(t, 'card')));
  const rest = list.filter((t) => !S.areas.some((a) => a.name === t.area));
  return h('div', { class: 'groups' }, S.areas.map((a) => {
    const mine = list.filter((t) => t.area === a.name);
    return mine.length > 0 && [h('h3', { vars: { '--z': a.color } }, a.name), cards(mine)];
  }), rest.length > 0 && [S.areas.length > 0 && h('h3', {}, 'Otras'), cards(rest)]);
}

// ---------- editar el plano ----------
// Todo se cambia en el telefono y se manda junto al guardar; cancelar no deja rastro.
// Se edita una plantilla a la vez. Mientras tanto m.area es la clave de la zona, para poder cambiarle el nombre.
async function startEdit() {
  try {
    await loadMesas();
    const r = await api('/api/admin/plans');
    S.edit = { plans: r.plans, live: r.live };
    openPlan(r.plans.find((p) => p.id === r.live) || r.plans[0]);
  } catch (e) { S.edit = null; toast(e.message); }
}
function openPlan(p) {
  const areas = p.areas.map((a) => ({ ...a, k: uid() }));
  Object.assign(S.edit, {
    id: p.id, name: p.name, days: [...p.days], areas,
    mesas: p.mesas.map((m) => ({ ...m, k: uid(), area: (areas.find((a) => a.name === m.area) || { k: '' }).k })),
    zones: p.zones.map((z) => ({ ...z, k: uid() })),
    sel: null, undo: [], dirty: false,
  });
  render();
}
const dropChanges = () => !(S.edit.undo.length || S.edit.dirty) || confirm('¿Salir sin guardar los cambios del plano?');
function stopEdit() {
  if (!dropChanges()) return;
  S.edit = null;
  render();
  refresh();
}
async function saveEdit(btn) {
  const E = S.edit;
  btn.disabled = true;
  let r;
  try {
    r = await api('/api/admin/floor', {
      plan: { id: E.id, name: E.name, days: E.days },
      areas: E.areas.map(({ name, color }) => ({ name, color })),
      mesas: E.mesas.map(({ id, name, area, icon, shape, x, y, w, h: hh, seats }) => ({
        id, name, area: (E.areas.find((a) => a.k === area) || { name: '' }).name, icon, shape, x, y, w, h: hh, seats,
      })),
      zones: E.zones.map(({ name, x, y, w, h: hh }) => ({ name, x, y, w, h: hh })),
    });
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
    return;
  }
  S.edit = null;
  toast(r.plan === r.live ? 'Plano guardado' : `${E.name} guardada; hoy no se usa`);
  go('mesas');
}
async function planAction(what, done) {
  try { await api(`/api/admin/plans/${S.edit.id}/${what}`, {}); } catch (e) { toast(e.message); return; }
  S.edit = null;
  toast(done);
  go('mesas');
}

function floorEditor() {
  const E = S.edit;
  const map = h('div', { class: 'map editing' });
  const tools = h('div', { class: 'tools' });
  const all = () => [...E.zones, ...E.mesas];
  const isZone = (b) => E.zones.includes(b);
  const current = () => all().find((b) => b.k === E.sel);
  const minSize = (b) => (isZone(b) ? 2 : 10);
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  const snapshot = () => JSON.stringify({ mesas: E.mesas, zones: E.zones, areas: E.areas, name: E.name, days: E.days });
  const remember = (snap) => { E.undo.push(snap || snapshot()); if (E.undo.length > 50) E.undo.shift(); };
  const change = (fn) => { remember(); fn(); draw(); };
  const undo = () => {
    if (!E.undo.length) return;
    Object.assign(E, JSON.parse(E.undo.pop()));
    if (!current()) E.sel = null;
    draw();
  };
  const fit = (b) => {
    b.w = clamp(b.w, minSize(b), MAP);
    b.h = clamp(b.h, minSize(b), MAP);
    b.x = clamp(b.x, 0, MAP - b.w);
    b.y = clamp(b.y, 0, MAP - b.h);
  };
  // Primer hueco libre del plano.
  const freeSpot = (w, hh) => {
    for (const gap of [2, 0]) {
      for (let y = gap; y <= MAP - hh; y += GRID) {
        for (let x = gap; x <= MAP - w; x += GRID) {
          if (!all().some((b) => overlaps({ x: x - gap, y: y - gap, w: w + gap * 2, h: hh + gap * 2 }, b))) return { x, y };
        }
      }
    }
    return { x: 42, y: 42 };
  };
  // Cada zona lleva su propia numeracion.
  const nextNumber = (area) => String(Math.max(0, ...E.mesas.filter((m) => m.area === area).map((m) => parseInt(m.name, 10) || 0)) + 1);
  const colorOf = (area) => (E.areas.find((a) => a.k === area) || {}).color || '#f7ece4';
  // De arriba a abajo y de izquierda a derecha.
  const renumber = (area) => change(() => {
    const row = (m) => Math.round((m.y + m.h / 2) / 10);
    E.mesas.filter((m) => m.area === area && /^\d+$/.test(m.name)).sort((a, b) => row(a) - row(b) || a.x - b.x)
      .forEach((m, i) => { m.name = String(i + 1); });
  });
  const add = (list, b) => change(() => {
    const item = { ...b, k: uid(), ...freeSpot(b.w, b.h) };
    list.push(item);
    E.sel = item.k;
  });
  const remove = (b) => {
    if (E.id === E.live && b.id && (S.mesas.find((m) => m.id === b.id) || {}).order_id) { toast('Tiene una cuenta abierta'); return; }
    change(() => {
      E.zones = E.zones.filter((x) => x !== b);
      E.mesas = E.mesas.filter((x) => x !== b);
      E.sel = null;
    });
  };

  const drawMap = () => {
    const sel = current();
    map.replaceChildren(...areaLayers(E.areas, E.mesas), ...E.mesas.map((m) => seatsEl({ ...m, order_id: null })), ...all().map((b) => {
      const zone = isZone(b);
      const clash = !zone && E.mesas.some((o) => o !== b && overlaps(o, b));
      const el = zone ? zoneEl(b) : h('div', { class: mesaClass(b), vars: { '--z': colorOf(b.area) } }, mesaFace({ ...b, order_id: null }));
      if (b === sel) el.classList.add('sel');
      if (clash) el.classList.add('clash');
      el.dataset.k = b.k;
      placeBox(el, b);
      return el;
    }));
    if (sel) {
      const grip = h('div', { class: 'grip', 'data-grip': '1' });
      placeBox(grip, sel);
      map.append(grip);
    }
  };

  const drawTools = () => {
    const b = current();
    const undoBtn = h('button', { class: 'mid', disabled: !E.undo.length, onclick: undo }, glyph('again'), 'Deshacer');
    // Un campo de texto guarda un solo paso de Deshacer, aunque se escriban muchas letras.
    const typing = (attrs, set) => {
      const input = h('input', { autocomplete: 'off', ...attrs });
      let typed = false;
      input.addEventListener('input', () => {
        if (!typed) { remember(); typed = true; undoBtn.disabled = false; }
        set(input.value.trim());
        drawMap();
      });
      return input;
    };
    if (!b) {
      const newMesa = (area) => add(E.mesas, { name: nextNumber(area), area, icon: '', shape: 'sq', w: 16, h: 16, seats: 4 });
      const base = E.id === E.plans[0].id;
      tools.replaceChildren(...[
        h('p', {}, 'Arrastra una mesa para moverla. Tócala para cambiarle la zona, el número o el tamaño.'),
        h('div', { class: 'pick' }, E.areas.length
          ? E.areas.map((a) => h('button', { class: 'zoned', vars: { '--z': a.color }, onclick: () => newMesa(a.k) }, '+ ' + a.name))
          : h('button', { class: 'primary', onclick: () => newMesa('') }, '+ Mesa')),
        undoBtn,
        h('h3', {}, 'Zonas'),
        E.areas.map((a) => h('div', { class: 'arearow', vars: { '--z': a.color } },
          h('button', {
            class: 'tint', 'aria-label': 'Cambiar color de ' + a.name,
            onclick: () => change(() => { a.color = AREA_COLORS[(AREA_COLORS.indexOf(a.color) + 1) % AREA_COLORS.length]; }),
          }),
          typing({ value: a.name, maxLength: 14, 'aria-label': 'Nombre de la zona' }, (v) => { a.name = v; }),
          h('button', { 'aria-label': 'Numerar desde 1 ' + a.name, onclick: () => renumber(a.k) }, '1 2 3'),
          h('button', {
            class: 'icon', 'aria-label': 'Quitar zona ' + a.name,
            onclick: () => {
              if (E.mesas.some((m) => m.area === a.k)) { toast('Primero cambia de zona sus mesas'); return; }
              change(() => { E.areas = E.areas.filter((x) => x !== a); });
            },
          }, glyph('close')))),
        E.areas.length < 12 && h('button', {
          onclick: () => change(() => {
            const color = AREA_COLORS.find((x) => !E.areas.some((a) => a.color === x)) || AREA_COLORS[0];
            E.areas.push({ k: uid(), name: 'Zona ' + (E.areas.length + 1), color });
          }),
        }, '+ Zona'),
        h('h3', {}, 'Plantilla'),
        typing({ value: E.name, maxLength: 20, 'aria-label': 'Nombre de la plantilla' }, (v) => { E.name = v; }),
        base ? h('p', {}, 'Se usa los días que no tengan otra plantilla.') : [
          h('div', { class: 'days' }, DAYS.map(([d, letter, full]) => h('button', {
            class: E.days.includes(d) ? 'on' : '', 'aria-label': full, 'aria-pressed': String(E.days.includes(d)),
            onclick: () => change(() => { E.days = E.days.includes(d) ? E.days.filter((x) => x !== d) : [...E.days, d]; }),
          }, letter))),
          h('p', {}, 'Días en que se pone sola. Cambia a las 6 am.'),
        ],
        E.id && E.id !== E.live && h('button', {
          onclick: () => { if (E.undo.length) toast('Primero guarda los cambios'); else planAction('today', 'Hoy se usa ' + E.name); },
        }, 'Usar hoy'),
        E.id && !base && h('button', { class: 'bad', onclick: () => { if (confirm(`¿Borrar la plantilla ${E.name}?`)) planAction('delete', 'Plantilla borrada'); } }, 'Borrar plantilla'),
        h('h3', {}, 'Agregar al plano'),
        h('div', { class: 'pick' }, ZONES.map(([z, w, hh]) => h('button', { onclick: () => add(E.zones, { name: z, w, h: hh }) }, z || 'Pared')),
          h('button', { onclick: () => add(E.zones, { name: 'Otro', w: 20, h: 10 }) }, 'Otro')),
      ].flat(Infinity).filter(Boolean));
      return;
    }
    const zone = isZone(b);
    const name = typing({ value: b.name, maxLength: zone ? 14 : 12, placeholder: zone ? 'Sin nombre (pared)' : '', 'aria-label': 'Número o nombre' }, (v) => { b.name = v; });
    const size = (label, key) => h('div', { class: 'size' }, h('span', {}, label),
      h('button', { 'aria-label': 'Menos ' + label.toLowerCase(), onclick: () => change(() => { b[key] -= GRID; fit(b); }) }, '−'),
      h('button', { 'aria-label': 'Más ' + label.toLowerCase(), onclick: () => change(() => { b[key] += GRID; fit(b); }) }, '+'));
    tools.replaceChildren(...[
      h('div', { class: 'pair' }, name, h('button', { onclick: () => { E.sel = null; draw(); } }, 'Cerrar')),
      !zone && E.areas.length > 0 && h('div', { class: 'pick' }, E.areas.map((a) => h('button', {
        class: 'zoned' + (b.area === a.k ? ' on' : ''), 'aria-pressed': String(b.area === a.k), vars: { '--z': a.color },
        onclick: () => {
          if (b.area === a.k) return;
          change(() => { if (/^\d+$/.test(b.name)) b.name = nextNumber(a.k); b.area = a.k; });
        },
      }, a.name))),
      !zone && h('div', { class: 'size people' }, h('span', {}, 'Personas'),
        h('button', { 'aria-label': 'Menos personas', disabled: b.seats <= 0, onclick: () => change(() => { b.seats -= 1; }) }, '−'),
        h('b', {}, b.seats),
        h('button', { 'aria-label': 'Más personas', disabled: b.seats >= 40, onclick: () => change(() => { b.seats += 1; }) }, '+')),
      h('div', { class: 'pair' }, size('Ancho', 'w'), size('Alto', 'h')),
      h('div', { class: 'pick' },
        h('button', { onclick: () => change(() => { [b.w, b.h] = [b.h, b.w]; fit(b); }) }, 'Girar'),
        !zone && h('button', { onclick: () => change(() => { b.shape = b.shape === 'round' ? 'sq' : 'round'; }) }, b.shape === 'round' ? 'Cuadrada' : 'Redonda'),
        h('button', { onclick: () => add(zone ? E.zones : E.mesas, { ...b, id: undefined, name: zone ? b.name : nextNumber(b.area) }) }, 'Duplicar'),
        h('button', { class: 'bad', onclick: () => remove(b) }, 'Quitar')),
      !zone && h('div', { class: 'emojis' }, MESA_ICONS.map((em) => h('button', {
        class: em === (b.icon || '') ? 'on' : '', 'aria-label': em ? 'Distintivo ' + em : 'Sin distintivo',
        onclick: () => change(() => { b.icon = em; }),
      }, em ? glyph(em) : '—'))),
      undoBtn,
    ].filter(Boolean));
  };
  const draw = () => { drawMap(); drawTools(); };

  // Los gestos se escuchan en el plano: asi se puede redibujar sin perder el dedo.
  let drag = null;
  map.addEventListener('pointerdown', (e) => {
    if (drag) return;
    const grip = !!e.target.closest('.grip');
    const el = e.target.closest('[data-k]');
    const b = grip ? current() : el && all().find((x) => x.k === el.dataset.k);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (!b) { if (E.sel) { E.sel = null; draw(); } return; }
    e.preventDefault();
    try { map.setPointerCapture(e.pointerId); } catch (err) { /* el dedo ya se levanto */ }
    drag = { id: e.pointerId, b, grip, px: e.clientX, py: e.clientY, from: { ...b }, snap: snapshot(), moved: false };
    if (E.sel !== b.k) { E.sel = b.k; draw(); }
  });
  map.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.px;
    const dy = e.clientY - drag.py;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    const { b, from } = drag;
    const step = (px) => Math.round(px / map.clientWidth * MAP / GRID) * GRID;
    if (drag.grip) {
      b.w = clamp(from.w + step(dx), minSize(b), MAP - b.x);
      b.h = clamp(from.h + step(dy), minSize(b), MAP - b.y);
    } else {
      b.x = clamp(from.x + step(dx), 0, MAP - b.w);
      b.y = clamp(from.y + step(dy), 0, MAP - b.h);
    }
    drawMap();
  });
  const drop = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { b, from, snap } = drag;
    drag = null;
    if (b.x !== from.x || b.y !== from.y || b.w !== from.w || b.h !== from.h) remember(snap);
    draw();
  };
  map.addEventListener('pointerup', drop);
  map.addEventListener('pointercancel', drop);

  draw();
  const save = h('button', { class: 'primary', onclick: () => saveEdit(save) }, 'Guardar');
  return h('div', { class: 'floor' },
    h('div', { class: 'top' },
      h('button', { class: 'icon', 'aria-label': 'Salir sin guardar', onclick: stopEdit }, glyph('close')),
      h('h1', {}, 'Editar plano'), save),
    h('div', { class: 'chips plans' }, E.plans.map((p) => h('button', {
      class: p.id === E.id ? 'on' : '', 'aria-pressed': String(p.id === E.id),
      onclick: () => { if (p.id !== E.id && dropChanges()) openPlan(p); },
    }, p.name, p.id === E.live && h('small', {}, 'hoy'))),
    E.id ? h('button', {
      class: 'split',
      onclick: () => {
        // Parte de lo que se esta viendo, para no empezar de cero.
        if (E.undo.length) { toast('Primero guarda los cambios'); return; }
        Object.assign(E, { id: null, name: 'Plantilla ' + (E.plans.length + 1), days: [], sel: null, undo: [], dirty: true });
        render();
      },
    }, '+ Plantilla') : h('button', { class: 'on' }, 'Nueva')),
    h('div', { class: 'edit-body' }, h('div', { class: 'map-wrap' }, map), tools));
}

// ---------- formularios ----------
function swatches(list, current, onpick) {
  let chosen = current;
  const grid = h('div', { class: 'swatches' });
  const draw = () => grid.replaceChildren(...list.map((c) => h('button', {
    type: 'button',
    class: c === chosen ? 'on' : '',
    vars: { '--c': c },
    onclick: () => { chosen = c; draw(); if (onpick) onpick(c); },
  })));
  draw();
  return { el: grid, get: () => chosen };
}

function formModal(title, fields, val, save, after) {
  const get = {};
  const field = (f) => {
    const cur = val[f.k];
    if (f.type === 'check') {
      const box = h('input', { type: 'checkbox', checked: cur !== 0 && cur !== false });
      get[f.k] = () => box.checked;
      return h('label', { class: 'check' }, box, f.label);
    }
    if (f.type === 'emoji') {
      let chosen = cur || '';
      const grid = h('div', { class: 'emojis' });
      const draw = () => grid.replaceChildren(...(f.list || PRODUCT_ICONS).map((em) => h('button', {
        type: 'button', class: em === chosen ? 'on' : '', onclick: () => { chosen = em; draw(); },
      }, em ? glyph(em) : '—')));
      draw();
      get[f.k] = () => chosen;
      return [h('label', {}, f.label), grid];
    }
    if (f.type === 'color') {
      const sw = swatches(COLORS, cur || COLORS[0]);
      get[f.k] = sw.get;
      return [h('label', {}, f.label), sw.el];
    }
    if (f.type === 'select') {
      const sel = h('select', {}, f.options.map(([v, t]) => h('option', { value: String(v), selected: String(v) === String(cur) }, t)));
      get[f.k] = () => sel.value;
      return [h('label', {}, f.label), sel];
    }
    const input = h('input', {
      type: f.type === 'pin' ? 'password' : 'text',
      inputMode: f.type === 'money' ? 'decimal' : (f.type === 'number' || f.type === 'pin') ? 'numeric' : 'text',
      maxLength: f.type === 'pin' ? 4 : (f.max || 60),
      autocomplete: 'off',
      placeholder: f.hint || '',
      value: cur == null ? '' : String(cur),
    });
    get[f.k] = () => input.value.trim();
    return [h('label', {}, f.label), input];
  };
  openModal((m) => [
    head(title, () => m.close()),
    fields.map(field),
    h('button', {
      class: 'primary add',
      onclick: async () => {
        const out = { id: val.id };
        for (const f of fields) out[f.k] = get[f.k]();
        try {
          await save(out);
          m.close();
          if (after) await after();
          else { await loadAdmin(); await loadCatalog(); render(); }
        } catch (e) { toast(e.message); }
      },
    }, 'Guardar'),
  ]);
}

function editProduct(p) {
  const cats = S.admin.data.categories.filter((c) => c.active || c.id === p.category_id);
  if (!cats.length) { toast('Primero crea una categoría'); return; }
  formModal(p.id ? 'Producto' : 'Nuevo producto', [
    { k: 'name', label: 'Nombre', max: 40 },
    { k: 'price', label: 'Precio', type: 'money' },
    { k: 'category_id', label: 'Categoría', type: 'select', options: cats.map((c) => [c.id, c.name]) },
    { k: 'icon', label: 'Ícono', type: 'emoji' },
    { k: 'stock', label: 'Stock (vacío = libre)', type: 'number' },
    { k: 'station', label: 'Se prepara en', type: 'select', options: [['', 'Lo mismo que su categoría'], ...STATIONS] },
    { k: 'active', label: 'Se vende', type: 'check' },
  ], { ...p, price: p.id ? p.price_cents / 100 : '', category_id: p.category_id || cats[0].id },
  (out) => api('/api/admin/products', out));
}

// Todos los precios en una sola lista; la casilla dice si se vende.
function priceList(groups) {
  const rows = [];
  const list = groups.map(([c, prods]) => [h('h3', {}, c.name), prods.map((p) => {
    const on = h('input', { type: 'checkbox', checked: !!p.active, 'aria-label': 'Se vende ' + p.name });
    const price = h('input', { inputMode: 'decimal', maxLength: 9, autocomplete: 'off', value: String(p.price_cents / 100), 'aria-label': 'Precio de ' + p.name });
    rows.push({ p, on, price });
    return h('div', { class: 'price' }, h('label', {}, on, p.name), price);
  })]);
  const save = h('button', {
    class: 'primary add',
    onclick: async () => {
      const changed = rows.filter(({ p, on, price }) => on.checked !== !!p.active || price.value.trim() !== String(p.price_cents / 100));
      const wrong = changed.find(({ price }) => !/^\d+(\.\d{1,2})?$/.test(price.value.trim()));
      if (wrong) { toast('Revisa el precio de ' + wrong.p.name); wrong.price.focus(); return; }
      save.disabled = true;
      try {
        for (const { p, on, price } of changed) {
          await api('/api/admin/products', { id: p.id, name: p.name, icon: p.icon, category_id: p.category_id, stock: p.stock, price: price.value.trim(), active: on.checked });
          p.price_cents = Math.round(Number(price.value) * 100);
          p.active = on.checked ? 1 : 0;
        }
        S.admin.prices = false;
        toast(changed.length ? 'Precios guardados' : 'Sin cambios');
        await loadAdmin();
        await loadCatalog();
        render();
      } catch (e) { save.disabled = false; toast(e.message); }
    },
  }, 'Guardar precios');
  return [h('p', { class: 'note' }, 'Quita la palomita a lo que no vendes.'), list,
    h('div', { class: 'savebar' }, h('button', { class: 'add', onclick: () => { S.admin.prices = false; render(); } }, 'Cancelar'), save)];
}

function editCategory(c) {
  formModal(c.id ? 'Categoría' : 'Nueva categoría', [
    { k: 'name', label: 'Nombre', max: 30 },
    { k: 'icon', label: 'Ícono', type: 'emoji' },
    { k: 'color', label: 'Color', type: 'color' },
    { k: 'station', label: 'Se prepara en', type: 'select', options: STATIONS },
    { k: 'notes', label: 'Comentarios rápidos, separados por coma', max: 400, hint: 'Sin hielo, Poco hielo, Con limón' },
    { k: 'sort', label: 'Orden', type: 'number' },
    { k: 'active', label: 'Visible', type: 'check' },
  ], { sort: 0, ...c }, (out) => api('/api/admin/categories', out));
}

function editUser(u) {
  formModal(u.id ? 'Persona' : 'Nueva persona', [
    { k: 'name', label: 'Nombre', max: 30 },
    { k: 'role', label: 'Puesto', type: 'select', options: [['mesero', 'Mesero'], ['prep', 'Prepara (barra o cocina)'], ['admin', 'Encargado']] },
    { k: 'pin', label: u.id ? 'PIN nuevo (vacío = no cambia)' : 'PIN de 4 números', type: 'pin' },
    { k: 'active', label: 'Puede entrar', type: 'check' },
  ], { ...u, role: u.prep ? 'prep' : u.role || 'mesero' }, (out) => api('/api/admin/users', out));
}

// ---------- pantallas ----------
const views = {
  loading: () => h('div', { class: 'center' }, h('p', {}, 'Cargando…')),

  down: () => h('div', { class: 'center' },
    glyph('signal', 'hero-ico'),
    h('h1', {}, 'Sin conexión'),
    h('p', {}, 'Revisa el internet. Reintentando…')),

  setup: () => {
    const code = h('input', { type: 'password', maxLength: 80, autocomplete: 'off' });
    const bar = h('input', { maxLength: 40, placeholder: 'Mi Bar' });
    const name = h('input', { maxLength: 30, autocomplete: 'off' });
    const pin = h('input', { type: 'password', inputMode: 'numeric', maxLength: 4, autocomplete: 'off' });
    const key = h('input', { maxLength: 64, autocomplete: 'off', placeholder: 'mínimo 8 caracteres' });
    const msg = h('div', { class: 'msg' });
    return h('div', { class: 'center' },
      h('div', { class: 'wordmark' }, 'Mesaenfa'),
      h('h1', {}, S.noVolume ? 'Falta guardar los datos' : 'Primera vez'),
      S.noVolume ? h('p', {}, 'En Railway: clic derecho en el servicio, Attach volume, ruta /data. Luego vuelve a abrir esta página.') :
      h('div', { class: 'form' },
        S.setupCode && [h('label', {}, 'Código de instalación'), code],
        h('label', {}, 'Nombre del bar'), bar,
        h('label', {}, 'Tu nombre (encargado)'), name,
        h('label', {}, 'Tu PIN de 4 números'), pin,
        h('label', {}, 'Clave del bar (se pide una vez en cada teléfono nuevo)'), key,
        h('button', {
          class: 'primary',
          onclick: async () => {
            try {
              const r = await api('/api/setup', {
                setup_code: code.value, bar_name: bar.value, name: name.value, pin: pin.value, bar_code: key.value,
              });
              S.me = r.me;
              S.bar = r.bar_name;
              applyTheme();
              enter();
            } catch (e) { msg.textContent = e.message; }
          },
        }, 'Empezar'),
        msg));
  },

  device: () => {
    const key = h('input', { type: 'password', maxLength: 64, autocomplete: 'off' });
    const msg = h('div', { class: 'msg' });
    return h('div', { class: 'center' },
      h('div', { class: 'wordmark' }, S.bar),
      h('p', {}, 'Teléfono nuevo. Escribe la clave del bar'),
      h('div', { class: 'form' },
        key,
        h('button', {
          class: 'primary',
          onclick: async () => {
            try {
              await api('/api/device', { code: key.value });
              start();
            } catch (e) { msg.textContent = e.message; }
          },
        }, 'Autorizar'),
        msg));
  },

  login: () => h('div', { class: 'center enter' },
    h('div', { class: 'wordmark' }, S.bar),
    h('p', {}, 'Escribe tu PIN'),
    pinPad(async (pin) => {
      try {
        const r = await api('/api/login', { pin });
        S.me = r.me;
        enter();
      } catch (e) {
        if (e.data && e.data.need_device) { show('device'); return; }
        throw e;
      }
    }),
    h('p', { class: 'made' }, 'Mesaenfa')),

  mesas: () => {
    if (S.edit) return floorEditor();
    const busy = S.mesas.filter((t) => t.order_id);
    const open = busy.reduce((s, t) => s + t.total_cents, 0);
    const admin = S.me.role === 'admin';
    const tab = (key, label, ico) => h('button', {
      class: S.floorView === key ? 'on' : '',
      'aria-pressed': String(S.floorView === key),
      onclick: () => {
        S.floorView = key;
        try { localStorage.setItem('floorView', key); } catch (e) { /* sin espacio */ }
        render();
      },
    }, glyph(ico), label);
    return h('div', { class: 'floor' },
      h('div', { class: 'top' },
        h('div', { class: 'wordmark' }, S.bar),
        h('button', { class: 'icon', 'aria-label': `Preparación, ${S.prepCount} rondas`, onclick: () => go('prep') }, glyph('bell'), S.prepCount > 0 && h('i', { class: 'dot' }, S.prepCount)),
        admin && h('button', { class: 'icon', 'aria-label': 'Administrar', onclick: () => go('admin') }, glyph('gear')),
        h('button', { class: 'icon', 'aria-label': 'Salir', onclick: logout }, glyph('exit'))),
      S.offline && h('div', { class: 'offline' }, 'Sin conexión: puedes seguir tomando pedidos'),
      admin && S.noVolume && h('div', { class: 'offline' }, 'Falta el Volume en Railway: los datos se borran al actualizar'),
      h('div', { class: 'strip' },
        h('span', { class: 'grow' }, S.me.name),
        h('span', {}, h('b', {}, busy.length), ` de ${S.mesas.length} ocupadas`),
        open > 0 && h('span', { class: 'hot' }, h('b', {}, money(open)))),
      pushBar(),
      h('div', { class: 'switch' }, tab('mapa', 'Mapa', 'plan'), tab('tarjetas', 'Tarjetas', 'grid')),
      S.floorView === 'mapa' && legend(S.areas.filter((a) => S.mesas.some((t) => t.area === a.name))),
      S.floorView === 'tarjetas' ? floorCards() : h('div', { class: 'map-wrap' }, floorMap()),
      admin && S.floorView === 'mapa' && h('div', { class: 'edit-link' },
        h('button', { class: 'mid', onclick: startEdit }, glyph('move'), 'Editar plano')));
  },

  prep: () => {
    const list = S.prep.map((r) => {
      const items = r.items.filter(inStation);
      return { r, items, live: items.filter((i) => !i.cancelled) };
    }).filter((x) => x.live.length);
    const sum = groupItems(list.flatMap((x) => x.live)).sort((a, b) => b.qty - a.qty);
    return h('div', { class: 'prep' },
      h('div', { class: 'top' },
        h('button', { class: 'icon', 'aria-label': 'Ir a las mesas', onclick: () => go('mesas') }, glyph('back')),
        h('h1', {}, 'Preparación', h('small', {}, list.length === 1 ? '1 ronda' : `${list.length} rondas`)),
        h('select', {
          class: 'station', 'aria-label': 'Qué se prepara aquí',
          onchange: (e) => { S.station = e.target.value; try { localStorage.setItem('station', S.station); } catch (err) { /* sin espacio */ } render(); },
        }, [['todo', 'Todo'], ['barra', 'Barra'], ['cocina', 'Cocina']].map(([v, l]) => h('option', { value: v, selected: v === S.station }, l)))),
      S.offline && h('div', { class: 'offline' }, 'Sin conexión: puede faltar algún pedido'),
      list.length > 1 && h('div', { class: 'sum' }, h('span', {}, 'En total'), sum.map((g) => h('span', {}, h('b', {}, g.qty), ' ' + g.name, g.note && h('small', { class: 'nt' }, g.note)))),
      list.length ? h('div', { class: 'tickets' }, list.map(({ r, items, live }) => {
        const late = Date.now() - r.created_at > LATE_MIN * 60000;
        return h('article', { class: 'tk' + (late ? ' late' : '') },
          h('header', {}, h('b', {}, mesaLabel(r.mesa_name), r.customer && h('i', {}, r.customer)), h('span', { class: 'when' }, since(r.created_at)),
            h('small', {}, `Ronda ${r.number}, ${r.by_name}${r.paid ? ', ya pagó' : ''}`)),
          groupItems(items).map((g) => (g.cancelled
            ? h('div', { class: 'ritem gone' }, h('b', {}, g.qty), h('span', {}, g.name, h('small', {}, 'Cancelado')))
            : h('button', { class: 'ritem', 'aria-label': `Listo ${g.qty} ${g.name}`, onclick: () => mark(g.items, r.by_name) },
              h('b', {}, g.qty), h('span', {}, g.name, g.note && h('small', { class: 'nt' }, g.note)), h('i', { class: 'box' })))),
          h('button', { class: 'primary mid', onclick: () => mark(live, r.by_name) }, glyph('check'), 'Todo listo'));
      })) : h('div', { class: 'empty' }, 'Nada por preparar'));
  },

  mesa: () => {
    const ls = lines();
    const d = draft();
    const count = countOf(d);
    const total = ls.reduce((s, l) => s + l.amount_cents, 0);
    const act = d.find((l) => l.k === S.act);
    const left = ((S.order && S.order.rounds) || []).flatMap((r) => r.items).filter((i) => !i.delivered_at).length;
    const newOf = (pid) => countOf(d.filter((l) => l.p === pid));
    const sentOf = (pid) => countOf(ls.filter((l) => l.product_id === pid));
    const cats = shownCats();
    const prods = shownProducts();
    const popped = S.lastTap && Date.now() - S.lastTap.at < 250 ? S.lastTap.id : null;
    const waiting = pendingCount();
    // Cuantos van en este pedido de cada categoria, para verlo sin entrar a cada una.
    const inCat = (cid) => d.reduce((n, l) => {
      const p = S.catalog.products.find((x) => x.id === l.p);
      return n + (p && p.category_id === cid ? l.qty : 0);
    }, 0);
    return h('div', { class: 'order' },
      h('div', { class: 'order-main' },
        h('div', { class: 'top' },
          h('button', { class: 'icon', 'aria-label': 'Volver a las mesas', onclick: leaveMesa }, glyph('back')),
          h('h1', {}, labelOf(S.mesa),
            h('small', {}, S.order ? `${S.order.opened_name}, hace ${since(S.order.opened_at)}` : 'Cuenta nueva')),
          roundItems().length > 0 && h('button', { class: 'again', onclick: roundDialog }, glyph('again'), 'Otra ronda')),
        h('button', { class: 'name' + (customerHere() ? '' : ' none'), onclick: askName }, glyph('user'), customerHere() || 'Agregar nombre'),
        S.offline && h('div', { class: 'offline' },
          waiting ? `Sin conexión: ${waiting} por enviar` : 'Sin conexión'),
        prods.length
          ? h('div', { class: 'prods' }, prods.map((p) => {
            const mine = newOf(p.id);
            const sent = sentOf(p.id);
            return h('div', { class: 'prod' + (mine ? ' has' : '') + (popped === p.id ? ' pop' : ''), vars: { '--c': catColor(p.category_id) } },
              h('button', { class: 'hit', 'aria-label': `Agregar ${p.name}`, onclick: () => addProduct(p.id) },
                glyph(p.icon),
                h('span', { class: 'nm' }, p.name),
                h('span', { class: 'pr' }, money(p.price_cents), sent > 0 && h('small', {}, `van ${sent}`)),
                p.stock != null && p.stock <= 5 && h('span', { class: 'left' }, p.stock > 0 ? `Quedan ${p.stock}` : 'Agotado')),
              mine > 0 && h('span', { class: 'badge' }, mine),
              mine > 0 && h('button', { class: 'minus', 'aria-label': `Quitar ${p.name}`, onclick: () => lessProduct(p.id) }, '−'));
          }))
          : h('div', { class: 'empty' }, 'Todavía no hay productos. El encargado los agrega en Administrar.'),
        h('div', { class: 'dock' },
          act && notesFor(act.p).length > 0 && h('div', { class: 'notes' }, h('b', {}, `${act.qty} ${act.name}`), h('div', { class: 'chips' }, noteChips(act))),
          h('div', { class: 'cats' }, cats.map((c) => {
            const n = c.id === TOP ? 0 : inCat(c.id);
            return h('button', {
              class: c.id === S.cat ? 'on' : '',
              vars: { '--c': c.color || S.accent },
              onclick: () => { S.cat = c.id; render(); window.scrollTo(0, 0); },
            }, glyph(c.icon), h('span', {}, c.name), n > 0 && h('i', {}, n));
          })),
          (count > 0 || ls.length > 0) && h('div', { class: 'bill' + (count ? ' two' : '') },
            h('button', { class: 'see', onclick: accountSheet },
              h('span', {}, 'Cuenta', left > 0 && h('small', {}, `faltan ${left}`)), h('b', {}, money(total))),
            count > 0 && h('button', { class: 'primary send', onclick: sendDraft },
              h('span', { class: 'count' }, count), h('span', {}, 'Enviar'))))),
      h('aside', { class: 'side' }, accountBody(null)));
  },

  admin: () => {
    const A = S.admin;
    const d = A.data;
    const tabs = [['productos', 'Productos'], ['categorias', 'Categorías'],
      ['personal', 'Personal'], ['corte', 'Corte'], ['sistema', 'Sistema']];
    const item = (ico, title, sub, right, off, onclick, color) => h('button', {
      class: 'item' + (off ? ' off' : ''), onclick, vars: color ? { '--c': color } : null,
    },
    ico != null && glyph(ico, 'ico'),
    h('span', { class: 'nm' }, title, sub && h('small', {}, sub)),
    right && h('span', {}, right));
    const catOf = (cid) => d.categories.find((c) => c.id === cid) || {};

    const panels = {
      productos: () => {
        const groups = d.categories.map((c) => [c, d.products.filter((p) => p.category_id === c.id)]).filter(([, list]) => list.length);
        if (A.prices) return priceList(groups);
        return [
          h('button', { class: 'primary add', onclick: () => editProduct({}) }, '+ Producto'),
          h('button', { class: 'add', onclick: () => { A.prices = true; render(); } }, 'Cambiar precios'),
          groups.map(([c, list]) => [h('h3', {}, c.name), list.map((p) => item(p.icon, p.name,
            p.stock != null ? `stock ${p.stock}` : null, money(p.price_cents), !p.active, () => editProduct(p), c.color))]),
        ];
      },
      categorias: () => [
        h('button', { class: 'primary add', onclick: () => editCategory({}) }, '+ Categoría'),
        d.categories.map((c) => item(c.icon, c.name, null, null, !c.active, () => editCategory(c), c.color)),
      ],
      personal: () => [
        h('button', { class: 'primary add', onclick: () => editUser({}) }, '+ Persona'),
        d.users.map((u) => item(u.role === 'admin' ? 'key' : 'user', u.name,
          u.role === 'admin' ? 'Encargado' : u.prep ? 'Prepara' : 'Mesero', null, !u.active, () => editUser(u))),
      ],
      corte: () => {
        const r = A.report;
        if (!r) return h('div', { class: 'empty' }, 'Cargando…');
        const date = h('input', {
          type: 'date',
          value: r.date,
          onchange: async () => { try { await loadReport(date.value); render(); } catch (e) { toast(e.message); } },
        });
        return [
          date,
          h('div', { class: 'sold' },
            h('span', {}, 'Vendido'),
            h('b', {}, money(r.total_cents)),
            h('small', {}, r.count ? `${r.count === 1 ? '1 cuenta' : r.count + ' cuentas'}, promedio ${money(Math.round(r.total_cents / r.count))}` : 'Sin cuentas cobradas')),
          r.by_method.map((m) => h('div', { class: 'stat' },
            h('span', {}, m.method, h('small', {}, m.count === 1 ? '1 cuenta' : `${m.count} cuentas`)),
            h('span', {}, money(m.total_cents)))),
          h('div', { class: 'stat' },
            h('span', {}, 'Cuentas abiertas ahora', h('small', {}, r.open.count === 1 ? '1 mesa' : `${r.open.count} mesas`)),
            h('span', {}, money(r.open.total_cents))),
          h('button', {
            class: 'add',
            onclick: async () => {
              try { showPrint(await api('/api/admin/report/print', { date: r.date })); } catch (e) { toast(e.message); }
            },
          }, 'Ver e imprimir corte'),
          r.by_waiter.length > 0 && [h('h3', {}, 'Por mesero'), r.by_waiter.map((w) => h('div', { class: 'stat' },
            h('span', {}, w.name, h('small', {}, w.count === 1 ? '1 cuenta' : `${w.count} cuentas`)), h('span', {}, money(w.total_cents))))],
          h('h3', {}, 'Productos vendidos'),
          r.by_product.length ? r.by_product.map((p) => h('div', { class: 'stat' },
            h('span', {}, `${p.qty} × ${p.name}`), h('span', {}, money(p.amount_cents))))
            : h('div', { class: 'empty' }, 'Sin ventas'),
          h('h3', {}, `Cancelaciones (${r.cancelled.length})`),
          r.cancelled.map((x) => h('div', { class: 'stat' },
            h('span', {}, x.name, h('small', {}, `${x.mesa_name} · ${x.by_name || ''} · ${hour(x.at)}`)),
            h('span', {}, money(x.price_cents)))),
          h('h3', {}, 'Movimientos'),
          r.log.map((x) => h('div', { class: 'stat' },
            h('span', {}, x.detail || x.action,
              h('small', {}, `${x.action.replace(/_/g, ' ')} · ${x.by_name || 'sin sesión'} · ${hour(x.at)}`)))),
        ];
      },
      sistema: () => {
        const s = d.settings;
        const bar = h('input', { maxLength: 40, value: s.bar_name });
        const accent = swatches(COLORS, s.accent, (c) => { S.accent = c; applyTheme(); });
        const footer = h('input', { maxLength: 60, value: s.ticket_footer });
        const header = h('input', { maxLength: 90, value: s.ticket_header, placeholder: 'Dirección, teléfono o Instagram' });
        const tip = h('input', { type: 'checkbox', checked: s.ticket_tip === '1' });
        const key = h('input', { maxLength: 64, autocomplete: 'off', placeholder: 'vacío = no cambia' });
        const host = h('input', { maxLength: 60, value: s.printer_host, placeholder: 'vacío = imprimir desde el teléfono', autocomplete: 'off' });
        const port = h('input', { inputMode: 'numeric', value: s.printer_port });
        const cols = h('select', {},
          h('option', { value: '48', selected: s.printer_cols !== '32' }, '80 mm'),
          h('option', { value: '32', selected: s.printer_cols === '32' }, '58 mm'));
        const save = async () => {
          await api('/api/admin/settings', {
            bar_name: bar.value, accent: accent.get(), ticket_footer: footer.value, ticket_header: header.value, ticket_tip: tip.checked, bar_code: key.value,
            printer_host: host.value, printer_port: port.value, printer_cols: cols.value,
          });
          await loadAdmin();
        };
        return [
          h('label', {}, 'Nombre del bar'), bar,
          h('label', {}, 'Color'), accent.el,
          h('h3', {}, 'Ticket'),
          h('label', {}, 'Debajo del nombre'), header,
          h('label', {}, 'Despedida'), footer,
          h('label', { class: 'check' }, tip, 'Sugerir propina de 10 y 15%'),
          h('label', {}, 'Papel del ticket'), cols,
          h('h3', {}, 'Seguridad'),
          h('label', {}, 'Cambiar la clave del bar'), key,
          h('h3', {}, 'Teléfonos autorizados'),
          d.devices.map((dev) => h('div', { class: 'stat' },
            h('span', {}, dev.label + (dev.current ? ' (este)' : ''),
              h('small', {}, `alta ${day(dev.created_at)} · visto ${day(dev.last_seen)}`)),
            !dev.current && h('button', {
              class: 'bad',
              onclick: async () => {
                if (!confirm(`¿Quitar "${dev.label}"? Tendrá que poner la clave del bar otra vez.`)) return;
                try { await api(`/api/admin/devices/${dev.id}/revoke`, {}); await loadAdmin(); render(); } catch (e) { toast(e.message); }
              },
            }, 'Quitar'))),
          h('h3', {}, 'Impresora de red (opcional)'),
          h('label', {}, 'Dirección'), host,
          h('label', {}, 'Puerto'), port,
          h('button', {
            class: 'primary add',
            onclick: async () => { try { await save(); toast('Guardado ✓'); render(); } catch (e) { toast(e.message); } },
          }, 'Guardar'),
          h('button', {
            class: 'add',
            onclick: async () => {
              try { await save(); showPrint(await api('/api/admin/print-test', {})); } catch (e) { toast(e.message); }
            },
          }, 'Ver ticket de prueba'),
        ];
      },
    };

    return h('div', {},
      h('div', { class: 'top' },
        h('button', { class: 'icon', 'aria-label': 'Volver a las mesas', onclick: () => go('mesas') }, glyph('back')),
        h('h1', {}, 'Administrar')),
      h('div', { class: 'tabs' }, tabs.map(([k, label]) => h('button', {
        class: A.tab === k ? 'on' : '',
        onclick: async () => {
          A.tab = k;
          if (k === 'corte') { try { await loadReport(A.report && A.report.date); } catch (e) { toast(e.message); } }
          render();
        },
      }, label))),
      h('div', { class: 'panel' }, panels[A.tab]()));
  },
};

setInterval(() => { if ((S.view === 'mesas' || S.view === 'prep') && !S.edit && !modals.length && !document.hidden) render(); }, 30000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { /* sin copia local */ });

render();
start();
