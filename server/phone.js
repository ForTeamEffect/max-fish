'use strict';

const crypto = require('crypto');

/** Нормализация телефона к виду +7XXXXXXXXXX (или +<цифры> для иностранных). null — если не похоже на номер. */
function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10 && d[0] === '9') d = '7' + d;
  if (d.length === 11 && d[0] === '7') return '+' + d;
  if (d.length >= 10 && d.length <= 15 && d[0] !== '7' && d[0] !== '8') return '+' + d;
  return null;
}

/**
 * MAX WebApp.requestContact() возвращает { phone, authDate, hash }.
 * Документация описывает HMAC-SHA256 по отсортированным строкам authDate/phone/userId,
 * но формулировка неоднозначна — проверяем несколько трактовок. Если ни одна не сошлась,
 * телефон всё равно принимаем, но помечаем как не подтверждённый.
 */
function verifyMaxContact({ phone, authDate, hash }, userId, botToken) {
  if (!phone || !authDate || !hash || !botToken) return false;
  const p = String(phone).replace(/^\+/, '');
  const variants = [];
  for (const uKey of ['userId', 'user_id']) {
    for (const ph of [p, String(phone)]) {
      const lines = [['authDate', authDate], ['phone', ph], [uKey, userId]]
        .sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
      variants.push(lines);
    }
  }
  const webAppSecret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const want = String(hash).toLowerCase();
  for (const msg of variants) {
    for (const key of [botToken, webAppSecret]) {
      if (crypto.createHmac('sha256', key).update(msg).digest('hex') === want) return true;
    }
  }
  return false;
}

module.exports = { normalizePhone, verifyMaxContact };
