'use strict';

const crypto = require('crypto');
const config = require('./config');

/**
 * Проверка подписи initData. Алгоритм одинаковый у Telegram и MAX:
 *   secret = HMAC_SHA256(key="WebAppData", msg=BOT_TOKEN)
 *   hash   = hex(HMAC_SHA256(key=secret, msg=отсортированные "k=v" без hash, через \n))
 * Возвращает объект параметров (user уже распарсен) или null.
 */
function verifyInitData(initData, botToken, ttlSec = config.initDataTtl) {
  if (!initData || !botToken) return null;
  let params;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return null;
  }
  const hash = params.get('hash');
  if (!hash || params.getAll('hash').length !== 1 || !/^[0-9a-f]{64}$/i.test(hash)) return null;

  const pairs = [];
  for (const [k, v] of params) if (k !== 'hash') pairs.push([k, v]);
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const checkString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = crypto.createHmac('sha256', secret).update(checkString).digest('hex');

  const a = Buffer.from(calc, 'hex');
  const b = Buffer.from(String(hash).toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const authDate = Number(params.get('auth_date'));
  if (ttlSec > 0 && (!authDate || Date.now() / 1000 - authDate > ttlSec)) return null;

  const out = Object.fromEntries(pairs);
  for (const key of ['user', 'chat', 'receiver', 'contact']) {
    if (out[key]) {
      try { out[key] = JSON.parse(out[key]); } catch { /* оставляем строкой */ }
    }
  }
  return out;
}

/** Определяет пользователя мини-приложения по заголовкам запроса. */
function identify(req) {
  const platform = String(req.get('x-platform') || '').toLowerCase();
  const initData = req.get('x-init-data') || '';

  if (platform === 'telegram' && config.telegram.botToken) {
    const d = verifyInitData(initData, config.telegram.botToken);
    if (d && d.user && d.user.id) return toUser('telegram', d.user);
  }
  if (platform === 'max' && config.max.botToken) {
    const d = verifyInitData(initData, config.max.botToken);
    if (d && d.user && d.user.id) return toUser('max', d.user);
  }
  if (config.allowBrowser) {
    // отладочный режим: стабильный id из заголовка, без проверки
    const devId = String(req.get('x-dev-user') || 'dev').slice(0, 64);
    return { platform: 'web', externalId: devId, firstName: null, lastName: null, username: null };
  }
  return null;
}

function toUser(platform, u) {
  return {
    platform,
    externalId: String(u.id),
    firstName: u.first_name || null,
    lastName: u.last_name || null,
    username: u.username || null,
  };
}

/**
 * Telegram requestContact: в callback приходит подписанная строка `response`
 * (contact=...&auth_date=...&hash=...). Проверяем подпись и что контакт принадлежит этому пользователю.
 */
function verifyTelegramContact(response, userId) {
  const d = verifyInitData(response, config.telegram.botToken, 3600);
  if (!d || !d.contact || !d.contact.phone_number) return null;
  if (d.contact.user_id && String(d.contact.user_id) !== String(userId)) return null;
  return d.contact.phone_number;
}

function requireAdmin(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const ok = config.adminToken && token &&
    token.length === config.adminToken.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(config.adminToken));
  if (!ok) return res.status(401).json({ error: 'unauthorized' });
  next();
}

module.exports = { verifyInitData, identify, verifyTelegramContact, requireAdmin };
