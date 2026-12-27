// Notificaciones al telefono aunque este bloqueado (Web Push), sin dependencias.
// El contenido viaja cifrado para cada telefono (RFC 8291) y firmado con la llave del bar (VAPID, RFC 8292).
const crypto = require('crypto');
const { db, getSecret, setSetting } = require('./db');

// Solo se envia a los servicios de Apple, Google, Mozilla y Microsoft: la direccion la manda
// el telefono y sin esta lista el servidor podria usarse para llamar a cualquier sitio.
const HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const CONTACT = 'https://github.com/RCloudlab/Mesaenfa';
const TTL = 10 * 60; // segundos: un aviso mas viejo ya no sirve

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const raw = (s) => Buffer.from(String(s ?? ''), 'base64url');

let keys;
function vapid() {
  if (keys) return keys;
  let jwk = getSecret('vapid');
  if (!jwk) {
    jwk = JSON.stringify(crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }));
    setSetting('secret_vapid', jwk);
  }
  const k = JSON.parse(jwk);
  keys = {
    key: crypto.createPrivateKey({ key: k, format: 'jwk' }),
    pub: b64(Buffer.concat([Buffer.from([4]), raw(k.x), raw(k.y)])),
  };
  return keys;
}
const publicKey = () => vapid().pub;

function authorization(endpoint) {
  const { key, pub } = vapid();
  const part = (o) => b64(JSON.stringify(o));
  const head = part({ typ: 'JWT', alg: 'ES256' }) + '.'
    + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT });
  const sign = crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${b64(sign)}, k=${pub}`;
}

// fixed solo se usa para comprobar el cifrado con el ejemplo de la norma.
function encrypt(text, p256dh, auth, fixed) {
  const theirs = raw(p256dh);
  const ecdh = crypto.createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(raw(fixed.key)); else ecdh.generateKeys();
  const ours = ecdh.getPublicKey();
  const salt = fixed ? raw(fixed.salt) : crypto.randomBytes(16);
  const hkdf = (secret, s, info, len) => Buffer.from(crypto.hkdfSync('sha256', secret, s, info, len));
  const ikm = hkdf(ecdh.computeSecret(theirs), raw(auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const cipher = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, body]);
}

function valid(sub) {
  let url;
  try { url = new URL(sub.endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || !HOSTS.test(url.hostname) || sub.endpoint.length > 1000) return false;
  const k = raw(sub.p256dh);
  return k.length === 65 && k[0] === 4 && raw(sub.auth).length === 16;
}

function subscribe(sub, userId, deviceId) {
  if (!valid(sub)) return false;
  db.prepare(`INSERT INTO push_subs(endpoint, p256dh, auth, user_id, device_id) VALUES(?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_id = excluded.user_id, device_id = excluded.device_id`)
    .run(sub.endpoint, sub.p256dh, sub.auth, userId, deviceId);
  return true;
}
// Al salir o quitar un telefono deja de recibir avisos.
function forgetDevice(deviceId) {
  if (deviceId != null) db.prepare('DELETE FROM push_subs WHERE device_id = ?').run(deviceId);
}

async function send(userId, exceptDevice, message) {
  const subs = db.prepare(`SELECT s.* FROM push_subs s JOIN users u ON u.id = s.user_id
    WHERE s.user_id = ? AND u.active = 1 AND s.device_id IS NOT ?`).all(userId, exceptDevice ?? -1);
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: authorization(s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(TTL), Urgency: 'high' },
        body: encrypt(JSON.stringify(message), s.p256dh, s.auth),
      });
      // 404 y 410: ese telefono ya no acepta avisos.
      if (res.status === 404 || res.status === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint);
      else if (!res.ok) console.error('Aviso no enviado:', res.status, (await res.text()).slice(0, 200));
    } catch (e) { console.error('Aviso no enviado:', e.message); }
  }));
}

module.exports = { publicKey, subscribe, forgetDevice, send, encrypt, valid, authorization };
