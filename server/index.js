'use strict';

const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const migrate = require('./migrate');
const { identify, verifyTelegramContact, requireAdmin } = require('./auth');
const { normalizePhone, verifyMaxContact } = require('./phone');
const notify = require('./notify');
const alerts = require('./alerts');
const yookassa = require('./payments/yookassa');
const legal = require('./legal');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

// ---------- helpers ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const round2 = (n) => Math.round(n * 100) / 100;
const str = (v, max) => (v == null ? '' : String(v)).trim().slice(0, max);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function upsertCustomer(u) {
  const { rows } = await db.query(
    `INSERT INTO customers (platform, external_id, first_name, last_name, username)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (platform, external_id) DO UPDATE SET
       first_name = COALESCE(EXCLUDED.first_name, customers.first_name),
       last_name  = COALESCE(EXCLUDED.last_name,  customers.last_name),
       username   = COALESCE(EXCLUDED.username,   customers.username),
       updated_at = now()
     RETURNING *`,
    [u.platform, u.externalId, u.firstName, u.lastName, u.username],
  );
  return rows[0];
}

// Пользователь мини-приложения (подпись initData проверена)
const customerAuth = wrap(async (req, res, next) => {
  const u = identify(req);
  if (!u) throw new HttpError(401, 'Откройте приложение из MAX или Telegram');
  req.user = u;
  req.customer = await upsertCustomer(u);
  next();
});

// Простой лимит частоты на клиента (в памяти процесса)
const hits = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) return false;
  arr.push(now);
  hits.set(key, arr);
  return true;
}
setInterval(() => hits.clear(), 6 * 3600 * 1000).unref();

