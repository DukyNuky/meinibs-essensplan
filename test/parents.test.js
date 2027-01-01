'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { setNow } = require('./helpers');
const db = require('../src/db');

const wv = (model) => `Mozilla/5.0 (Linux; Android 16; ${model} Build/X1; wv) AppleWebKit/537.36 Mobile`;
const app = (model) => `Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 Mobile Essensplan/1.1.0 (${model})`;
const KID = app('SM-A376B');

let server, base;
test.before(async () => {
  setNow('2026-12-15T16:00:00');
  const a = express();
  a.use(express.json());
  a.use('/api', require('../src/routes'));
  await new Promise((r) => (server = a.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());
test.beforeEach(() => {
  setNow('2026-12-15T16:00:00');
  db.db.exec("DELETE FROM settings WHERE key LIKE 'parent_%'");
});

async function call(path, { ua = KID, method = 'GET', body, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'User-Agent': ua, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const setPin = (pin, opts) => call('/parent/pin', { method: 'PUT', body: { pin }, ...opts });
const login = (pin) => call('/parent/login', { method: 'POST', body: { pin } });

test('ohne Handy und PIN ist der Elternbereich offen', async () => {
  assert.equal((await call('/parent')).body.parent, true);
  assert.equal((await call('/stats')).status, 200);
});

test('eingetragene Handys sperren alle anderen auch ohne PIN', async () => {
  const parent = { ua: app('CPH2581') };
  await call('/parent/devices', { method: 'PUT', body: { devices: [{ model: 'CPH2581' }] }, ...parent });
  assert.equal((await call('/stats', parent)).status, 200);
  assert.deepEqual((await call('/parent')).body, { parent: false });
  assert.equal((await call('/stats')).status, 401);
  assert.equal((await setPin('2468')).status, 401);
  const res = await login('2468');
  assert.equal(res.status, 403);
  assert.match(res.body.message, /noch keine PIN/);
  assert.equal(res.cookie, undefined);
  assert.equal((await call('/ha')).status, 200);
  await setPin('2468', parent);
  assert.equal((await login('2468')).status, 200);
});

test('mit PIN: Elternhandys offen, andere gesperrt, Kind- und HA-Wege frei', async () => {
  const devices = [{ model: 'CPH2581', name: 'OnePlus 12' }, { model: '24069PC21G' }];
  assert.equal((await call('/parent/devices', { method: 'PUT', body: { devices } })).status, 200);
  await setPin('2468', { ua: app('CPH2581') });
  for (const ua of [app('CPH2581'), wv('CPH2581'), app('24069PC21G')]) {
    assert.equal((await call('/stats', { ua })).status, 200, ua);
  }
  for (const ua of [KID, wv('SM-A376B'), 'Mozilla/5.0 (Linux; Android 10; K) Chrome/140.0.0.0 Mobile', app('CPH25810')]) {
    assert.deepEqual((await call('/parent', { ua })).body, { parent: false }, ua);
  }
  for (const [path, method] of [
    ['/stats'], ['/budget'], ['/absences'], ['/absences', 'POST'], ['/absences/2026-12-15', 'DELETE'], ['/sync', 'POST'],
    ['/sync/last'], ['/settings/sync-schedule'], ['/settings/budget-warning', 'PUT'], ['/debug/budget'],
    ['/parent/pin', 'PUT'], ['/parent/devices', 'PUT'], ['/STATS'],
  ]) {
    assert.equal((await call(path, { method })).status, 401, `${method || 'GET'} ${path}`);
  }
  for (const path of ['/health', '/meals', '/open', '/ha']) assert.equal((await call(path)).status, 200, path);
});

test('PIN schaltet ein Gerät dauerhaft frei, neue PIN meldet es ab', async () => {
  await setPin('2468');
  assert.equal((await login('1111')).status, 403);
  const { cookie } = await login('2468');
  assert.equal((await call('/stats', { cookie })).status, 200);
  assert.equal((await call('/stats', { cookie: 'eltern=00' })).status, 401);
  await setPin('1357', { cookie });
  assert.equal((await call('/stats', { cookie })).status, 401);
});

test('nach fünf falschen PINs ist fünf Minuten Pause', async () => {
  await setPin('2468');
  for (let i = 0; i < 5; i++) await login('0000');
  assert.match((await login('2468')).body.message, /Zu viele/);
  setNow('2026-12-15T16:06:00');
  assert.equal((await login('2468')).status, 200);
});

test('ungültige PIN und Geräteliste werden abgelehnt', async () => {
  for (const pin of ['123', '123456789', 'abcd', 1234, undefined]) assert.equal((await setPin(pin)).status, 400);
  for (const devices of ['x', [{}], [{ model: 'a' }], [null]]) {
    assert.equal((await call('/parent/devices', { method: 'PUT', body: { devices } })).status, 400);
  }
});
