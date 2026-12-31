// Tickets. Cada ticket es una lista de bloques que se dibuja de dos formas:
//  - en ESC/POS, para una termica de red (este archivo)
//  - en HTML, para verlo en pantalla o imprimirlo desde el telefono (public/app.js)
//
// Bloques: { t: 'brand', s }            nombre del bar
//          { t: 'center', s, bold }     renglon centrado
//          { t: 'big', s }              renglon grande centrado
//          { t: 'lr', l, r, bold }      izquierda / derecha
//          { t: 'cols' }                encabezado de la lista de productos
//          { t: 'item', qty, name, unit, amount }
//          { t: 'total', l, r }         total destacado
//          { t: 'rule' } { t: 'double' } { t: 'gap' }
const net = require('net');

function money(cents) {
  return '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const two = (n) => String(n).padStart(2, '0');
function fmtDay(ms) {
  const d = new Date(ms);
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
}
function fmtHour(ms) {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

function header(settings) {
  const out = [{ t: 'brand', s: settings.bar_name }];
  if (settings.ticket_header) out.push({ t: 'center', s: settings.ticket_header });
  return out;
}

function ticketCuenta(order, settings) {
  const paid = order.status === 'paid';
  const when = paid ? order.closed_at : Date.now();
  const pieces = order.lines.reduce((s, l) => s + l.qty, 0);
  const out = [
    ...header(settings),
    { t: 'gap' },
    { t: 'big', s: order.mesa_name },
    ...(order.customer ? [{ t: 'center', s: 'A nombre de ' + order.customer, bold: true }] : []),
    { t: 'center', s: paid ? 'RECIBO DE PAGO' : 'CUENTA', bold: true },
    { t: 'rule' },
    { t: 'lr', l: 'Folio ' + String(order.id).padStart(5, '0'), r: fmtDay(when) },
    { t: 'lr', l: 'Atendió ' + order.opened_name, r: `${fmtHour(order.opened_at)} - ${fmtHour(when)}` },
    { t: 'rule' },
    { t: 'cols' },
    ...order.lines.map((l) => ({ t: 'item', qty: l.qty, name: l.name, unit: money(l.price_cents), amount: money(l.amount_cents) })),
    { t: 'rule' },
    { t: 'lr', l: pieces === 1 ? '1 producto' : `${pieces} productos`, r: '' },
    { t: 'total', l: 'TOTAL', r: money(order.total_cents) },
  ];
  if (paid) {
    const several = order.payments.length > 1;
    for (const p of order.payments) {
      out.push(several ? { t: 'lr', l: p.method, r: money(p.amount_cents) } : { t: 'lr', l: 'Pago', r: p.method });
      if (p.received_cents && (!several || p.received_cents > p.amount_cents)) {
        out.push({ t: 'lr', l: 'Recibido', r: money(p.received_cents) });
        out.push({ t: 'lr', l: 'Cambio', r: money(p.received_cents - p.amount_cents), bold: true });
      }
    }
  } else if (settings.ticket_tip === '1') {
    out.push({ t: 'gap' });
    out.push({ t: 'center', s: 'Propina sugerida (voluntaria, no incluida)' });
    for (const pct of [10, 15]) {
      out.push({ t: 'lr', l: `${pct}%  ${money(Math.round(order.total_cents * pct / 100))}`, r: 'Total ' + money(Math.round(order.total_cents * (100 + pct) / 100)) });
    }
  }
  out.push({ t: 'double' });
  if (settings.ticket_footer) out.push({ t: 'center', s: settings.ticket_footer, bold: true });
  out.push({ t: 'center', s: 'No es comprobante fiscal' });
  out.push({ t: 'center', s: 'Hecho con Mesaenfa' });
  return out;
}

function ticketCorte(report, settings) {
  const [y, m, d] = report.date.split('-');
  const out = [
    ...header(settings),
    { t: 'gap' },
    { t: 'big', s: 'Corte del día' },
    { t: 'center', s: `${d}/${m}/${y}`, bold: true },
    { t: 'rule' },
    ...report.by_method.map((x) => ({ t: 'lr', l: `${x.method} (${x.count})`, r: money(x.total_cents) })),
    { t: 'total', l: 'VENDIDO', r: money(report.total_cents) },
    { t: 'lr', l: 'Cuentas cobradas', r: String(report.count) },
    { t: 'lr', l: 'Cuenta promedio', r: money(report.count ? Math.round(report.total_cents / report.count) : 0) },
    { t: 'lr', l: `Sin cobrar (${report.open.count})`, r: money(report.open.total_cents) },
    { t: 'lr', l: `Cancelado (${report.cancelled.length})`, r: money(report.cancelled.reduce((s, x) => s + x.price_cents, 0)) },
  ];
  if (report.by_waiter.length) {
    out.push({ t: 'rule' }, { t: 'center', s: 'POR MESERO', bold: true });
    out.push(...report.by_waiter.map((w) => ({ t: 'lr', l: `${w.name} (${w.count})`, r: money(w.total_cents) })));
  }
  if (report.by_product.length) {
    out.push({ t: 'rule' }, { t: 'cols' });
    out.push(...report.by_product.map((p) => ({ t: 'item', qty: p.qty, name: p.name, amount: money(p.amount_cents) })));
  }
  out.push({ t: 'double' }, { t: 'center', s: `Impreso ${fmtDay(Date.now())} ${fmtHour(Date.now())}` });
  return out;
}

function ticketPrueba(settings) {
  return [
    ...header(settings),
    { t: 'rule' },
    { t: 'big', s: 'Prueba' },
    { t: 'cols' },
    { t: 'item', qty: 2, name: 'Producto de prueba', unit: money(5000), amount: money(10000) },
    { t: 'total', l: 'TOTAL', r: money(10000) },
    { t: 'double' },
    { t: 'center', s: settings.ticket_footer || 'Impresora lista' },
  ];
}

// ---------- ESC/POS ----------
// Las termicas genericas no manejan bien acentos ni emojis: se manda ASCII plano.
function ascii(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '').trimEnd();
}

function lr(left, right, cols) {
  const l = ascii(left);
  const r = ascii(right);
  const max = cols - r.length - (r ? 1 : 0);
  return l.slice(0, max).padEnd(cols - r.length) + r;
}

function wrap(s, width) {
  const out = [];
  let cur = '';
  for (const word of ascii(s).split(/\s+/)) {
    for (let w = word; w; w = w.slice(width)) {
      const part = w.slice(0, width);
      if (!cur) cur = part;
      else if (cur.length + 1 + part.length <= width) cur += ' ' + part;
      else { out.push(cur); cur = part; }
    }
  }
  if (cur) out.push(cur);
  return out;
}

const PLAIN = 0x00;
const TALL = 0x01;  // doble alto
const BIG = 0x11;   // doble alto y ancho

function toEscPos(blocks, cols) {
  const parts = [Buffer.from([0x1b, 0x40])]; // reset
  const line = (s, { center = false, bold = false, size = PLAIN } = {}) => {
    parts.push(Buffer.from([0x1b, 0x61, center ? 1 : 0, 0x1b, 0x45, bold ? 1 : 0, 0x1d, 0x21, size]));
    parts.push(Buffer.from(s + '\n', 'latin1'));
  };
  const half = Math.floor(cols / 2);
  for (const b of blocks) {
    if (b.t === 'brand') for (const s of wrap(String(b.s).toUpperCase(), half)) line(s, { center: true, bold: true, size: BIG });
    else if (b.t === 'big') for (const s of wrap(b.s, half)) line(s, { center: true, bold: true, size: BIG });
    else if (b.t === 'center') for (const s of wrap(b.s, cols)) line(s, { center: true, bold: b.bold });
    else if (b.t === 'lr') line(lr(b.l, b.r, cols), { bold: b.bold });
    else if (b.t === 'cols') line(lr('CANT PRODUCTO', 'IMPORTE', cols), { bold: true });
    else if (b.t === 'item') {
      const names = wrap(b.name, cols - 5 - b.amount.length - 1);
      line(lr(String(b.qty).padStart(3) + '  ' + (names[0] || ''), b.amount, cols));
      for (const s of names.slice(1)) line('     ' + s);
      if (b.unit && b.qty > 1) line(`     ${b.unit} c/u`);
    } else if (b.t === 'total') {
      // Doble ancho si cabe; si no, solo doble alto.
      const fits = b.l.length + b.r.length + 1 <= half;
      line(lr(b.l, b.r, fits ? half : cols), { bold: true, size: fits ? BIG : TALL });
    } else if (b.t === 'rule') line('-'.repeat(cols));
    else if (b.t === 'double') line('='.repeat(cols));
    else line('');
  }
  parts.push(Buffer.from([0x1d, 0x21, 0, 0x1b, 0x61, 0, 0x1b, 0x45, 0]));
  parts.push(Buffer.from('\n\n\n'));
  parts.push(Buffer.from([0x1d, 0x56, 66, 3])); // avanzar y cortar
  return Buffer.concat(parts);
}

function send(host, port, data) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    sock.setTimeout(4000);
    sock.on('connect', () => sock.end(data));
    sock.on('close', (hadError) => { if (!hadError) resolve(); });
    sock.on('timeout', () => sock.destroy(new Error('timeout')));
    sock.on('error', reject);
  });
}

// Devuelve { printed, ticket, cols, error? }
async function print(ticket, settings) {
  const cols = Number(settings.printer_cols) || 48;
  const host = (settings.printer_host || '').trim();
  if (!host) return { printed: false, ticket, cols };
  try {
    await send(host, Number(settings.printer_port) || 9100, toEscPos(ticket, cols));
    return { printed: true, ticket, cols };
  } catch (e) {
    return { printed: false, ticket, cols, error: 'No se pudo conectar con la impresora' };
  }
}

module.exports = { ticketCuenta, ticketCorte, ticketPrueba, print, toEscPos };
