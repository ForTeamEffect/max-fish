'use strict';

const crypto = require('crypto');
const config = require('../config');

const API = 'https://api.yookassa.ru/v3';

function authHeader() {
  const { shopId, secretKey } = config.yookassa;
  return 'Basic ' + Buffer.from(`${shopId}:${secretKey}`).toString('base64');
}

async function call(method, path, body, idempotenceKey) {
  const headers = { Authorization: authHeader(), 'Content-Type': 'application/json' };
  if (idempotenceKey) headers['Idempotence-Key'] = idempotenceKey;
  const r = await fetch(API + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`yookassa ${method} ${path}: ${r.status} ${j.description || JSON.stringify(j)}`);
  return j;
}

const fmt = (n) => Number(n).toFixed(2);

/**
 * Создаёт платёж через СБП. Возвращает { id, status, url } — url ведёт на страницу ЮKassa
 * с QR-кодом / выбором банка (на телефоне сразу открывается банковское приложение).
 */
async function createSbpPayment(order, items) {
  const body = {
    amount: { value: fmt(order.total), currency: 'RUB' },
    payment_method_data: { type: 'sbp' },
    confirmation: { type: 'redirect', return_url: `${config.publicUrl}/paid.html?order=${order.id}` },
    capture: true,
    description: `Заказ №${order.id}`.slice(0, 128),
    metadata: { order_id: String(order.id) },
  };
  if (config.yookassa.sendReceipt) {
    const phone = String(order.phone).replace(/\D/g, '');
    body.receipt = {
      customer: { phone },
      items: items.map((it) => ({
        description: it.name.slice(0, 128),
        quantity: Number(it.qty).toFixed(3),
        amount: { value: fmt(it.price), currency: 'RUB' },
        vat_code: config.yookassa.vatCode,
        payment_mode: 'full_payment',
        payment_subject: 'commodity',
        measure: it.unit === 'кг' ? 'kilogram' : 'piece',
      })),
    };
    if (config.yookassa.taxSystemCode) body.receipt.tax_system_code = config.yookassa.taxSystemCode;
  }
  const p = await call('POST', '/payments', body, `order-${order.id}-${crypto.randomUUID()}`);
  return { id: p.id, status: p.status, url: p.confirmation && p.confirmation.confirmation_url };
}

/** Актуальный статус платежа (используем и в вебхуке — не доверяем телу уведомления). */
const getPayment = (id) => call('GET', `/payments/${encodeURIComponent(id)}`);

module.exports = { createSbpPayment, getPayment };