async function loadOrder(id, client = db) {
  const { rows } = await client.query('SELECT * FROM orders WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const items = await client.query('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id', [id]);
  return { ...rows[0], items: items.rows };
}

function publicOrder(o) {
  return {
    id: o.id, status: o.status, status_text: notify.STATUS_RU[o.status],
    delivery_type: o.delivery_type, address: o.address, desired_time: o.desired_time, comment: o.comment,
    total: o.total, payment_method: o.payment_method, payment_status: o.payment_status,
    created_at: o.created_at,
    items: (o.items || []).map(({ name, price, unit, qty, sum }) => ({ name, price, unit, qty, sum })),
  };
}

async function startPayment(order) {
  const p = await yookassa.createSbpPayment(order, order.items);
  await db.query(
    `UPDATE orders SET payment_id=$1, payment_url=$2, payment_status='pending', updated_at=now() WHERE id=$3`,
    [p.id, p.url, order.id],
  );
  return p.url;
}

// ---------- публичное API ----------
app.get('/api/config', (req, res) => {
  res.json({
    shopName: config.shopName,
    shopPhone: config.shopPhone,
    pickupAddress: config.pickupAddress,
    minOrderSum: config.minOrderSum,
    deliveryEnabled: config.deliveryEnabled,
    paymentsEnabled: config.paymentsEnabled,
    allowBrowser: config.allowBrowser,
    supportUrl: config.legal.supportUrl,
    supportTg: config.legal.supportTg,
    supportMaxPhone: config.legal.supportMaxPhone,
    tgBotUrl: config.telegram.botUsername ? `https://t.me/${config.telegram.botUsername}` : '',
    maxBotUrl: config.max.botUsername ? `https://max.ru/${config.max.botUsername}` : '',
    legalVersion: config.legal.version,
  });
});

// Юридические документы: JSON для показа внутри мини-приложения и отдельные страницы для модерации/ссылок
app.get('/api/legal/:doc', (req, res) => {
  const r = legal.render(req.params.doc, String(req.query.platform || ''));
  if (!r) return res.status(404).json({ error: 'not found' });
  res.json(r);
});
app.get('/legal/:doc', (req, res, next) => {
  const html = legal.page(req.params.doc);
  if (!html) return next();
  res.type('html').set('Cache-Control', 'no-cache').send(html);
});

// Ошибки из мини-приложения (window.onerror, сбой запуска) → оповещение админам.
// Без авторизации — её может не быть как раз из-за ошибки; поэтому жёсткий лимит и обрезка.
app.post('/api/client-error', (req, res) => {
  res.sendStatus(204);
  if (!rateLimit(`cerr:${req.ip}`, 5, 10 * 60 * 1000)) return;
  const b = req.body || {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  const message = str(b.message, 300);
  if (!message) return;
  const platform = ['telegram', 'max', 'web'].includes(b.platform) ? b.platform : '?';
  const where = [str(b.where, 60), b.source ? `${str(b.source, 120)}:${Number(b.line) || 0}` : ''].filter(Boolean).join(' · ');
  console.error('[client]', platform, message, where);
  alerts.alert(`Мини-приложение (${platform === 'telegram' ? 'Telegram' : platform === 'max' ? 'MAX' : 'браузер'})`, message, {
    details: [where, str(b.ua, 160)].filter(Boolean).join('\n'),
    key: `client|${message.replace(/\d+/g, '#')}`,
  });
});

app.get('/api/catalog', wrap(async (req, res) => {
  const cats = await db.query('SELECT id, name FROM categories ORDER BY sort, id');
  const prods = await db.query(
    `SELECT p.id, p.category_id, p.name, p.description, p.price, p.unit, p.step, p.min_qty, p.image_url
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.in_stock ORDER BY c.sort NULLS LAST, c.id, p.sort, p.id`,
  );
  res.set('Cache-Control', 'no-cache');
  res.json({ categories: cats.rows, products: prods.rows });
}));

app.get('/api/me', customerAuth, (req, res) => {
  const c = req.customer;
  res.json({
    platform: c.platform,
    name: [c.first_name, c.last_name].filter(Boolean).join(' '),
    phone: c.phone,
    phone_verified: c.phone_verified,
  });
});

/**
 * Сохранение телефона.
 *  - Telegram: { tg_contact: "<подписанная строка из requestContact>" } — проверяем подпись
 *  - MAX:      { max_contact: { phone, authDate, hash } }
 *  - вручную:  { phone: "+7..." }
 */
app.post('/api/me/phone', customerAuth, wrap(async (req, res) => {
  const b = req.body || {};
  let phone = null;
  let verified = false;

  if (b.tg_contact && req.user.platform === 'telegram') {
    const p = verifyTelegramContact(String(b.tg_contact), req.user.externalId);
    if (p) { phone = p; verified = true; }
  } else if (b.max_contact && req.user.platform === 'max') {
    phone = b.max_contact.phone;
    verified = verifyMaxContact(b.max_contact, req.user.externalId, config.max.botToken);
  }
  if (!phone) phone = b.phone;

  phone = normalizePhone(phone);
  if (!phone) throw new HttpError(400, 'Некорректный номер телефона');

  // подтверждённый номер не перезатираем неподтверждённым тем же самым
  const { rows } = await db.query(
    `UPDATE customers SET phone=$1,
       phone_verified = CASE WHEN $2 THEN TRUE WHEN phone = $1 THEN phone_verified ELSE FALSE END,
       updated_at=now()
     WHERE id=$3 RETURNING phone, phone_verified`,
    [phone, verified, req.customer.id],
  );
  res.json(rows[0]);
}));

app.post('/api/orders', customerAuth, wrap(async (req, res) => {
  if (!rateLimit(`order:${req.customer.id}`, 10, 3600 * 1000)) {
    throw new HttpError(429, 'Слишком много заявок. Попробуйте позже или позвоните нам.');
  }
  const b = req.body || {};
  const name = str(b.name, 100);
  const phone = normalizePhone(b.phone);
  const deliveryType = b.delivery_type === 'delivery' ? 'delivery' : 'pickup';
  const address = str(b.address, 300);
  const desiredTime = str(b.desired_time, 100);
  const comment = str(b.comment, 1000);
  const paymentMethod = b.payment_method === 'sbp' ? 'sbp' : 'on_receipt';

  if (b.consent !== true) throw new HttpError(400, 'Нужно согласие на обработку персональных данных');
  if (!name) throw new HttpError(400, 'Укажите имя');
  if (!phone) throw new HttpError(400, 'Укажите корректный телефон');
  if (deliveryType === 'delivery' && !config.deliveryEnabled) throw new HttpError(400, 'Доставка сейчас недоступна');
  if (deliveryType === 'delivery' && address.length < 5) throw new HttpError(400, 'Укажите адрес доставки');
  if (paymentMethod === 'sbp' && !config.paymentsEnabled) throw new HttpError(400, 'Онлайн-оплата пока недоступна');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw new HttpError(400, 'Корзина пуста');

  // цены и наличие берём только из БД
  const ids = [...new Set(b.items.map((i) => Number(i.product_id)).filter(Number.isInteger))];
  const { rows: prods } = await db.query('SELECT * FROM products WHERE id = ANY($1::int[]) AND in_stock', [ids]);
  const byId = new Map(prods.map((p) => [p.id, p]));
  const items = [];
  for (const i of b.items) {
    const p = byId.get(Number(i.product_id));
    if (!p) throw new HttpError(409, 'Некоторых товаров уже нет в наличии. Обновите корзину.');
    const q = Number(i.qty);
    if (!(q > 0) || q > 1000 || q + 1e-9 < Number(p.min_qty)) throw new HttpError(400, `Неверное количество: ${p.name}`);
    const steps = q / Number(p.step);
    if (Math.abs(steps - Math.round(steps)) > 1e-6) throw new HttpError(400, `Количество «${p.name}» должно быть кратно ${p.step}`);
    items.push({ product_id: p.id, name: p.name, price: Number(p.price), unit: p.unit, qty: q, sum: round2(Number(p.price) * q) });
  }
  const total = round2(items.reduce((s, i) => s + i.sum, 0));
  if (config.minOrderSum && total < config.minOrderSum) {
    throw new HttpError(400, `Минимальная сумма заказа — ${config.minOrderSum} ₽`);
  }

  const order = await db.tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO orders (customer_id, platform, customer_name, phone, delivery_type, address,
         desired_time, comment, total, payment_method, consent_at, consent_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11) RETURNING *`,
      [req.customer.id, req.customer.platform, name, phone, deliveryType,
        deliveryType === 'delivery' ? address : null, desiredTime || null, comment || null, total, paymentMethod,
        config.legal.version],
    );
    for (const it of items) {
      await c.query(
        `INSERT INTO order_items (order_id, product_id, name, price, unit, qty, sum) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [rows[0].id, it.product_id, it.name, it.price, it.unit, it.qty, it.sum],
      );
    }
    // запоминаем телефон клиента, если его ещё не было
    await c.query(
      `UPDATE customers SET phone = COALESCE(phone, $1), first_name = COALESCE(first_name, $2),
         consent_at = now(), consent_version = $4, updated_at = now() WHERE id = $3`,
      [phone, name, req.customer.id, config.legal.version],
    );
    return { ...rows[0], items };
  });

  let paymentUrl = null;
  let paymentError = null;
  if (paymentMethod === 'sbp') {
    try {
      paymentUrl = await startPayment(order);
      order.payment_status = 'pending';
    } catch (e) {
      console.error('[payment]', e.message);
      alerts.alert('Оплата СБП', `Не удалось создать платёж для заявки №${order.id}: ${e.message}`);
      paymentError = 'Не удалось создать платёж. Заявка принята — оплатить можно позже из «Мои заказы» или при получении.';
    }
  }

  notify.notifyAdmins((pii) => notify.orderText(order, items, { pii })).catch(() => {});
  notify.notifyCustomer(req.customer.platform, req.customer.external_id,
    `✅ Заявка №${order.id} принята на сумму ${notify.money(total)}. Мы свяжемся с вами для подтверждения.`).catch(() => {});

  res.status(201).json({ order: publicOrder(order), payment_url: paymentUrl, payment_error: paymentError });
}));

