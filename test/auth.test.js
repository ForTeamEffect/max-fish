'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { verifyInitData } = require('../server/auth');
const { normalizePhone } = require('../server/phone');

function sign(token, obj) {
  const pairs = Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1));
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', secret).update(pairs.map(([k, v]) => `${k}=${v}`).join('\n')).digest('hex');
  const u = new URLSearchParams(obj);
  u.set('hash', hash);
  return u.toString();
}
const now = () => Math.floor(Date.now() / 1000);

test('валидная подпись принимается', () => {
  const d = verifyInitData(sign('t', { auth_date: now(), user: JSON.stringify({ id: 5 }) }), 't');
  assert.equal(d.user.id, 5);
});
test('чужой токен / подделка / хвост в hash отклоняются', () => {
  const s = sign('t', { auth_date: now(), user: JSON.stringify({ id: 5 }) });
  assert.equal(verifyInitData(s, 'other'), null);
  assert.equal(verifyInitData(s + 'x', 't'), null);
  assert.equal(verifyInitData(s.replace('5', '6'), 't'), null);
  assert.equal(verifyInitData('', 't'), null);
});
test('просроченные данные отклоняются', () => {
  assert.equal(verifyInitData(sign('t', { auth_date: now() - 100000, user: '{"id":1}' }), 't', 3600), null);
});
test('нормализация телефонов', () => {
  assert.equal(normalizePhone('8 (912) 345-67-89'), '+79123456789');
  assert.equal(normalizePhone('9123456789'), '+79123456789');
  assert.equal(normalizePhone('+7 912 345 67 89'), '+79123456789');
  assert.equal(normalizePhone('79123456789'), '+79123456789');
  assert.equal(normalizePhone('+375291234567'), '+375291234567');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone(''), null);
});
