'use strict';

const env = process.env;

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

module.exports = {
  port: Number(env.PORT || 3000),
  host: env.HOST || '0.0.0.0',
  publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://fish:fish@localhost:5432/fish',

  shopName: env.SHOP_NAME || 'Рыбный магазин',
  shopPhone: env.SHOP_PHONE || '',
  pickupAddress: env.PICKUP_ADDRESS || '',
  minOrderSum: Number(env.MIN_ORDER_SUM || 0),
  deliveryEnabled: env.DELIVERY_ENABLED !== '0',

  // Реквизиты для юридических страниц (пользовательское соглашение, политика ПД, правообладатель)
  legal: {
    entity: env.LEGAL_ENTITY || '',        // ИП Иванов Иван Иванович / ООО «Рыба»
    inn: env.LEGAL_INN || '',
    ogrn: env.LEGAL_OGRN || '',            // ОГРН или ОГРНИП
    address: env.LEGAL_ADDRESS || '',      // юридический адрес / адрес регистрации ИП
    email: env.LEGAL_EMAIL || '',          // для обращений по персональным данным
    supportUrl: env.SUPPORT_URL || '',     // общая ссылка поддержки (если есть)
    supportTg: env.SUPPORT_TG || '',       // https://t.me/username — показывается только в Telegram
    supportMaxPhone: env.SUPPORT_MAX_PHONE || '', // телефон для связи в MAX — показывается только в MAX
    supportEmail: env.SUPPORT_EMAIL || env.LEGAL_EMAIL || '',
    // дата редакции документов; меняйте при изменении текста — фиксируется в согласии
    version: env.LEGAL_VERSION || '2026-11-25',
  },
  // Передавать ли ФИО/телефон/адрес в уведомлениях менеджерам через Telegram
  // (Telegram — иностранный сервис: это трансграничная передача ПД). По умолчанию — нет.
  tgNotifyPii: env.TG_NOTIFY_PII === '1',

  // Открытие приложения в обычном браузере без подписи мессенджера (только для отладки!)
  allowBrowser: env.ALLOW_BROWSER === '1',
  // Сколько секунд считаем initData свежими
  initDataTtl: Number(env.INIT_DATA_TTL || 604800),

  adminToken: env.ADMIN_TOKEN || '',
  // Вход в админку по логину/паролю (выдаёт ADMIN_TOKEN). Пусто — только по токену.
  adminLogin: env.ADMIN_LOGIN || '',
  adminPassword: env.ADMIN_PASSWORD || '',

  telegram: {
    botToken: env.TG_BOT_TOKEN || '',
    adminChatIds: list(env.TG_ADMIN_CHAT_IDS),
    webhookSecret: env.TG_WEBHOOK_SECRET || '',
    botUsername: (env.TG_BOT_USERNAME || '').replace(/^@/, ''),
    // Прокси для api.telegram.org (http://... или socks — только http(s) поддерживается undici)
    proxy: env.TG_PROXY || '',
    // 1 — получать обновления опросом getUpdates вместо вебхука
    polling: env.TG_POLLING === '1',
  },
  max: {
    botToken: env.MAX_BOT_TOKEN || '',
    apiUrl: (env.MAX_API_URL || 'https://platform-api2.max.ru').replace(/\/$/, ''),
    adminChatIds: list(env.MAX_ADMIN_CHAT_IDS),   // id групповых чатов
    adminUserIds: list(env.MAX_ADMIN_USER_IDS),   // id пользователей (личка с ботом)
    botUsername: env.MAX_BOT_USERNAME || '',
    webhookSecret: env.MAX_WEBHOOK_SECRET || '',
    // 1 — забирать обновления опросом GET /updates (вебхук MAX не ходит на нестандартный порт)
    polling: env.MAX_POLLING === '1',
  },
  // Оповещения об ошибках. По умолчанию — те же получатели, что и для заявок.
  alerts: {
    enabled: env.ALERTS !== '0',
    tgChatIds: env.ALERT_TG_CHAT_IDS !== undefined ? list(env.ALERT_TG_CHAT_IDS) : list(env.TG_ADMIN_CHAT_IDS),
    maxChatIds: env.ALERT_MAX_CHAT_IDS !== undefined ? list(env.ALERT_MAX_CHAT_IDS) : list(env.MAX_ADMIN_CHAT_IDS),
    maxUserIds: env.ALERT_MAX_USER_IDS !== undefined ? list(env.ALERT_MAX_USER_IDS) : list(env.MAX_ADMIN_USER_IDS),
    repeatMin: Number(env.ALERT_REPEAT_MIN || 15),
  },
  yookassa: {
    shopId: env.YOOKASSA_SHOP_ID || '',
    secretKey: env.YOOKASSA_SECRET_KEY || '',
    // Передавать чек по 54-ФЗ (нужно, если в ЮKassa подключены чеки)
    sendReceipt: env.YOOKASSA_RECEIPT === '1',
    vatCode: Number(env.YOOKASSA_VAT_CODE || 1), // 1 = без НДС
    taxSystemCode: env.YOOKASSA_TAX_SYSTEM ? Number(env.YOOKASSA_TAX_SYSTEM) : undefined,
  },
};

module.exports.paymentsEnabled = Boolean(module.exports.yookassa.shopId && module.exports.yookassa.secretKey);