app.get('/api/orders', customerAuth, wrap(async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 30', [req.customer.id]);
  const ids = rows.map((r) => r.id);
  const items = ids.length
    ? (await db.query('SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id', [ids])).rows : [];
  res.json(rows.map((o) => publicOrder({ ...o, items: items.filter((i) => i.order_id === o.id) })));
}));

// Повторная попытка оплаты
app.post('/api/orders/:id/pay', customerAuth, wrap(async (req, res) => {
  if (!config.paymentsEnabled) throw new HttpError(400, 'Онлайн-оплата недоступна');
  const order = await loadOrder(Number(req.params.id));
  if (!order || order.customer_id !== req.customer.id) throw new HttpError(404, 'Заказ не найден');
  if (order.payment_status === 'succeeded') throw new HttpError(409, 'Заказ уже оплачен');
  if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён');

  // если есть живой платёж — отдаём его ссылку
  if (order.payment_id && order.payment_status === 'pending' && order.payment_url) {
    const p = await yookassa.getPayment(order.payment_id).catch(() => null);
    if (p && p.status === 'pending') return res.json({ payment_url: order.payment_url });
    if (p && p.status === 'succeeded') {
      await applyPayment(p);
      throw new HttpError(409, 'Заказ уже оплачен');
    }
  }
  if (order.payment_method !== 'sbp') {
    await db.query(`UPDATE orders SET payment_method='sbp', updated_at=now() WHERE id=$1`, [order.id]);
  }
  res.json({ payment_url: await startPayment(order) });
}));

