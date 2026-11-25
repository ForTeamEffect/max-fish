# Рыбный магазин — мини-приложение для MAX и Telegram

Каталог → корзина → заявка. Телефон берётся из мессенджера (нативный запрос контакта), если пользователь отказался или клиент старый — вводится вручную. Повторно телефон не спрашивается: он сохраняется за клиентом.

Заявки приходят администраторам в Telegram и/или MAX и видны в веб-админке `/admin.html` (смена статуса, заметки, редактирование каталога). Клиенту приходят сообщения о приёме заявки, смене статуса и оплате.

Оплата: при получении или **СБП онлайн через ЮKassa** (QR / переход в банковское приложение). Статус оплаты подтверждается вебхуком ЮKassa (тело уведомления перепроверяется запросом к API).

## Стек

Node.js 20 + Express, PostgreSQL, фронтенд без сборки (vanilla JS). Миграции применяются автоматически при старте.

```
server/          API, проверка подписи initData (Telegram и MAX), уведомления, ЮKassa
public/          мини-приложение (index.html), админка (admin.html), страница после оплаты
migrations/      SQL-схема + стартовый каталог
scripts/         setup-bots.js — вебхуки и кнопка меню ботов
deploy/          nginx, systemd
```

## Запуск на сервере (Docker)

```bash
git clone … /opt/max-fish && cd /opt/max-fish   # или scp
cp .env.example .env && nano .env               # PUBLIC_URL, POSTGRES_PASSWORD, ADMIN_TOKEN, токены
docker compose up -d --build
curl localhost:3000/health                       # {"ok":true}
```

Nginx + HTTPS (обязателен — мессенджеры открывают мини-приложения только по https):

```bash
cp deploy/nginx.conf /etc/nginx/sites-available/fish   # поправить server_name
ln -s /etc/nginx/sites-available/fish /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d fish.example.ru
```

Без Docker: Node 20 + свой Postgres, `npm ci --omit=dev`, `DATABASE_URL` в `.env`, `deploy/fish.service`.

## Подключение ботов

**Telegram**
1. @BotFather → `/newbot` → токен в `TG_BOT_TOKEN`; `TG_WEBHOOK_SECRET` — случайная строка.
2. `docker compose exec app node scripts/setup-bots.js` — ставит вебхук и кнопку меню «Каталог».
3. Написать боту `/id` в нужном чате (или добавить бота в группу менеджеров и написать там) → id в `TG_ADMIN_CHAT_IDS`, перезапустить: `docker compose up -d`.
4. Опционально в @BotFather: `/newapp` для прямой ссылки `t.me/bot/app`.

**MAX**
1. business.max.ru → Чат-боты → создать бота, токен в `MAX_BOT_TOKEN`, имя в `MAX_BOT_USERNAME`, `MAX_WEBHOOK_SECRET` — случайная строка.
2. В настройках бота подключить мини-приложение с URL = `PUBLIC_URL/`.
3. `docker compose exec app node scripts/setup-bots.js` — подписка на вебхук.
4. `/id` боту → `MAX_ADMIN_USER_IDS` (личка) или `MAX_ADMIN_CHAT_IDS` (группа).

**ЮKassa / СБП**
1. В личном кабинете ЮKassa подключить способ оплаты «СБП».
2. `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` (Интеграция → Ключи API).
3. Интеграция → HTTP-уведомления: URL `PUBLIC_URL/webhooks/yookassa`, события `payment.succeeded`, `payment.canceled`.
4. Если подключены чеки 54-ФЗ — `YOOKASSA_RECEIPT=1` и ставка `YOOKASSA_VAT_CODE`.

Без ключей ЮKassa вариант «СБП онлайн» просто скрыт.

## Важно про весовой товар

Цена в каталоге — за кг, количество с шагом (например 0,5 кг). Фактический вес при сборке может отличаться — в приложении это написано. При онлайн-оплате клиент платит по расчётной сумме; разницу менеджер решает при выдаче (или используйте оплату при получении для весового товара).

## Разработка

```bash
npm install
DATABASE_URL=postgres://… ALLOW_BROWSER=1 ADMIN_TOKEN=dev npm start   # http://localhost:3000
npm test
```

`ALLOW_BROWSER=1` позволяет открыть приложение в обычном браузере без подписи мессенджера — **в проде не включать**.

## Безопасность

- Каждый запрос мини-приложения подписан мессенджером (`initData`), сервер проверяет HMAC и срок (`INIT_DATA_TTL`, по умолчанию 7 дней — мини-приложение может долго висеть свёрнутым, а initData обновляется только при новом открытии).
- Цены и суммы считаются только на сервере из БД.
- Телефон из Telegram проверяется по подписи; из MAX — принимается от нативного диалога (флаг `phone_verified`).
- Админка — по `ADMIN_TOKEN` (Bearer). Сделайте его длинным; при желании закройте `/admin.html` и `/api/admin` в nginx по IP или basic-auth.

## Сеть сервера

- API MAX подписан УЦ Минцифры — сертификат лежит в `certs/` и подключён только для приложения через `NODE_EXTRA_CA_CERTS` (системное хранилище не менялось).
- `api.telegram.org` с сервера напрямую недоступен. Запросы к Bot API идут через локальный xray-клиент (служба `xray-fish`, VLESS, `127.0.0.1:10809`) — `TG_PROXY`. Обновления бота забираются опросом (`TG_POLLING=1`), входящий вебхук от Telegram не нужен.

## Требования площадок (MAX / Telegram)

- Юридические страницы: `/legal/terms`, `/legal/privacy`, `/legal/consent`, `/legal/about` (правообладатель + поддержка). Тексты — шаблон из `server/legal.js`, реквизиты берутся из `.env`; незаполненные поля подсвечены жёлтым. Перед публикацией покажите тексты юристу.
- Согласие на обработку ПД — отдельный документ и обязательная галочка при оформлении (не предустановлена); в заказе сохраняются время и редакция (`consent_at`, `consent_version`).
- 152-ФЗ: БД и сервер в РФ. В Telegram менеджерам уходит заказ без ФИО/телефона/адреса (`TG_NOTIFY_PII=0`), полные данные — в админке и в MAX. Не забудьте подать уведомление об обработке ПД в Роскомнадзор (pd.rkn.gov.ru), если ещё не подано.
- Технические: проверка initData (HMAC) на сервере, `WebApp.ready()`, BackButton, ширина от 320 px, тёмная тема (Telegram — по themeParams, MAX — по системной теме), безопасные зоны (`env(safe-area-inset-*)` + `--tg-safe-area-inset-*`). Иконки — встроенные SVG, без эмодзи.
