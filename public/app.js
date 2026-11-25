(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    platform: null,
    config: {},
    categories: [],
    products: [],
    byId: new Map(),
    cart: {},            // product_id -> qty
    activeCat: 'all',
    screen: 'catalog',
    me: null,
    phoneAsked: false,
    lastOrder: null,
    submitting: false,
  };

  const CAT_ICON = [[/икр/i, 'roe'], [/кревет|мид|морепрод|кальмар|краб/i, 'shrimp'], [/копч|вял/i, 'smoke'], [/замор/i, 'snow'], [/.*/, 'fish']];
  const catIcon = (cat) => (CAT_ICON.find(([re]) => re.test((cat && cat.name) || '')) || [0, 'fish'])[1];
  const icon = (name, cls) => `<svg class="${cls || 'ic'}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const money = (n) => Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
  const fmtQty = (n) => Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  const round3 = (n) => Math.round(n * 1000) / 1000;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- отчёты об ошибках (бот пришлёт их админам) ----------
  const reported = new Set();
  function report(message, extra = {}) {
    try {
      message = String(message || '').slice(0, 300);
      if (!message || reported.has(message) || reported.size > 10) return;
      reported.add(message);
      fetch('/api/client-error', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, platform: state.platform && state.platform.name, ua: navigator.userAgent, ...extra }),
      }).catch(() => {});
    } catch (e) {}
  }
  window.addEventListener('error', (e) => {
    // «Script error.» — ошибки чужих скриптов без подробностей (расширения, SDK), шума больше чем пользы
    if (!e.message || e.message === 'Script error.' || (e.filename && !e.filename.startsWith(location.origin))) return;
    report(e.message, { where: 'JS', source: (e.filename || '').replace(location.origin, ''), line: e.lineno });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    report((r && r.message) || String(r), { where: 'Promise' });
  });

  // ---------- API ----------
  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', 'X-Platform': state.platform.name };
    if (state.platform.initData) headers['X-Init-Data'] = state.platform.initData;
    if (state.platform.devUser) headers['X-Dev-User'] = state.platform.devUser;
    let r;
    try {
      r = await fetch(path, { ...opts, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    } catch (e) {
      throw new Error('Нет соединения с сервером. Проверьте интернет.');
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = r.status === 401 && state.platform.name !== 'web'
        ? 'Сессия устарела: закройте приложение и откройте его снова из чата с ботом.'
        : data.error || 'Ошибка ' + r.status;
      const err = new Error(msg);
      err.status = r.status;
      throw err;
    }
    return data;
  }

  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ---------- корзина ----------
  function loadCart() {
    try { state.cart = JSON.parse(localStorage.getItem('cart') || '{}') || {}; } catch (e) { state.cart = {}; }
    // убираем то, чего нет в каталоге
    Object.keys(state.cart).forEach((id) => { if (!state.byId.has(Number(id))) delete state.cart[id]; });
  }
  function saveCart() {
    try { localStorage.setItem('cart', JSON.stringify(state.cart)); } catch (e) {}
  }
  function cartItems() {
    return Object.entries(state.cart)
      .map(([id, qty]) => ({ p: state.byId.get(Number(id)), qty }))
      .filter((x) => x.p && x.qty > 0);
  }
  function cartTotal() {
    return cartItems().reduce((s, x) => s + Math.round(x.p.price * x.qty * 100) / 100, 0);
  }
  function changeQty(id, dir) {
    const p = state.byId.get(id);
    const cur = state.cart[id] || 0;
    let next;
    if (dir > 0) next = cur ? round3(cur + Number(p.step)) : Math.max(Number(p.min_qty), Number(p.step));
    else next = round3(cur - Number(p.step));
    if (next < Number(p.min_qty) - 1e-9) next = 0;
    if (next > 999) return;
    if (next) state.cart[id] = next; else delete state.cart[id];
    saveCart();
    state.platform.tap();
    renderQty(id);
    renderCart();
    updateBar();
  }

  // ---------- каталог ----------
  function renderCats() {
    const cats = [{ id: 'all', name: 'Все' }, ...state.categories.filter((c) => state.products.some((p) => p.category_id === c.id))];
    $('cats').innerHTML = cats.map((c) =>
      `<button type="button" class="chip${String(state.activeCat) === String(c.id) ? ' on' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('');
  }

  function productCard(p) {
    const img = p.image_url
      ? `<img src="${esc(p.image_url)}" alt="" loading="lazy">`
      : `${icon(catIcon(state.categories.find((c) => c.id === p.category_id)), 'ph')}`;
    return `<article class="card" data-id="${p.id}">
      <div class="pic">${img}</div>
      <div class="info">
        <h3>${esc(p.name)}</h3>
        ${p.description ? `<p>${esc(p.description)}</p>` : ''}
        <div class="row">
          <div class="price">${money(p.price)}<small> / ${esc(p.unit)}</small></div>
          <div class="qty" id="qty-${p.id}"></div>
        </div>
      </div>
    </article>`;
  }

  function renderQty(id) {
    const el = $('qty-' + id);
    if (!el) return;
    const p = state.byId.get(id);
    const q = state.cart[id] || 0;
    el.innerHTML = q
      ? `<button type="button" class="qbtn" data-act="dec" data-id="${id}" aria-label="Меньше">−</button>
         <span class="qval">${fmtQty(q)} ${esc(p.unit)}</span>
         <button type="button" class="qbtn" data-act="inc" data-id="${id}" aria-label="Больше">+</button>`
      : `<button type="button" class="add" data-act="inc" data-id="${id}">В корзину</button>`;
  }

  function renderProducts() {
    const list = state.products.filter((p) => state.activeCat === 'all' || String(p.category_id) === String(state.activeCat));
    if (!list.length) {
      $('products').innerHTML = '<div class="empty">Товаров пока нет</div>';
      return;
    }
    $('products').innerHTML = list.map(productCard).join('');
    list.forEach((p) => renderQty(p.id));
  }

  // ---------- оформление ----------
  function renderCart() {
    const items = cartItems();
    if (!items.length) {
      $('cartList').innerHTML = '<div class="empty">Корзина пуста</div>';
      if (state.screen === 'checkout') show('catalog');
      return;
    }
    $('cartList').innerHTML = items.map(({ p, qty }) => `
      <div class="cart-row">
        <div class="cart-name">${esc(p.name)}<small>${money(p.price)} / ${esc(p.unit)}</small></div>
        <div class="qty" id="cqty-${p.id}">
          <button type="button" class="qbtn" data-act="dec" data-id="${p.id}">−</button>
          <span class="qval">${fmtQty(qty)} ${esc(p.unit)}</span>
          <button type="button" class="qbtn" data-act="inc" data-id="${p.id}">+</button>
        </div>
        <div class="cart-sum">${money(Math.round(p.price * qty * 100) / 100)}</div>
      </div>`).join('') +
      `<div class="cart-total"><span>Итого</span><b>${money(cartTotal())}</b></div>`;
    $('weightNote').hidden = !items.some(({ p }) => p.unit === 'кг');
  }

  function updateBar() {
    const bar = $('bottomBar');
    const btn = $('mainBtn');
    const n = cartItems().length;
    if (state.screen === 'catalog' && n) {
      bar.hidden = false;
      btn.innerHTML = `Оформить · ${money(cartTotal())}`;
      btn.disabled = false;
    } else if (state.screen === 'checkout') {
      bar.hidden = false;
      const pay = selectedPay();
      btn.textContent = state.submitting ? 'Отправляем…' : pay === 'sbp' ? `Оформить и оплатить · ${money(cartTotal())}` : 'Отправить заявку';
      btn.disabled = state.submitting;
    } else {
      bar.hidden = true;
    }
  }

  const selectedPay = () => (document.querySelector('input[name=payment_method]:checked') || {}).value;
  const selectedDelivery = () => (document.querySelector('input[name=delivery_type]:checked') || {}).value;

  function setPhoneHint() {
    const hint = $('phoneHint');
    const btn = $('sharePhone');
    btn.hidden = !state.platform.canRequestPhone;
    if (state.me && state.me.phone && $('phone').value === state.me.phone) {
      hint.textContent = state.me.phone_verified ? `Номер из ${state.platform.label}` : 'Номер из прошлого заказа';
      btn.hidden = true;
    } else if (state.platform.canRequestPhone) {
      hint.textContent = `Можно ввести вручную или взять номер из ${state.platform.label}`;
    } else {
      hint.textContent = '';
    }
  }

  async function askPhone() {
    if (!state.platform.canRequestPhone) return;
    const res = await state.platform.requestPhone();
    if (!res) {
      $('phoneHint').textContent = 'Номер не получен — введите его вручную';
      $('phone').focus();
      return;
    }
    if (res.phone) $('phone').value = formatPhone(res.phone);
    try {
      const saved = await api('/api/me/phone', { method: 'POST', body: res.payload });
      state.me = { ...(state.me || {}), ...saved };
      $('phone').value = saved.phone;
      state.platform.haptic('success');
    } catch (e) {
      // сервер не принял — оставляем то, что пришло, пользователь может поправить
    }
    setPhoneHint();
  }

  // +7 (900) 123-45-67 — только для отображения во время ввода
  function formatPhone(v) {
    let d = String(v).replace(/\D/g, '');
    if (!d) return '';
    if (d[0] === '8') d = '7' + d.slice(1);
    if (d[0] === '9') d = '7' + d;
    if (d[0] !== '7') return '+' + d.slice(0, 15);
    d = d.slice(0, 11);
    let out = '+7';
    if (d.length > 1) out += ' (' + d.slice(1, 4);
    if (d.length >= 4) out += ')';
    if (d.length > 4) out += ' ' + d.slice(4, 7);
    if (d.length > 7) out += '-' + d.slice(7, 9);
    if (d.length > 9) out += '-' + d.slice(9, 11);
    return out;
  }
  const phoneValid = (v) => {
    const d = String(v).replace(/\D/g, '');
    return (d.length === 11 && /^[78]/.test(d)) || (d.length === 10 && d[0] === '9') || (d.length >= 10 && d.length <= 15 && !/^[78]/.test(d));
  };

  function prefillForm() {
    const draft = (() => { try { return JSON.parse(localStorage.getItem('form') || '{}'); } catch (e) { return {}; } })();
    const u = state.platform.user;
    if (!$('name').value) $('name').value = draft.name || (state.me && state.me.name) || (u && [u.first_name, u.last_name].filter(Boolean).join(' ')) || '';
    if (!$('phone').value) $('phone').value = (state.me && state.me.phone) || draft.phone || '';
    if (!$('address').value && draft.address) $('address').value = draft.address;
    if (draft.delivery_type === 'delivery' && state.config.deliveryEnabled) {
      document.querySelector('input[name=delivery_type][value=delivery]').checked = true;
    }
    $('addressField').hidden = selectedDelivery() !== 'delivery';
    $('pickupHint').hidden = selectedDelivery() === 'delivery';
    setPhoneHint();
  }

  function saveDraft() {
    try {
      localStorage.setItem('form', JSON.stringify({
        name: $('name').value, phone: $('phone').value, address: $('address').value, delivery_type: selectedDelivery(),
      }));
    } catch (e) {}
  }

  function showError(msg) {
    const e = $('formError');
    e.textContent = msg;
    e.hidden = !msg;
    if (msg) { e.scrollIntoView({ behavior: 'smooth', block: 'center' }); state.platform.haptic('error'); }
  }

  async function submit() {
    if (state.submitting) return;
    showError('');
    const name = $('name').value.trim();
    const phone = $('phone').value.trim();
    const delivery = selectedDelivery();
    const address = $('address').value.trim();
    if (!name) { $('name').focus(); return showError('Укажите, как к вам обращаться'); }
    if (!phoneValid(phone)) { $('phone').focus(); return showError('Проверьте номер телефона'); }
    if (delivery === 'delivery' && address.length < 5) { $('address').focus(); return showError('Укажите адрес доставки'); }
    if (!$('consent').checked) return showError('Отметьте согласие с условиями и на обработку персональных данных');
    const total = cartTotal();
    if (state.config.minOrderSum && total < state.config.minOrderSum) {
      return showError(`Минимальная сумма заказа — ${money(state.config.minOrderSum)}`);
    }

    state.submitting = true;
    updateBar();
    saveDraft();
    try {
      const res = await api('/api/orders', {
        method: 'POST',
        body: {
          name, phone, delivery_type: delivery, address,
          desired_time: $('desired_time').value, comment: $('comment').value,
          payment_method: selectedPay(),
          consent: $('consent').checked,
          items: cartItems().map(({ p, qty }) => ({ product_id: p.id, qty })),
        },
      });
      state.cart = {};
      saveCart();
      $('comment').value = '';
      $('desired_time').value = '';
      state.lastOrder = res.order;
      state.platform.haptic('success');
      renderProducts();
      showDone(res);
    } catch (e) {
      if (e.status === 409) await loadCatalog().catch(() => {});
      // 4xx — обычные ошибки ввода/лимиты; админу шлём сбои сервера и сети
      if (!e.status || e.status >= 500) report('Заказ не отправился: ' + e.message, { where: 'оформление' });
      showError(e.message);
    } finally {
      state.submitting = false;
      updateBar();
    }
  }

  function showDone(res) {
    const o = res.order;
    $('doneTitle').textContent = `Заявка №${o.id} принята`;
    const sbp = o.payment_method === 'sbp';
    $('doneText').textContent = sbp && res.payment_url
      ? `Сумма ${money(o.total)}. Нажмите кнопку ниже — откроется оплата через СБП в приложении вашего банка.`
      : 'Мы свяжемся с вами для подтверждения заказа.';
    $('payNowBtn').hidden = !(sbp && res.payment_url);
    $('payNowBtn').dataset.url = res.payment_url || '';
    $('payNowBtn').dataset.order = o.id;
    $('doneError').hidden = !res.payment_error;
    $('doneError').textContent = res.payment_error || '';
    show('done');
  }

  // ---------- заказы ----------
  const PAY_STATUS = { pending: 'ожидает оплаты', succeeded: 'оплачен', canceled: 'оплата не прошла', refunded: 'возврат' };

  async function renderOrders() {
    const list = $('ordersList');
    list.innerHTML = '<div class="skeleton"></div>';
    try {
      const orders = await api('/api/orders');
      if (!orders.length) { list.innerHTML = '<div class="empty">Заказов пока нет</div>'; return; }
      list.innerHTML = orders.map((o) => {
        const date = new Date(o.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        const canPay = state.config.paymentsEnabled && o.status !== 'cancelled' && o.status !== 'done' && o.payment_status !== 'succeeded' && o.payment_method === 'sbp';
        const canCancel = o.status === 'new' && o.payment_status !== 'succeeded';
        return `<article class="order st-${o.status}">
          <div class="order-head"><b>№${o.id}</b><span class="badge">${esc(o.status_text)}</span></div>
          <div class="order-meta">${esc(date)} · ${o.delivery_type === 'delivery' ? 'доставка' : 'самовывоз'}${o.payment_method === 'sbp' ? ' · СБП: ' + (PAY_STATUS[o.payment_status] || '—') : ''}</div>
          <ul>${o.items.map((i) => `<li>${esc(i.name)} — ${fmtQty(i.qty)} ${esc(i.unit)}</li>`).join('')}</ul>
          <div class="order-foot"><b>${money(o.total)}</b>
            <span>
              ${canCancel ? `<button type="button" class="ghost-btn small" data-cancel="${o.id}">Отменить</button>` : ''}
              ${canPay ? `<button type="button" class="primary small" data-pay="${o.id}">Оплатить</button>` : ''}
            </span>
          </div>
        </article>`;
      }).join('');
    } catch (e) {
      list.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  }

  async function payOrder(id, btn) {
    if (btn) btn.disabled = true;
    try {
      const { payment_url: url } = await api(`/api/orders/${id}/pay`, { method: 'POST' });
      state.platform.openLink(url);
    } catch (e) {
      toast(e.message);
      if (state.screen === 'orders') renderOrders();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- навигация ----------
  async function openLegal(doc) {
    const el = $('legalDoc');
    el.innerHTML = '<div class="skeleton"></div>';
    show('legal');
    try {
      const r = await api('/api/legal/' + encodeURIComponent(doc) + '?platform=' + state.platform.name);
      el.innerHTML = `<h1>${esc(r.title)}</h1>${r.html}`;
    } catch (e) {
      el.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
    window.scrollTo(0, 0);
  }

  // Поддержка: в Telegram — сразу чат, в MAX и браузере — страница с контактами
  function openSupport() {
    const c = state.config;
    if (state.platform.name === 'telegram' && c.supportTg) {
      state.platform.openSupport('https://t.me/' + c.supportTg.replace(/^https?:\/\/t\.me\//, '').replace(/^@/, ''));
    } else if (c.supportUrl && state.platform.name !== 'max') {
      state.platform.openSupport(c.supportUrl);
    } else {
      openLegal('about');
    }
  }

  function show(name) {
    if (name === 'legal' && state.screen !== 'legal') state.returnTo = state.screen;
    state.screen = name;
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    $('ordersBtn').hidden = name === 'orders';
    if (name === 'catalog') state.platform.back.hide();
    else state.platform.back.show(() => show(name === 'legal' ? (state.returnTo || 'catalog') : 'catalog'));
    if (name === 'checkout') {
      renderCart();
      prefillForm();
      // если телефона нет — сразу просим его у мессенджера (один раз за сессию)
      if (!$('phone').value && state.platform.canRequestPhone && !state.phoneAsked) {
        state.phoneAsked = true;
        askPhone();
      }
    }
    if (name === 'orders') renderOrders();
    state.platform.confirmClose(name === 'checkout');
    updateBar();
    window.scrollTo(0, 0);
  }

  function bind() {
    $('cats').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      state.activeCat = b.dataset.cat;
      renderCats();
      renderProducts();
    });
    document.addEventListener('click', (e) => {
      const q = e.target.closest('[data-act]');
      if (q) changeQty(Number(q.dataset.id), q.dataset.act === 'inc' ? 1 : -1);
      const pay = e.target.closest('[data-pay]');
      if (pay) payOrder(pay.dataset.pay, pay);
      const cancel = e.target.closest('[data-cancel]');
      if (cancel && confirm('Отменить заказ?')) {
        api(`/api/orders/${cancel.dataset.cancel}/cancel`, { method: 'POST' })
          .then(() => { toast('Заказ отменён'); renderOrders(); })
          .catch((err) => toast(err.message));
      }
    });
    $('mainBtn').addEventListener('click', () => {
      if (state.screen === 'catalog') show('checkout');
      else if (state.screen === 'checkout') submit();
    });
    $('ordersBtn').addEventListener('click', () => show('orders'));
    $('supportBtn').addEventListener('click', openSupport);
    // ссылки на документы открываем внутри приложения, внешние — через мессенджер
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-legal], a[data-external]');
      if (!a) return;
      e.preventDefault();
      if (a.dataset.legal) openLegal(a.dataset.legal);
      else state.platform.openSupport(a.href);
    });
    $('backToCatalog').addEventListener('click', () => show('catalog'));
    $('sharePhone').addEventListener('click', askPhone);
    $('payNowBtn').addEventListener('click', (e) => {
      const url = e.currentTarget.dataset.url;
      if (url) state.platform.openLink(url);
    });
    $('phone').addEventListener('input', (e) => {
      const el = e.target;
      const atEnd = el.selectionStart === el.value.length;
      if (atEnd) el.value = formatPhone(el.value);
      setPhoneHint();
    });
    document.querySelectorAll('input[name=delivery_type]').forEach((r) => r.addEventListener('change', () => {
      $('addressField').hidden = selectedDelivery() !== 'delivery';
      $('pickupHint').hidden = selectedDelivery() === 'delivery';
    }));
    document.querySelectorAll('input[name=payment_method]').forEach((r) => r.addEventListener('change', updateBar));
    ['name', 'phone', 'address'].forEach((id) => $(id).addEventListener('change', saveDraft));
    // Возврат в приложение: из шторки, после блокировки экрана, из банковского приложения
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { state.hiddenAt = Date.now(); return; }
      resume();
    });
    window.addEventListener('pageshow', (e) => { if (e.persisted) resume(); });
    window.addEventListener('focus', resume);
    state.platform.onResume(resume);
  }

  // Перерисовка: Android WebView после долгого простоя иногда показывает пустой экран,
  // пока страница не изменится, — принудительно заставляем браузер пересчитать раскладку.
  function repaint() {
    const el = document.documentElement;
    el.classList.add('repaint');
    void el.offsetHeight;
    requestAnimationFrame(() => { el.classList.remove('repaint'); void el.offsetHeight; });
  }

  const STALE_MS = 10 * 60 * 1000;     // каталог старше 10 минут — тихо обновляем
  const RELOAD_MS = 60 * 60 * 1000;    // простой больше часа на каталоге — перезапуск страницы
  function resume() {
    if (resume._t && Date.now() - resume._t < 1000) return;   // события приходят пачкой
    resume._t = Date.now();
    repaint();
    if (!state.ready) return;
    const idle = state.hiddenAt ? Date.now() - state.hiddenAt : 0;
    state.hiddenAt = 0;
    const formBusy = state.screen === 'checkout' || state.submitting;
    if (idle > RELOAD_MS && !formBusy) { location.reload(); return; }
    if (!state.catalogOk || Date.now() - state.catalogAt > STALE_MS) loadCatalog().catch(() => {});
    if (state.screen === 'orders') renderOrders();
    if (state.screen === 'done' && state.lastOrder && state.lastOrder.payment_method === 'sbp') checkPaid(state.lastOrder.id);
  }

  async function checkPaid(id) {
    try {
      const r = await api(`/api/orders/${id}/payment-status`);
      if (r.payment_status === 'succeeded') {
        $('doneTitle').textContent = `Заказ №${id} оплачен`;
        $('doneText').textContent = 'Спасибо! Мы свяжемся с вами для уточнения времени.';
        $('payNowBtn').hidden = true;
        state.platform.haptic('success');
      }
    } catch (e) {}
  }

  async function loadCatalog() {
    const data = await api('/api/catalog');
    state.categories = data.categories;
    state.products = data.products;
    state.byId = new Map(data.products.map((p) => [p.id, p]));
    state.catalogOk = true;
    state.catalogAt = Date.now();
    loadCart();
    renderCats();
    renderProducts();
    renderCart();
    updateBar();
  }

  function fatal(msg) {
    const f = $('fatal');
    f.innerHTML = msg;
    f.hidden = false;
  }
  function fatalRetry(msg) {
    report(msg, { where: 'экран ошибки' });
    fatal(`<div class="fatal-box">${icon('fish', 'logo big')}<p>${esc(msg)}</p>
      <button type="button" class="primary" id="reloadBtn">Обновить</button></div>`);
    $('reloadBtn').addEventListener('click', () => location.reload());
  }

  async function init() {
    // Если что-то зависло на старте — не оставляем пустой экран, а даём кнопку «Обновить»
    const watchdog = setTimeout(() => { if (!state.ready) fatalRetry('Не удалось загрузить приложение. Проверьте интернет и попробуйте ещё раз.'); }, 15000);
    try {
      await start();
    } catch (e) {
      console.error(e);
      fatalRetry(e.message || 'Не удалось загрузить приложение');
    } finally {
      clearTimeout(watchdog);
    }
  }

  async function start() {
    state.platform = await window.platformReady;
    document.documentElement.dataset.platform = state.platform.name;
    bind();
    try {
      state.config = await api('/api/config');
    } catch (e) {
      return fatalRetry(e.message);
    }
    if (state.platform.name === 'web' && !state.config.allowBrowser) {
      const c = state.config;
      const links = [
        c.maxBotUrl ? `<a class="primary" href="${esc(c.maxBotUrl)}">Открыть в MAX</a>` : '',
        c.tgBotUrl ? `<a class="primary alt" href="${esc(c.tgBotUrl)}">Открыть в Telegram</a>` : '',
      ].join('');
      return fatal(`<div class="fatal-box">${icon('fish', 'logo big')}
        <h2>${esc(c.shopName)}</h2>
        <p>Каталог и заказы доступны в мини-приложении нашего бота. Откройте его в удобном мессенджере:</p>
        <div class="open-links">${links}</div>
        <p class="small"><a href="/legal/about">Правообладатель и поддержка</a> · <a href="/legal/terms">Соглашение</a> · <a href="/legal/privacy">Конфиденциальность</a></p>
      </div>`);
    }
    document.title = state.config.shopName;
    $('shopName').textContent = state.config.shopName;
    if (state.config.pickupAddress) {
      $('shopSub').textContent = state.config.pickupAddress;
      $('pickupHint').textContent = 'Адрес самовывоза: ' + state.config.pickupAddress;
    }
    if (!state.config.deliveryEnabled) $('deliveryField').querySelector('input[value=delivery]').closest('label').hidden = true;
    if (!state.config.paymentsEnabled) $('payField').hidden = true;

    state.ready = true;
    $('fatal').hidden = true;
    try {
      await loadCatalog();
    } catch (e) {
      if (e.status !== 401) report('Каталог не загрузился: ' + e.message, { where: 'каталог' });
      $('products').innerHTML = `<div class="empty">${esc(e.message)}<br><button type="button" class="link-btn" id="retryCatalog">Повторить</button></div>`;
      $('retryCatalog').addEventListener('click', () => loadCatalog().catch((er) => toast(er.message)));
    }
    api('/api/me').then((me) => { state.me = me; if (state.screen === 'checkout') prefillForm(); }).catch(() => {});
  }

  init();
})();