app.post('/api/orders/:id/cancel', customerAuth, wrap(async (req, res) => {
  const { rows } = await db.query(
    `UPDATE orders SET status='cancelled', updated_at=now()
      WHERE id=$1 AND customer_id=$2 AND status='new' AND payment_status <> 'succeeded' RETURNING *`,
    [Number(req.params.id), req.customer.id],
  );
  if (!rows[0]) throw new HttpError(409, 'Этот заказ уже нельзя отменить — позвоните нам');
  notify.notifyAdmins((pii) => `❌ Клиент отменил заявку №${rows[0].id}` +
    (pii ? ` (${notify.esc(rows[0].customer_name)}, ${notify.esc(rows[0].phone)})` : '')).catch(() => {});
  res.json({ ok: true });
}));

// ---------- платежи ----------
async function applyPayment(p) {
  const map = { succeeded: 'succeeded', canceled: 'canceled', pending: 'pending', waiting_for_capture: 'pending' };
  const st = map[p.status];
  if (!st) return;
  const { rows } = await db.query(
    `UPDATE orders SET payment_status=$1, updated_at=now()
      WHERE payment_id=$2 AND payment_status <> $1 AND payment_status <> 'succeeded' RETURNING *`,
    [st, p.id],
  );
  const o = rows[0];
  if (o && st === 'succeeded') {
    notify.notifyAdmins(`💰 Заявка №${o.id} оплачена через СБП: ${notify.money(o.total)}`).catch(() => {});
    const c = await db.query('SELECT platform, external_id FROM customers WHERE id=$1', [o.customer_id]);
    if (c.rows[0]) notify.notifyCustomer(c.rows[0].platform, c.rows[0].external_id, `💰 Оплата заказа №${o.id} получена. Спасибо!`);
  }
}

// Уведомления ЮKassa. Тело не доверяем — перезапрашиваем платёж по id через API.
app.post('/webhooks/yookassa', wrap(async (req, res) => {
  const id = req.body && req.body.object && req.body.object.id;
  if (!id || !config.paymentsEnabled) return res.sendStatus(200);
  const p = await yookassa.getPayment(id);
  if (p.metadata && p.metadata.order_id) await applyPayment(p);
  res.sendStatus(200);
}));

// Страница возврата после оплаты проверяет статус
app.get('/api/orders/:id/payment-status', customerAuth, wrap(async (req, res) => {
  const order = await loadOrder(Number(req.params.id));
  if (!order || order.customer_id !== req.customer.id) throw new HttpError(404, 'Заказ не найден');
  if (order.payment_id && order.payment_status === 'pending' && config.paymentsEnabled) {
    const p = await yookassa.getPayment(order.payment_id).catch(() => null);
    if (p) await applyPayment(p);
  }
  const { rows } = await db.query('SELECT payment_status FROM orders WHERE id=$1', [order.id]);
  res.json({ payment_status: rows[0].payment_status });
}));

// ---------- боты: ответ на /start кнопкой открытия приложения ----------
// ---------- боты: приветствие + кнопка открытия мини-приложения ----------
const fmtPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 11 ? `+7 ${d.slice(1, 4)} ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}` : String(p || '');
};

