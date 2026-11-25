'use strict';
/**
 * Одноразовая настройка ботов после деплоя:
 *   sudo -u fish node scripts/setup-bots.js   (или docker compose exec app node scripts/setup-bots.js)
 * Telegram: вебхук (/start → кнопка) + кнопка меню «Каталог», открывающая мини-приложение.
 * MAX: подписка на вебхук (bot_started / сообщения). Само мини-приложение в MAX
 *      привязывается к боту в кабинете business.max.ru (раздел бота → Мини-приложение → URL).
 */
// Подхватываем .env (Node 18 не умеет --env-file); переменные окружения имеют приоритет
const fs = require('fs');
const envPath = require('path').join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const config = require('../server/config');
const { tgCall, maxCall } = require('../server/notify');

async function main() {
  if (!config.publicUrl.startsWith('https://')) {
    console.warn(`⚠ PUBLIC_URL=${config.publicUrl} — мессенджеры требуют https`);
  }

  if (config.telegram.botToken) {
    if (config.telegram.polling) {
      console.log('  Telegram: режим опроса (TG_POLLING=1) — вебхук не ставим, сервис сам забирает обновления');
    } else {
      if (!config.telegram.webhookSecret) throw new Error('Задайте TG_WEBHOOK_SECRET');
      await tgCall('setWebhook', {
        url: `${config.publicUrl}/webhooks/telegram/${config.telegram.webhookSecret}`,
        allowed_updates: ['message'],
      });
    }
    await tgCall('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Каталог', web_app: { url: config.publicUrl + '/' } },
    });
    await tgCall('setMyCommands', { commands: [{ command: 'start', description: 'Открыть каталог' }] });
    const me = await tgCall('getMe', {});
    console.log(`✓ Telegram @${me.username}: кнопка меню настроена`);
  } else {
    console.log('– Telegram: TG_BOT_TOKEN не задан, пропускаю');
  }

  if (config.max.botToken) {
    if (config.max.polling) {
      const me = await maxCall('GET', '/me');
      console.log(`✓ MAX ${me && (me.username || me.name)}: режим опроса (MAX_POLLING=1), вебхук не нужен`);
      console.log(`  Не забудьте в business.max.ru указать URL мини-приложения: ${config.publicUrl}/`);
      return;
    }
    if (!config.max.webhookSecret) throw new Error('Задайте MAX_WEBHOOK_SECRET');
    const me = await maxCall('GET', '/me');
    const url = `${config.publicUrl}/webhooks/max/${config.max.webhookSecret}`;
    const subs = await maxCall('GET', '/subscriptions').catch(() => ({ subscriptions: [] }));
    for (const s of (subs.subscriptions || [])) {
      if (s.url !== url && s.url.includes('/webhooks/max/')) {
        await maxCall('DELETE', `/subscriptions?url=${encodeURIComponent(s.url)}`).catch(() => {});
      }
    }
    await maxCall('POST', '/subscriptions', { url, update_types: ['bot_started', 'message_created'] });
    console.log(`✓ MAX ${me && (me.username || me.name)}: вебхук подписан`);
    console.log(`  Не забудьте в business.max.ru указать URL мини-приложения: ${config.publicUrl}/`);
  } else {
    console.log('– MAX: MAX_BOT_TOKEN не задан, пропускаю');
  }
}

main().catch((e) => { console.error('✗', e.message); process.exit(1); });
