// Plano del bar: zonas con su propia numeracion y plantillas por dia de la semana.
// Cada plantilla (tabla plans) guarda su acomodo completo. La tabla mesas siempre tiene
// el acomodo que esta en uso: al cambiar de dia se copia ahi la plantilla que toca.
const { db, tx, getSecret, setSetting } = require('./db');

const DAY_CUT_HOUR = 6;             // el "dia" del bar termina a las 6 am
const AREAS = [['Techo', '#4cc9f0'], ['Periqueras', '#ffb020'], ['Pasto', '#7bd88f']];

const barDay = (ms) => new Date(ms - DAY_CUT_HOUR * 3600 * 1000);
function businessDate(ms) {
  const d = barDay(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// "1" de la zona Techo se lee "Techo 1"; sin zona, "Mesa 1"; "Barra" se queda igual.
function mesaLabel(name, area) {
  return /^\d+$/.test(name) ? `${area || 'Mesa'} ${name}` : name;
}
// Lo mismo en SQL. Una cuenta cerrada conserva el nombre que tenia la mesa ese dia.
const LABEL = `COALESCE(o.mesa_label, CASE WHEN m.name <> '' AND m.name NOT GLOB '*[^0-9]*'
  THEN (CASE WHEN m.area = '' THEN 'Mesa' ELSE m.area END) || ' ' || m.name ELSE m.name END)`;

function parse(json, fallback) {
  try { return JSON.parse(json) || fallback; } catch (e) { return fallback; }
}

function plans() {
  return db.prepare('SELECT * FROM plans ORDER BY id').all().map((p) => ({
    id: p.id, name: p.name, days: p.days ? p.days.split(',').map(Number) : [], ...parse(p.data, { mesas: [], areas: [], zones: [] }),
  }));
}
const livePlanId = () => Number(getSecret('live_plan')) || 0;

// La que se eligio a mano para hoy; si no, la de este dia; si no, la primera.
function planOfToday(list, now) {
  const picked = parse(getSecret('plan_today'), {});
  return (picked.date === businessDate(now) && list.find((p) => p.id === picked.plan))
    || list.find((p) => p.days.includes(barDay(now).getDay())) || list[0];
}

// Copia una plantilla a las mesas en uso. Nada se borra: la mesa que no esta en ella se
// desactiva, y si tiene cuenta abierta se sigue viendo hasta que se cobre.
function apply(plan) {
  db.prepare('UPDATE mesas SET active = 0').run();
  const set = db.prepare('UPDATE mesas SET name=?, area=?, icon=?, shape=?, x=?, y=?, w=?, h=?, seats=?, sort=?, active=1 WHERE id=?');
  plan.mesas.forEach((m, i) => set.run(m.name, m.area, m.icon, m.shape, m.x, m.y, m.w, m.h, m.seats, i, m.id));
  setSetting('secret_zones', JSON.stringify(plan.zones));
  setSetting('secret_live_plan', plan.id);
}

// Pone la plantilla que toca. Devuelve true si cambio.
function refreshPlan(now = Date.now()) {
  const plan = planOfToday(plans(), now);
  if (!plan || plan.id === livePlanId()) return false;
  tx(() => apply(plan));
  return true;
}

function liveMesas() {
  return db.prepare('SELECT id, name, area, icon, shape, x, y, w, h, seats FROM mesas WHERE active = 1 ORDER BY sort, id').all();
}
function saveData(planId, { mesas, areas, zones }) {
  db.prepare('UPDATE plans SET data = ? WHERE id = ?').run(JSON.stringify({ mesas, areas, zones }), planId);
}

function start() {
  const live = plans().find((p) => p.id === livePlanId());
  if (live) {
    // Si una version anterior del programa movio las mesas, la plantilla en uso toma ese acomodo.
    saveData(live.id, { mesas: liveMesas(), areas: live.areas, zones: parse(getSecret('zones'), []) });
  } else if (!plans().length) {
    // Primera vez: el acomodo de siempre, repartido en las tres zonas del local.
    tx(() => {
      const mesas = liveMesas();
      const next = {};
      mesas.sort((a, b) => Math.round((a.y + a.h / 2) / 10) - Math.round((b.y + b.h / 2) / 10) || a.x - b.x);
      for (const m of mesas) {
        m.area = AREAS[m.y + m.h / 2 < 24 ? 0 : m.x + m.w / 2 >= 78 ? 1 : 2][0];
        if (/^\d+$/.test(m.name)) m.name = String(next[m.area] = (next[m.area] || 0) + 1);
      }
      const plan = { name: 'Normal', mesas, areas: AREAS.map(([name, color]) => ({ name, color })), zones: parse(getSecret('zones'), []) };
      plan.id = Number(db.prepare("INSERT INTO plans(name, days, data) VALUES(?, '', '{}')").run(plan.name).lastInsertRowid);
      saveData(plan.id, plan);
      apply(plan);
    });
  }
  refreshPlan();
}
start();

module.exports = { LABEL, mesaLabel, businessDate, DAY_CUT_HOUR, plans, planOfToday, livePlanId, apply, refreshPlan, saveData, parse };