function welcomeText(platform) {
  const lines = [
    `Здравствуйте! Это ${notify.esc(config.shopName)}.`,
    'Свежая и замороженная рыба, икра и морепродукты.',
    '',
    'Нажмите «Открыть каталог», выберите товары и оставьте заявку — мы перезвоним для подтверждения.',
  ];
  const sup = platform === 'telegram'
    ? (config.legal.supportTg ? `@${config.legal.supportTg.replace(/^https:\/\/t\.me\//, '').replace(/^@/, '')}` : '')
    : (config.legal.supportMaxPhone ? `${fmtPhone(config.legal.supportMaxPhone)} (MAX)` : '');
  if (sup) lines.push('', `Вопросы: ${notify.esc(sup)}`);
  return lines.join('\n');
}

const tgAppKeyboard = () => ({
  reply_markup: { inline_keyboard: [[{ text: 'Открыть каталог', web_app: { url: config.publicUrl + '/' } }]] },
});
const maxAppKeyboard = () => [{
  type: 'inline_keyboard',
  payload: { buttons: [[{ type: 'open_app', text: 'Открыть каталог', ...(config.max.botUsername ? { web_app: config.max.botUsername } : {}) }]] },
}];

async function handleTgUpdate(update) {
  const msg = update && update.message;
  if (!msg || !msg.chat) return;
  const text = typeof msg.text === 'string' ? msg.text.trim() : '';
  const isPrivate = msg.chat.type === 'private';
  try {
    if (/^\/id(@\w+)?$/.test(text)) {
      await notify.tgSend(msg.chat.id, `chat_id: <code>${msg.chat.id}</code>`);
    } else if (/^\/(start|help)(@\w+)?/.test(text) || (isPrivate && rateLimit(`tgw:${msg.chat.id}`, 3, 60000))) {
      // в группах отвечаем только на команды, в личке — на любое сообщение (не чаще 3 раз в минуту)
      await notify.tgSend(msg.chat.id, welcomeText('telegram'), tgAppKeyboard());
    }
  } catch (e) {
    console.error('[tg]', e.message);
    alerts.alert('Telegram-бот', e.message);
  }
}

app.post('/webhooks/telegram/:secret', wrap(async (req, res) => {
  if (!config.telegram.webhookSecret || req.params.secret !== config.telegram.webhookSecret) return res.sendStatus(404);
  res.sendStatus(200);
  await handleTgUpdate(req.body);
}));

