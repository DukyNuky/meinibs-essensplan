'use strict';

const crypto = require('node:crypto');
const db = require('./db');

// Elternbereich: offen auf den eingetragenen Elternhandys (Modellkennung im
// User-Agent) und auf Geräten, an denen einmal die PIN eingegeben wurde. Nur solange
// weder Handy noch PIN eingetragen sind, ist er überall offen (erste Einrichtung).
// Das hält ein neugieriges Kind ab, ist aber kein Schutz gegen gefälschte Kennungen.

const COOKIE = 'eltern';
const COOKIE_MAX_AGE_MS = 390 * 24 * 60 * 60 * 1000; // Browser kappen bei 400 Tagen
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60 * 1000;

let failures = 0;
let lockedUntil = 0;

const pinIsSet = () => !!db.getSetting('parent_pin');
const isValidPin = (pin) => typeof pin === 'string' && /^\d{4,8}$/.test(pin);

function safeEqual(a, b) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function getDevices() {
  return JSON.parse(db.getSetting('parent_devices') || '[]');
}

function setDevices(devices) {
  db.setSetting('parent_devices', JSON.stringify(devices.map(({ model, name }) => ({ model, name: name || model }))));
}

function isValidDevices(devices) {
  return (
    Array.isArray(devices) &&
    devices.length <= 10 &&
    devices.every(
      (d) =>
        typeof d?.model === 'string' &&
        /^[\w][\w .+-]{2,39}$/.test(d.model) &&
        (d.name === undefined || (typeof d.name === 'string' && d.name.length <= 40))
    )
  );
}

/**
 * Modellkennung aus dem User-Agent. Die App hängt sie selbst an
 * ("Essensplan/1.1.0 (CPH2581)"); ältere Fassungen verraten sie noch über den
 * WebView ("Android 16; CPH2581 Build/..."). Browser melden nur "K".
 */
function modelOf(req) {
  const ua = req.get('user-agent') || '';
  const m = ua.match(/Essensplan\/\S+ \(([^)]+)\)/) || ua.match(/Android [^;)]+; ([^;)]+?)(?: Build\/[^;)]*)?(?:; wv)?\)/);
  const model = m?.[1].trim();
  return model && model.length > 2 ? model : null;
}

const knownDevice = (req) => {
  const model = modelOf(req);
  return !!model && getDevices().some((d) => d.model.toLowerCase() === model.toLowerCase());
};

/** Hängt an der PIN: Eine neue PIN meldet alle per PIN freigeschalteten Geräte ab. */
function cookieValue() {
  let secret = db.getSetting('parent_secret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    db.setSetting('parent_secret', secret);
  }
  return crypto.createHmac('sha256', secret).update(db.getSetting('parent_pin') || '').digest('hex');
}

function hasCookie(req) {
  const m = (req.get('cookie') || '').match(/(?:^|;\s*)eltern=([0-9a-f]+)/);
  return !!m && safeEqual(m[1], cookieValue());
}

const isParent = (req) => (!pinIsSet() && !getDevices().length) || knownDevice(req) || hasCookie(req);

function remember(res) {
  res.cookie(COOKIE, cookieValue(), { httpOnly: true, sameSite: 'lax', maxAge: COOKIE_MAX_AGE_MS });
}

const forget = (res) => res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax' });

function setPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.setSetting('parent_pin', `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`);
  failures = 0;
  lockedUntil = 0;
}

/** Liefert null bei richtiger PIN, sonst die Fehlermeldung. */
function checkPin(pin) {
  if (!pinIsSet()) return 'Es gibt noch keine PIN. Festlegen geht auf einem Elternhandy unter „Für Eltern“.';
  if (Date.now() < lockedUntil) return 'Zu viele Versuche. Bitte in ein paar Minuten noch mal.';
  const [salt, hash] = db.getSetting('parent_pin').split(':');
  if (isValidPin(pin) && safeEqual(crypto.scryptSync(pin, salt, 32).toString('hex'), hash)) {
    failures = 0;
    return null;
  }
  failures += 1;
  if (failures >= MAX_FAILURES) {
    failures = 0;
    lockedUntil = Date.now() + LOCK_MS;
  }
  return 'Die PIN stimmt nicht.';
}

function status(req) {
  const parent = isParent(req);
  if (!parent) return { parent };
  return { parent, pinSet: pinIsSet(), model: modelOf(req), byDevice: knownDevice(req), devices: getDevices() };
}

function requireParent(req, res, next) {
  if (isParent(req)) return next();
  res.status(401).json({ ok: false, message: 'Nur für Eltern.' });
}

module.exports = {
  isValidPin, isValidDevices, setPin, checkPin, setDevices, status, requireParent, remember, forget,
};
