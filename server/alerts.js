'use strict';
/**
 * Оповещения об ошибках администраторам в Telegram и MAX.
 * Одинаковые ошибки склеиваются: не чаще раза в ALERT_REPEAT_MIN минут на одну и ту же ошибку,
 * плюс общий лимит в час — чтобы бот не завалил чат при массовом сбое.
 * Персональные данные клиентов в оповещения не попадают (только тексты ошибок и адреса запросов).
 */
const config = require('./config');
const notify = require('./notify');

const REPEAT_MS = config.alerts.repeatMin * 60 * 1000;
const HOURLY_CAP = 30;
const seen = new Map();          // key -> { at, suppressed }
let hour = { start: Date.now(), count: 0 };

const short = (s, n = 600) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

function targetsConfigured() {
  const a = config.alerts;
  return a.tgChatIds.length + a.maxChatIds.length + a.maxUserIds.length > 0;
}

/**
 * source — откуда (сервер, мини-приложение, Telegram-бот…), message — текст ошибки.
 * key — признак «той же самой» ошибки для склейки (по умолчанию source+message без цифр).
 */
function alert(source, message, { key, details } = {}) {
  if (!config.alerts.enabled || !targetsConfigured()) return;
  const now = Date.now();
  const k = key || `${source}|${String(message).replace(/\d+/g, '#').slice(0, 200)}`;
  const prev = seen.get(k);
  if (prev && now - prev.at < REPEAT_MS) { prev.suppressed++; return; }
  if (now - hour.start > 3600 * 1000) hour = { start: now, count: 0 };
  if (++hour.count > HOURLY_CAP) { if (hour.count === HOURLY_CAP + 1) send('Оповещения', `Слишком много ошибок — следующие до ${new Date(hour.start + 3600e3).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' })} МСК только в журнале сервера.`); return; }
  const repeats = prev && prev.suppressed ? `\nПовторялась ещё ${prev.suppressed} раз(а) за последние ${Math.round((now - prev.at) / 60000)} мин.` : '';
  seen.set(k, { at: now, suppressed: 0 });
  if (seen.size > 500) for (const [kk, v] of seen) if (now - v.at > REPEAT_MS) seen.delete(kk);
  send(source, short(message) + (details ? '\n' + short(details, 400) : '') + repeats);
}

/** Сообщение «восстановлено» — без склейки. */
function recovered(source, message) {
  if (!config.alerts.enabled || !targetsConfigured()) return;
  send(source, message, 'ok');
}

function send(source, text, kind = 'err') {
  const time = new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const head = kind === 'ok' ? '✅ Восстановлено' : '⚠️ Ошибка';
  const html = `<b>${head}: ${notify.esc(source)}</b>\n${notify.esc(text)}\n<i>${time} МСК · ${notify.esc(config.shopName)}</i>`;
  const a = config.alerts;
  const jobs = [
    ...a.tgChatIds.map((id) => notify.tgSend(id, html)),
    ...a.maxChatIds.map((id) => notify.maxSend(`chat_id=${encodeURIComponent(id)}`, html)),
    ...a.maxUserIds.map((id) => notify.maxSend(`user_id=${encodeURIComponent(id)}`, html)),
  ];
  // ошибки доставки самих оповещений — только в журнал, иначе зациклимся
  Promise.allSettled(jobs).then((res) => res.forEach((r) => {
    if (r.status === 'rejected') console.error('[alert] не доставлено:', r.reason && r.reason.message);
  }));
}

/**
 * Счётчик подряд идущих сбоев для фоновых циклов (опрос Telegram/MAX):
 * единичные «Bad Gateway» не шлём, а при затяжном сбое — одно оповещение и одно «восстановлено».
 */
function streak(source, threshold = 5) {
  let fails = 0;
  let alerted = false;
  let since = 0;
  return {
    fail(err) {
      if (!fails) since = Date.now();
      fails++;
      if (fails >= threshold && !alerted) {
        alerted = true;
        alert(source, `${fails} сбоев подряд с ${new Date(since).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК: ${err && err.message}`, { key: `streak|${source}` });
      }
    },
    ok() {
      if (alerted) recovered(source, `Снова работает (сбой длился ${Math.max(1, Math.round((Date.now() - since) / 60000))} мин.)`);
      fails = 0;
      alerted = false;
    },
  };
}

module.exports = { alert, recovered, streak };
