// Respaldo diario automatico de la base de datos en data/backups (conserva 30).
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR } = require('./db');

const DIR = path.join(DATA_DIR, 'backups');
const KEEP = 30;

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function run() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, `barpos-${today()}.db`);
    if (!fs.existsSync(file)) {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      console.log('Respaldo creado:', file);
    }
    const old = fs.readdirSync(DIR).filter((f) => /^barpos-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - KEEP))) fs.unlinkSync(path.join(DIR, f));
  } catch (e) {
    console.error('Fallo el respaldo:', e.message);
  }
}

function start() {
  run();
  setInterval(run, 60 * 60 * 1000).unref();
}

module.exports = { start };
