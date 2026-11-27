'use strict';

const config = require('./config');

const STATUS_RU = {
  new: 'Новая',
  confirmed: 'Подтверждена',
  assembling: 'Собирается',
  delivering: 'В доставке',
  done: 'Выполнена',
  cancelled: 'Отменена',
};
const PAY_RU = { sbp: 'СБП онлайн', on_receipt: 'При получении' };
const PAY_STATUS_RU = { none: '—', pending: 'ожидает оплаты', succeeded: 'оплачено', canceled: 'оплата отменена', refunded: 'возврат' };

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const money = (n) => Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' ₽';
const qty = (n) => Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 });

// api.telegram.org из РФ недоступен напрямую — ходим через локальный прокси (TG_PROXY)
let tgDispatcher = null;
let tgFetch = fetch;
if (config.telegram.proxy) {
  const undici = require('undici');
  tgDispatcher = new undici.ProxyAgent(config.telegram.proxy);
  tgFetch = undici.fetch;
}

// Канал до Telegram (VLESS) бывает нестабилен: часть новых соединений зависает на рукопожатии.
// Обычные вызовы повторяем при сетевой ошибке; getUpdates не повторяем — его и так крутит цикл опроса.
async function tgCall(method, body, timeoutMs = 10000) {
  if (!config.telegram.botToken) return null;
  const attempts = method === 'getUpdates' ? 1 : 3;
  for (let i = 1; ; i++) {
    try {
      return await tgCallOnce(method, body, method === 'getUpdates' ? timeoutMs : Math.min(timeoutMs, 8000));
    } catch (e) {
      if (e.tgApi || i >= attempts) throw e;   // ответ Telegram с ошибкой — повтор не поможет
      await new Promise((r) => setTimeout(r, 500 * i));
    }
  }
}

async function tgCallOnce(method, body, timeoutMs) {
  const r = await tgFetch(`https://api.telegram.org/bot${config.telegram.botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    ...(tgDispatcher ? { dispatcher: tgDispatcher } : {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) {
    const err = new Error(`telegram ${method}: ${j.description || r.status}`);
    err.tgApi = r.status < 500;   // 5xx (Bad Gateway) — можно повторить
    throw err;
  }
  return j.result;
}

async function maxCall(method, path, body, timeoutMs = 10000) {
  if (!config.max.botToken) return null;
  const r = await fetch(`${config.max.apiUrl}${path}`, {
    method,
    headers: { Authorization: config.max.botToken, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`max ${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return text; }
}

const tgSend = (chatId, html, extra = {}) =>
  tgCall('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

const maxSend = (target, html, attachments) =>
  maxCall('POST', `/messages?${target}`, { text: html, format: 'html', ...(attachments ? { attachments } : {}) });

/**
 * pii=false — без ФИО, телефона, адреса и комментария (для Telegram: иностранный сервис,
 * передача туда ПД клиентов была бы трансграничной). Полные данные — в админке и в MAX.
 */
function orderText(order, items, { pii = true } = {}) {
  const lines = [
    `<b>🐟 Заявка №${order.id}</b> — ${esc(STATUS_RU[order.status] || order.status)}`,
    '',
  ];
  if (pii) {
    lines.push(`<b>Клиент:</b> ${esc(order.customer_name)}`, `<b>Телефон:</b> ${esc(order.phone)}`);
  }
  lines.push(`<b>Источник:</b> ${order.platform === 'max' ? 'MAX' : order.platform === 'telegram' ? 'Telegram' : 'Браузер'}`);
  lines.push(`<b>Получение:</b> ${order.delivery_type === 'delivery' ? (pii ? 'Доставка: ' + esc(order.address) : 'Доставка') : 'Самовывоз'}`);
  if (pii && order.desired_time) lines.push(`<b>Когда:</b> ${esc(order.desired_time)}`);
  if (pii && order.comment) lines.push(`<b>Комментарий:</b> ${esc(order.comment)}`);
  lines.push('');
  for (const it of items) {
    lines.push(`• ${esc(it.name)} — ${qty(it.qty)} ${esc(it.unit)} × ${money(it.price)} = ${money(it.sum)}`);
  }
  lines.push('', `<b>Итого:</b> ${money(order.total)}`);
  lines.push(`<b>Оплата:</b> ${PAY_RU[order.payment_method]}${order.payment_method === 'sbp' ? ' (' + PAY_STATUS_RU[order.payment_status] + ')' : ''}`);
  if (!pii) lines.push('', `Контакты клиента — в админке: ${config.publicUrl}/admin.html`);
  return lines.join('\n');
}

/** Отправляет сообщение всем администраторам. Ошибки только логируем — заявка уже сохранена. */
/** html — строка или функция (pii:boolean) => строка; в Telegram без ПД, если не включён TG_NOTIFY_PII. */
async function notifyAdmins(html) {
  const text = (pii) => (typeof html === 'function' ? html(pii) : html);
  const jobs = [];
  for (const id of config.telegram.adminChatIds) jobs.push(tgSend(id, text(config.tgNotifyPii)));
  for (const id of config.max.adminChatIds) jobs.push(maxSend(`chat_id=${encodeURIComponent(id)}`, text(true)));
  for (const id of config.max.adminUserIds) jobs.push(maxSend(`user_id=${encodeURIComponent(id)}`, text(true)));
  const res = await Promise.allSettled(jobs);
  const failed = res.filter((r) => r.status === 'rejected');
  failed.forEach((r) => console.error('[notify]', r.reason.message));
  // уведомление о заявке не дошло — сообщим тем, до кого дойдёт (lazy require: alerts зависит от notify)
  if (failed.length) require('./alerts').alert('Уведомления о заявках', `Не доставлено ${failed.length} из ${jobs.length}: ${failed[0].reason.message}`);
}

/** Сообщение клиенту в тот мессенджер, откуда пришла заявка. */
async function notifyCustomer(platform, externalId, html) {
  try {
    if (platform === 'telegram') await tgSend(externalId, html);
    else if (platform === 'max') await maxSend(`user_id=${encodeURIComponent(externalId)}`, html);
  } catch (e) {
    console.error('[notify customer]', e.message);
  }
}

module.exports = { notifyAdmins, notifyCustomer, orderText, tgCall, maxCall, tgSend, maxSend, STATUS_RU, esc, money };