// Режим опроса: не нужен входящий доступ от серверов Telegram
async function tgPollLoop() {
  let offset = 0;
  try { await notify.tgCall('deleteWebhook', {}); } catch (e) { console.error('[tg poll] deleteWebhook:', e.message); }
  console.log('[tg poll] started');
  const health = alerts.streak('Telegram: связь с ботом (через прокси)');
  for (;;) {
    try {
      const updates = await notify.tgCall('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 35000);
      health.ok();
      for (const u of updates || []) {
        offset = u.update_id + 1;
        await handleTgUpdate(u);
      }
    } catch (e) {
      console.error('[tg poll]', e.message);
      health.fail(e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function handleMaxUpdate(u) {
  try {
    if (u.update_type === 'bot_started' && u.user) {
      await notify.maxSend(`user_id=${u.user.user_id}`, welcomeText('max'), maxAppKeyboard());
    } else if (u.update_type === 'message_created' && u.message) {
      const text = ((u.message.body && u.message.body.text) || '').trim();
      const rcp = u.message.recipient || {};
      const chatId = rcp.chat_id;
      if (!chatId) return;
      const isDialog = rcp.chat_type === 'dialog';
      if (text === '/id') {
        await notify.maxSend(`chat_id=${chatId}`, `chat_id: ${chatId}\nuser_id: ${u.message.sender && u.message.sender.user_id}`);
      } else if (/^\/(start|help)/.test(text) || (isDialog && rateLimit(`maxw:${chatId}`, 3, 60000))) {
        await notify.maxSend(`chat_id=${chatId}`, welcomeText('max'), maxAppKeyboard());
      }
    }
  } catch (e) {
    console.error('[max]', e.message);
    alerts.alert('MAX-бот', e.message);
  }
}

app.post('/webhooks/max/:secret', wrap(async (req, res) => {
  if (!config.max.webhookSecret || req.params.secret !== config.max.webhookSecret) return res.sendStatus(404);
  res.sendStatus(200);
  await handleMaxUpdate(req.body || {});
}));

// Long polling MAX (GET /updates). Работает только без вебхук-подписок — их снимаем при старте.
async function maxPollLoop() {
  try {
    const subs = await notify.maxCall('GET', '/subscriptions');
    for (const sub of (subs && subs.subscriptions) || []) {
      await notify.maxCall('DELETE', `/subscriptions?url=${encodeURIComponent(sub.url)}`).catch((e) => console.error('[max poll] unsubscribe:', e.message));
    }
  } catch (e) { console.error('[max poll] subscriptions:', e.message); }
  console.log('[max poll] started');
  let marker = null;
  const health = alerts.streak('MAX: связь с ботом');
  for (;;) {
    try {
      const q = `/updates?timeout=30&limit=100&types=message_created,bot_started${marker != null ? `&marker=${marker}` : ''}`;
      const r = await notify.maxCall('GET', q, undefined, 45000);
      health.ok();
      if (r && r.marker != null) marker = r.marker;
      for (const u of (r && r.updates) || []) await handleMaxUpdate(u);
    } catch (e) {
      console.error('[max poll]', e.message);
      health.fail(e);
      await new Promise((res) => setTimeout(res, 5000));
    }
  }
}

// ---------- админка ----------
// Вход по логину и паролю: не больше 10 попыток за 15 минут с одного IP
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && require('crypto').timingSafeEqual(x, y);
};
app.post('/api/admin/login', (req, res) => {
  if (!rateLimit(`login:${req.ip}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Слишком много попыток, подождите 15 минут' });
  }
  const { login, password } = req.body || {};
  const ok = config.adminLogin && config.adminPassword && config.adminToken &&
    safeEq(login || '', config.adminLogin) && safeEq(password || '', config.adminPassword);
  if (!ok) {
    console.warn(`[admin] failed login from ${req.ip}`);
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }
  console.log(`[admin] login from ${req.ip}`);
  res.json({ token: config.adminToken });
});

const admin = express.Router();
admin.use(requireAdmin);

admin.get('/orders', wrap(async (req, res) => {
  const status = req.query.status && req.query.status !== 'all' ? String(req.query.status) : null;
  const { rows } = await db.query(
    `SELECT * FROM orders WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT 200`, [status]);
  const ids = rows.map((r) => r.id);
  const items = ids.length
    ? (await db.query('SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id', [ids])).rows : [];
  res.json(rows.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) })));
}));

admin.patch('/orders/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const allowed = Object.keys(notify.STATUS_RU);
  if (b.status && !allowed.includes(b.status)) throw new HttpError(400, 'bad status');
  const before = await loadOrder(Number(req.params.id));
  if (!before) throw new HttpError(404, 'not found');
  const { rows } = await db.query(
    `UPDATE orders SET status = COALESCE($1, status), admin_note = COALESCE($2, admin_note),
       payment_status = COALESCE($3, payment_status), updated_at = now() WHERE id = $4 RETURNING *`,
    [b.status || null, b.admin_note != null ? str(b.admin_note, 1000) : null,
      ['none', 'succeeded', 'refunded'].includes(b.payment_status) ? b.payment_status : null, before.id],
  );
  const o = rows[0];
  if (b.status && b.status !== before.status) {
    const c = await db.query('SELECT platform, external_id FROM customers WHERE id=$1', [o.customer_id]);
    if (c.rows[0]) {
      notify.notifyCustomer(c.rows[0].platform, c.rows[0].external_id,
        `Заказ №${o.id}: статус «${notify.STATUS_RU[o.status]}»`);
    }
  }
  res.json(o);
}));

admin.get('/categories', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM categories ORDER BY sort, id')).rows);
}));

admin.post('/categories', wrap(async (req, res) => {
  const name = str(req.body && req.body.name, 100);
  if (!name) throw new HttpError(400, 'name required');
  const { rows } = await db.query('INSERT INTO categories (name, sort) VALUES ($1, $2) RETURNING *', [name, Number(req.body.sort) || 0]);
  res.status(201).json(rows[0]);
}));

admin.get('/products', wrap(async (req, res) => {
  res.json((await db.query('SELECT * FROM products ORDER BY category_id, sort, id')).rows);
}));

function productFields(b) {
  const f = {
    category_id: b.category_id ? Number(b.category_id) : null,
    name: str(b.name, 200),
    description: str(b.description, 1000) || null,
    price: Number(b.price),
    unit: str(b.unit, 10) || 'кг',
    step: Number(b.step) || 1,
    min_qty: Number(b.min_qty) || Number(b.step) || 1,
    // https-ссылка или файл с нашего сервера (/img/...)
    image_url: /^(https:\/\/|\/(?!\/))\S+$/.test(str(b.image_url, 500)) ? str(b.image_url, 500) : null,
    in_stock: b.in_stock !== false,
    sort: Number(b.sort) || 0,
  };
  if (!f.name || !(f.price >= 0) || !(f.step > 0)) throw new HttpError(400, 'Заполните название, цену и шаг');
  return f;
}

admin.post('/products', wrap(async (req, res) => {
  const f = productFields(req.body || {});
  const keys = Object.keys(f);
  const { rows } = await db.query(
    `INSERT INTO products (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
    Object.values(f));
  res.status(201).json(rows[0]);
}));

admin.put('/products/:id', wrap(async (req, res) => {
  const f = productFields(req.body || {});
  const keys = Object.keys(f);
  const { rows } = await db.query(
    `UPDATE products SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(',')}, updated_at=now()
      WHERE id=$${keys.length + 1} RETURNING *`,
    [...Object.values(f), Number(req.params.id)]);
  if (!rows[0]) throw new HttpError(404, 'not found');
  res.json(rows[0]);
}));

admin.delete('/products/:id', wrap(async (req, res) => {
  await db.query('DELETE FROM products WHERE id=$1', [Number(req.params.id)]);
  res.json({ ok: true });
}));

app.use('/api/admin', admin);

// ---------- статика ----------
app.get('/health', wrap(async (req, res) => {
  await db.query('SELECT 1');
  res.json({ ok: true });
}));
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, p) => {
    if (p.endsWith('.html')) res.set('Cache-Control', 'no-cache');
    else if (p.includes(`${path.sep}img${path.sep}`)) res.set('Cache-Control', 'public, max-age=604800');
  },
}));

// ---------- ошибки ----------
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad json' });
  console.error(err);
  alerts.alert('Сервер', `${req.method} ${req.path}: ${err.message}`, { key: `500|${req.method} ${req.route ? req.route.path : req.path}|${err.message}` });
  res.status(500).json({ error: 'Внутренняя ошибка. Попробуйте ещё раз.' });
});

process.on('unhandledRejection', (e) => {
  console.error('[unhandledRejection]', e);
  alerts.alert('Сервер', `Необработанная ошибка: ${(e && e.message) || e}`);
});
process.on('uncaughtException', (e) => {
  console.error('[uncaughtException]', e);
  alerts.alert('Сервер упал и перезапускается', (e && e.stack) || String(e));
  setTimeout(() => process.exit(1), 3000);   // даём оповещению уйти; systemd поднимет сервис
});

if (require.main === module) {
  migrate()
    .then(() => app.listen(config.port, config.host, () => {
      console.log(`[fish] listening on :${config.port}, public url ${config.publicUrl}`);
      if (config.telegram.botToken && config.telegram.polling) tgPollLoop();
      if (config.max.botToken && config.max.polling) maxPollLoop();
      console.log(`[fish] telegram=${!!config.telegram.botToken} tgProxy=${!!config.telegram.proxy} tgPolling=${config.telegram.polling} maxPolling=${config.max.polling} max=${!!config.max.botToken} payments=${config.paymentsEnabled} allowBrowser=${config.allowBrowser}`);
    }))
    .catch((e) => { console.error(e); process.exit(1); });
}

module.exports = app;
