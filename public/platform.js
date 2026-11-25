/* Единая обёртка над Telegram WebApp и MAX WebApp (bridge). */
(function () {
  'use strict';

  const TG_SDK = 'https://telegram.org/js/telegram-web-app.js';
  const MAX_SDK = 'https://st.max.ru/js/max-web-app.js';

  // Сначала локальная копия SDK (свой сервер в РФ отвечает быстро), при сбое — официальный CDN.
  // telegram.org из РФ часто тормозит: раньше после долгого простоя WebView перезагружался
  // и до 5–10 секунд показывал пустой экран, ожидая SDK.
  async function load(src) {
    if (await loadOne('vendor/' + src.split('/').pop() + '?v=2')) return true;
    return loadOne(src);
  }

  function loadOne(src) {
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
      setTimeout(() => resolve(false), 4000);
    });
  }

  const hash = location.hash || '';
  const query = location.search || '';
  // При перезагрузке WebView параметры из адреса могут пропасть — помним платформу в sessionStorage
  let remembered = '';
  try { remembered = sessionStorage.getItem('fish:platform') || ''; } catch (e) {}
  const looksTelegram = /tgWebApp/.test(hash) || /tgWebApp/.test(query) || (!hash && remembered === 'telegram');
  const looksMax = !looksTelegram && (/WebAppData|WebAppPlatform/.test(hash) || (!hash && remembered === 'max'));
  const remember = (pl) => { try { if (pl.name !== 'web') sessionStorage.setItem('fish:platform', pl.name); } catch (e) {} return pl; };

  function telegram() {
    const tg = window.Telegram && window.Telegram.WebApp;
    if (!tg || !tg.initData) return null;
    tg.ready();
    tg.expand && tg.expand();
    // Тема Telegram: фон приложения = secondary_bg, карточки = bg (как в нативных списках)
    const applyTheme = () => {
      const p = tg.themeParams || {};
      const root = document.documentElement.style;
      const map = {
        '--bg': p.secondary_bg_color || p.bg_color, '--card': p.section_bg_color || p.bg_color,
        '--text': p.text_color, '--hint': p.hint_color, '--link': p.link_color,
        '--accent': p.button_color, '--accent-text': p.button_text_color, '--danger': p.destructive_text_color,
      };
      Object.entries(map).forEach(([k, v]) => (v ? root.setProperty(k, v) : root.removeProperty(k)));
      if (tg.colorScheme) document.documentElement.dataset.theme = tg.colorScheme;
      try {
        const bg = p.secondary_bg_color || p.bg_color;
        if (bg) { tg.setHeaderColor(bg); tg.setBackgroundColor(bg); tg.setBottomBarColor && tg.setBottomBarColor(bg); }
      } catch (e) {}
    };
    applyTheme();
    tg.onEvent('themeChanged', applyTheme);

    return {
      name: 'telegram',
      label: 'Telegram',
      initData: tg.initData,
      user: tg.initDataUnsafe && tg.initDataUnsafe.user,
      canRequestPhone: typeof tg.requestContact === 'function' && tg.isVersionAtLeast && tg.isVersionAtLeast('6.9'),
      requestPhone() {
        return new Promise((resolve) => {
          try {
            tg.requestContact((ok, res) => {
              if (ok && res && res.response) {
                resolve({
                  payload: { tg_contact: res.response },
                  phone: res.responseUnsafe && res.responseUnsafe.contact && res.responseUnsafe.contact.phone_number,
                });
              } else resolve(null);
            });
          } catch (e) { resolve(null); }
        });
      },
      openLink(url) { tg.openLink(url); },
      openSupport(url) {
        if (/^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url); else tg.openLink(url);
      },
      back: {
        show(cb) { tg.BackButton.offClick(this._cb || (() => {})); this._cb = cb; tg.BackButton.onClick(cb); tg.BackButton.show(); },
        hide() { if (this._cb) tg.BackButton.offClick(this._cb); this._cb = null; tg.BackButton.hide(); },
      },
      haptic(type) { try { tg.HapticFeedback.notificationOccurred(type); } catch (e) {} },
      tap() { try { tg.HapticFeedback.impactOccurred('light'); } catch (e) {} },
      confirmClose(on) { try { on ? tg.enableClosingConfirmation() : tg.disableClosingConfirmation(); } catch (e) {} },
      close() { try { tg.close(); } catch (e) {} },
      // Возврат из свёрнутого состояния (шторка, Bot API 8.0) и смена размера окна
      onResume(cb) {
        try { tg.onEvent('activated', cb); } catch (e) {}
        try { tg.onEvent('viewportChanged', (e) => { if (!e || e.isStateStable) cb(); }); } catch (e) {}
      },
    };
  }

  function max() {
    const w = window.WebApp;
    if (!w || !w.initData) return null;
    try { w.ready && w.ready(); } catch (e) {}
    const user = w.initDataUnsafe && w.initDataUnsafe.user;
    return {
      name: 'max',
      label: 'MAX',
      initData: w.initData,
      user,
      canRequestPhone: typeof w.requestContact === 'function',
      async requestPhone() {
        try {
          const r = await w.requestContact();
          if (r && r.phone) return { payload: { max_contact: { phone: r.phone, authDate: r.authDate, hash: r.hash } }, phone: r.phone };
        } catch (e) { /* пользователь отказался */ }
        return null;
      },
      openLink(url) { try { w.openLink(url); } catch (e) { location.href = url; } },
      openSupport(url) {
        try { if (/^https:\/\/max\.ru\//.test(url)) w.openMaxLink(url); else w.openLink(url); } catch (e) { location.href = url; }
      },
      back: {
        show(cb) { try { if (this._cb) w.BackButton.offClick(this._cb); this._cb = cb; w.BackButton.onClick(cb); w.BackButton.show(); } catch (e) {} },
        hide() { try { if (this._cb) w.BackButton.offClick(this._cb); this._cb = null; w.BackButton.hide(); } catch (e) {} },
      },
      haptic(type) { try { w.HapticFeedback.notificationOccurred(type); } catch (e) {} },
      tap() { try { w.HapticFeedback.impactOccurred('light'); } catch (e) {} },
      confirmClose(on) { try { on ? w.enableClosingConfirmation() : w.disableClosingConfirmation(); } catch (e) {} },
      close() { try { w.close(); } catch (e) {} },
      onResume() {},
    };
  }

  function web() {
    let dev = '';
    try {
      dev = localStorage.getItem('devUser') || ('dev-' + Math.random().toString(36).slice(2, 10));
      localStorage.setItem('devUser', dev);
    } catch (e) { dev = 'dev'; }
    return {
      name: 'web', label: 'браузер', initData: '', user: null, devUser: dev,
      canRequestPhone: false,
      requestPhone: async () => null,
      openLink(url) { window.open(url, '_blank') || (location.href = url); },
      openSupport(url) { window.open(url, '_blank') || (location.href = url); },
      back: { show() {}, hide() {} },
      haptic() {}, tap() {}, confirmClose() {}, close() {}, onResume() {},
    };
  }

  window.platformReady = (async () => {
    if (looksTelegram) {
      await load(TG_SDK);
      const t = telegram();
      if (t) return remember(t);
    }
    if (looksMax) {
      await load(MAX_SDK);
      const m = max();
      if (m) return remember(m);
    }
    // Параметры пропали из адреса — пробуем оба SDK (локальные копии, это быстро)
    if (!looksMax) { await load(MAX_SDK); const m = max(); if (m) return remember(m); }
    if (!looksTelegram) { await load(TG_SDK); const t = telegram(); if (t) return remember(t); }
    return web();
  })();
})();
