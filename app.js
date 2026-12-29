import {
  parsePriceSourceBuffer,
  parseAlcoholSourceBuffer,
  preferPriceSnapshot,
} from './browser-importers.js?v=20261225-piece-text';
import { orderTextUnit } from './order-text-rules.js?v=20261225-piece-text';
import {
  loadFolderHandle,
  saveFolderHandle,
  ensureFolderPermission,
  listFolderFiles,
} from './folder-store.js';
import {
  GEMINI_DEFAULT_MODEL,
  PHOTO_RESPONSE_SCHEMA,
  buildPhotoPrompt,
  extractGeminiText,
  geminiErrorMessage,
  geminiModelCandidates,
  isTransientGeminiStatus,
  parseGeminiAnswer,
} from './photo-gemini.js';

const $ = (selector, root = document) => root.querySelector(selector);

const CLOUD_CONFIG = window.ZAKUPKI_CONFIG || { apiUrl: '' };
const TOKEN_KEY = 'zakupki_cloud_token_v1';
const AI_KEY_STORAGE = 'zakupki_gemini_api_key_v1';
const AI_MODEL_STORAGE = 'zakupki_gemini_model_v1';
let cloudToken = localStorage.getItem(TOKEN_KEY) || '';
const folderHandles = { prices: null, alcohol: null };
// Быстрые правки количеств накапливаются и уходят одним пакетным запросом.
const pendingMutations = new Map();
let pendingMutationTimer = null;
let mutationFlushPromise = null;

const state = {
  data: null,
  view: 'purchase',
  filter: 'all',
  search: '',
  priceQuery: '',
  alcoholQuery: '',
  alcoholResults: [],
  alcoholLoading: false,
  alcoholError: null,
  alcoholReq: 0,
  alcoholManualOpen: false,
  alcoholMode: 'stock',
  zakaznikCompany: null,
  zakaznikSearch: '',
  zakaznikOnlyFilled: false,
  metroSearch: '',
  metroOnlyFilled: false,
  photo: null,
  zakaznikTransfer: null,
  aiModal: null,
  modal: null,
  priceReq: 0,
  modalReq: 0,
  toastTimer: null,
  offerDebounce: null,
  tour: null,
};

const ICONS = {
  cart: '<path d="M3 4h2l2.4 10.2a2 2 0 0 0 2 1.6h7.9a2 2 0 0 0 2-1.6L21 8H7"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  wine: '<path d="M8 22h8M7 11h10M12 15v7"/><path d="M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 8.2A7 7 0 0 1 19 9.5M17.9 15.8A7 7 0 0 1 5 14.5"/>',
  alert: '<path d="M10.3 3.9 2.5 17.3A2 2 0 0 0 4.2 20h15.6a2 2 0 0 0 1.7-2.7L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
  download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 19h16"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 8.6-8.6M15 8l3 3M18 5l2.5 2.5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.7 9a2.4 2.4 0 1 1 4.1 1.6c-.9.8-1.8 1.2-1.8 2.5M12 17h.01"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
};

function icon(name, className = 'icon') {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const moneyFormat = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const moneyFormat2 = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const qtyFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

function money(value) {
  const number = Number(value) || 0;
  return moneyFormat.format(number);
}

function unitPrice(value) {
  return Number.isInteger(Number(value))
    ? money(value)
    : moneyFormat2.format(Number(value));
}

function shortDate(iso) {
  if (!iso) return '';
  const [year, month, day] = iso.split('-');
  return `${day}.${month}.${year}`;
}

function shortDayMonth(iso) {
  if (!iso) return '';
  const [, month, day] = iso.split('-');
  return `${day}.${month}`;
}

function formatDateTitle(isoDate) {
  const date = new Date(`${isoDate}T12:00:00`);
  const text = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatDateTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function supplierById(id) {
  return state.data.suppliers.find((supplier) => supplier.id === id) || null;
}

function supplierName(id) {
  return supplierById(id)?.name || id;
}

function supplierOrderRows(supplierId) {
  return state.data.plan.rows.filter(
    (row) => Number(row.qty) > 0 && row.resolvedSupplierId === supplierId,
  );
}

function supplierOrderText(supplierId) {
  const supplier = supplierById(supplierId);
  const rows = supplierOrderRows(supplierId);
  if (!supplier || !rows.length) return '';
  const mainLines = [];
  const separateLines = [];
  for (const row of rows) {
    const total = Number(row.qty) || 0;
    const separateQty = Math.min(Math.max(Number(row.separateQty) || 0, 0), total);
    const mainQty = Math.round((total - separateQty) * 1000) / 1000;
    const displayUnit = orderTextUnit(row);
    const suffix = displayUnit ? ` ${displayUnit}` : '';
    if (mainQty > 0) mainLines.push(`${row.name} — ${qtyFormat.format(mainQty)}${suffix}`);
    if (separateQty > 0) separateLines.push(`${row.name} — ${qtyFormat.format(separateQty)}${suffix}`);
  }
  if (!mainLines.length && !separateLines.length) return '';
  const lines = ['Добрый вечер', ''];
  if (mainLines.length) lines.push(...mainLines);
  if (separateLines.length) {
    if (mainLines.length) lines.push('');
    lines.push('Отдельная накладная', '', ...separateLines);
  }
  return lines.join('\n');
}

function showSupplierOrderText(supplierId) {
  const supplier = supplierById(supplierId);
  const rows = supplierOrderRows(supplierId);
  const text = supplierOrderText(supplierId);
  if (!supplier || !rows.length || !text) {
    toast('У этого поставщика пока нет позиций с количеством.', 'error');
    return;
  }
  const root = $('#order-text-root');
  if (!root) return;
  const info = state.data.plan.supplierTotals[supplierId];
  const separateCount = rows.filter((row) => Number(row.separateQty) > 0).length;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="order-text-backdrop">
      <div class="modal order-text-modal" role="dialog" aria-modal="true" aria-labelledby="order-text-title">
        <div class="modal-head">
          <div><p class="eyebrow">Текст для отправки поставщику</p><h2 id="order-text-title">Заказ · ${esc(supplier.name)}</h2></div>
          <button type="button" class="modal-close" data-action="order-text-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">
          <p class="modal-note">${rows.length} поз. · ${money(info.total)} ₽ · только позиции этого поставщика, без цен.${separateCount ? ` В отдельной накладной: ${separateCount} поз.` : ''} Текст можно скопировать в сообщение или скачать файлом.</p>
          <textarea class="order-text" id="order-text-content" readonly aria-label="Текст заказа">${esc(text)}</textarea>
          <div class="order-text-actions">
            <button type="button" class="btn btn-primary" data-action="order-text-copy" data-supplier-id="${esc(supplierId)}">${icon('list')} Скопировать</button>
            <button type="button" class="btn btn-secondary" data-action="order-text-download" data-supplier-id="${esc(supplierId)}">${icon('download')} Скачать .txt</button>
          </div>
        </div>
      </div>
    </div>`;
  $('#order-text-content')?.focus();
}

function closeSupplierOrderText() {
  const root = $('#order-text-root');
  if (root) root.innerHTML = '';
}

async function copySupplierOrderText(supplierId) {
  const text = supplierOrderText(supplierId);
  if (!text) return;
  const area = $('#order-text-content');
  let copied = false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // В некоторых браузерах/встроенных окнах системный буфер недоступен — пробуем запасной способ.
    }
  }
  if (!copied && area) {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
  }
  if (copied) {
    toast(`Текст заказа «${supplierName(supplierId)}» скопирован — можно вставлять в сообщение.`);
  } else {
    if (area) {
      area.focus();
      area.select();
      area.setSelectionRange(0, text.length);
    }
    toast('Не удалось скопировать автоматически — выделите текст и скопируйте вручную.', 'error');
  }
}

function downloadSupplierOrderText(supplierId) {
  const text = supplierOrderText(supplierId);
  if (!text) return;
  const supplier = supplierById(supplierId);
  const safeName = (supplier?.name || supplierId).replace(/[\\/:*?"<>|]/g, ' ');
  const fileName = `Заказ ${safeName} ${shortDayMonth(state.data.today)}.txt`;
  const blob = new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`Файл скачан: ${fileName}`);
}

function supplierDot(supplierId) {
  const supplier = supplierById(supplierId);
  return `<span class="sup-dot" style="--sup-color:${supplier?.color || '#888'}"></span>`;
}

function freshnessInfo(snapshot) {
  if (!snapshot) return { cls: 'neutral', text: 'прайса нет' };
  const freshness = snapshot.freshness || {};
  if (freshness.state === 'expired') return { cls: 'bad', text: `просрочен ${freshness.days} дн.` };
  if (freshness.state === 'stale') return { cls: 'warn', text: `устарел · ${freshness.days} дн.` };
  if (freshness.state === 'fresh') {
    return snapshot.validTo
      ? { cls: 'ok', text: `действует до ${shortDayMonth(snapshot.validTo)}` }
      : { cls: 'ok', text: `свежий · ${freshness.days} дн.` };
  }
  return { cls: 'neutral', text: 'срок не указан' };
}

function toast(message, kind = 'info') {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove('show'), kind === 'error' ? 6500 : 4200);
}

async function cloudPost(payload) {
  if (!CLOUD_CONFIG.apiUrl) throw new Error('В config.js не указан адрес облачного API');
  let response;
  try {
    response = await fetch(CLOUD_CONFIG.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch {
    throw new Error('Нет связи с облачным сервером. Проверьте интернет и попробуйте ещё раз.');
  }
  if (!response.ok) throw new Error(`Сервер ответил ${response.status}`);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Облачный сервер вернул не JSON. Попробуйте обновить страницу.');
  }
  return data;
}

async function api(path, options = {}) {
  // Перед любым обычным запросом сначала сохраняем накопленные правки,
  // чтобы сервер и интерфейс работали с актуальным состоянием.
  if (!options.skipPendingFlush && path !== '/api/batch') {
    while (pendingMutations.size || mutationFlushPromise) {
      await flushPendingMutations();
    }
  }
  if (!cloudToken) {
    showLogin();
    const error = new Error('Требуется вход');
    error.code = 'AUTH';
    throw error;
  }
  const method = (options.method || 'GET').toUpperCase();
  let body = {};
  if (options.body !== undefined) {
    body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
  }
  const data = await cloudPost({ action: 'api', token: cloudToken, method, path, body });
  if (!data.ok) {
    if (data.code === 'AUTH') {
      cloudToken = '';
      localStorage.removeItem(TOKEN_KEY);
      showLogin('Сессия истекла — введите пароль снова.');
    }
    const error = new Error(data.error || 'Ошибка облачного сервера');
    error.code = data.code;
    throw error;
  }
  delete data.ok;
  return data;
}

function scheduleMutationFlush(delay = 350) {
  clearTimeout(pendingMutationTimer);
  pendingMutationTimer = setTimeout(async () => {
    try {
      await flushPendingMutations();
    } catch {
      // Ошибка уже показана в flushPendingMutations; повторного throw не нужно.
    }
  }, delay);
}

function queueStateMutation(path, body) {
  const existing = pendingMutations.get(path);
  pendingMutations.set(path, existing ? { ...existing, ...body } : { ...body });
  scheduleMutationFlush(350);
}

async function flushPendingMutations() {
  if (mutationFlushPromise) return mutationFlushPromise;
  if (!pendingMutations.size) return undefined;
  clearTimeout(pendingMutationTimer);
  pendingMutationTimer = null;
  const operations = [];
  for (const [path, body] of pendingMutations) operations.push({ method: 'POST', path, body });
  pendingMutations.clear();
  mutationFlushPromise = (async () => {
    try {
      const response = await api('/api/batch', {
        method: 'POST',
        body: { operations },
        skipPendingFlush: true,
      });
      state.data = response.state;
      render();
      if (Array.isArray(response.result?.errors) && response.result.errors.length) {
        toast(`Сохранено ${response.result.applied || 0} из ${operations.length}: ${response.result.errors.join(' ')}`, 'error');
      }
    } catch (error) {
      if (error.code === 'AUTH') return;
      toast(error.message || 'Не удалось сохранить изменения', 'error');
      try {
        state.data = await api('/api/state', { skipPendingFlush: true });
      } catch {
        // Если даже чтение не удалось, останется текущий экран с сообщением об ошибке.
      }
      render();
    } finally {
      mutationFlushPromise = null;
      if (pendingMutations.size) scheduleMutationFlush(180);
    }
  })();
  return mutationFlushPromise;
}

async function loadCloudFolderHandles() {
  try {
    folderHandles.prices = await loadFolderHandle('prices');
    folderHandles.alcohol = await loadFolderHandle('alcohol');
  } catch {
    folderHandles.prices = null;
    folderHandles.alcohol = null;
  }
}

function refreshCloudFolderLabels() {
  state.data.priceFolder = folderHandles.prices
    ? `Папка: ${folderHandles.prices.name}`
    : 'Папка не выбрана';
  state.data.alcoholFolder = folderHandles.alcohol
    ? `Папка: ${folderHandles.alcohol.name}`
    : 'Папка не выбрана';
}

/* ---------- Боковая панель ---------- */

function renderSidebar() {
  const items = [
    { id: 'purchase', label: 'Закупка', icon: 'cart' },
    { id: 'prices', label: 'Прайсы', icon: 'list' },
    { id: 'metro', label: 'Метро', icon: 'image' },
    { id: 'alcohol', label: 'Алкоголь', icon: 'wine' },
  ];
  const isAlcohol = state.view === 'alcohol';
  const isMetro = state.view === 'metro';
  const folder = (isAlcohol ? state.data?.alcoholFolder : state.data?.priceFolder) || '';
  const visiblePath = folder.replace(/^.*?zakupki[\\/]?/i, 'zakupki\\');
  $('#sidebar').innerHTML = `
    <div class="brand">
      <div class="brand-mark">З</div>
      <div><strong>Закупки</strong><span>ресторан «Эссе»</span></div>
    </div>
    <nav class="nav" aria-label="Разделы">
      ${items
        .map(
          (item) => `
            <button class="nav-item ${state.view === item.id ? 'active' : ''}" data-nav="${item.id}">
              ${icon(item.icon)}
              <span>${item.label}</span>
            </button>`,
        )
        .join('')}
    </nav>
    <button class="nav-item help-item" data-action="help" aria-label="Помощь" title="Пошаговая инструкция по приложению">
      ${icon('help')}
      <span>Помощь</span>
    </button>
    <button class="nav-item password-item" data-action="change-password" aria-label="Сменить пароль">
      ${icon('key')}
      <span>Сменить пароль</span>
    </button>
    <button class="nav-item password-item" data-action="ai-settings" aria-label="Распознавание фото" title="Ключ Gemini API для распознавания фото">
      ${icon('image')}
      <span>Распознавание фото</span>
    </button>
    ${isMetro ? '' : `
    <div class="sidebar-foot">
      <p class="eyebrow">${isAlcohol ? 'Папка остатков' : 'Папка прайсов'}</p>
      <button class="folder-path" data-action="copy-path" title="${esc(folder)}">${esc(visiblePath)}</button>
      <div class="small">${isAlcohol ? 'Выбранная папка на этом ПК. Остатки — по кнопке «Проверить папку».' : 'Выбранная папка на этом ПК. Прайсы — по кнопке «Проверить папку».'}</div>
    </div>`}`;
  renderMobileNav();
}

function renderMobileNav() {
  const root = $('#mobile-nav');
  if (!root) return;
  const items = [
    { id: 'purchase', label: 'Закупка', icon: 'cart' },
    { id: 'prices', label: 'Прайсы', icon: 'list' },
    { id: 'metro', label: 'Метро', icon: 'image' },
    { id: 'alcohol', label: 'Алкоголь', icon: 'wine' },
  ];
  root.hidden = false;
  root.innerHTML = `${items
    .map(
      (item) => `
        <button class="mobile-nav-item ${state.view === item.id ? 'active' : ''}" data-nav="${item.id}" aria-current="${state.view === item.id ? 'page' : 'false'}">
          ${icon(item.icon)}<span>${item.label}</span>
        </button>`,
    )
    .join('')}
    <button class="mobile-nav-item" data-action="mobile-more" aria-label="Ещё: помощь, пароль, распознавание фото">
      ${icon('more')}<span>Ещё</span>
    </button>`;
}

function closeMobileMenu() {
  const root = $('#mobile-menu-root');
  if (root) root.innerHTML = '';
}

function openMobileMenu() {
  const root = $('#mobile-menu-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop mobile-menu-backdrop" data-action="mobile-menu-backdrop">
      <div class="modal mobile-menu" role="dialog" aria-modal="true" aria-label="Дополнительные разделы">
        <div class="modal-head">
          <div><p class="eyebrow">Сервис</p><h2>Ещё</h2></div>
          <button type="button" class="modal-close" data-action="mobile-menu-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body mobile-menu-body">
          <button type="button" class="mobile-menu-item" data-action="mobile-menu-help">${icon('help')}<span><strong>Помощь</strong><small>Пошаговая инструкция</small></span></button>
          <button type="button" class="mobile-menu-item" data-action="mobile-menu-ai">${icon('image')}<span><strong>Распознавание фото</strong><small>Ключ Gemini и модель</small></span></button>
          <button type="button" class="mobile-menu-item" data-action="mobile-menu-password">${icon('key')}<span><strong>Сменить пароль</strong><small>Вход в приложение</small></span></button>
        </div>
      </div>
    </div>`;
}

/* ---------- Закупка ---------- */

function supplierCard(supplier) {
  const snapshot = state.data.snapshots[supplier.id];
  const info = state.data.plan.supplierTotals[supplier.id];
  if (!snapshot) {
    return `
      <article class="supplier-card" style="--sup-color:${supplier.color}">
        <div class="supplier-head">
          <div class="supplier-ident">
            <div class="supplier-badge">${esc(supplier.shortName)}</div>
            <div><div class="supplier-name">${esc(supplier.name)}</div><div class="supplier-date">прайс ещё не загружен</div></div>
          </div>
          <span class="chip neutral">нет прайса</span>
        </div>
        <p class="supplier-empty">Положите файл поставщика в папку прайсов.</p>
        <div class="supplier-terms">${esc(supplier.terms)}</div>
      </article>`;
  }
  const fresh = freshnessInfo(snapshot);
  const percent = Math.min(100, Math.round((info.total / info.minAmount) * 100));
  let stateText;
  if (!info.used) stateText = `<span class="muted">Пока ничего не выбрано</span><span class="muted">минимум ${money(info.minAmount)} ₽</span>`;
  else if (info.reached) stateText = `<span class="reached-text">${icon('check')} Минимум достигнут</span><span class="muted">${money(info.total)} / ${money(info.minAmount)} ₽</span>`;
  else stateText = `<span class="shortfall-text">Добрать ${money(Math.ceil(info.shortfall))} ₽</span><span class="muted">${money(info.total)} / ${money(info.minAmount)} ₽</span>`;
  return `
    <article class="supplier-card ${info.reached ? 'reached' : ''}" style="--sup-color:${supplier.color}">
      <div class="supplier-head">
        <div class="supplier-ident">
          <div class="supplier-badge">${esc(supplier.shortName)}</div>
          <div>
            <div class="supplier-name">${esc(supplier.name)}</div>
            <div class="supplier-date">прайс от ${esc(snapshot.dateText || shortDate(snapshot.validFrom))} · ${esc(supplier.terms)}</div>
          </div>
        </div>
        <span class="chip ${fresh.cls}">${esc(fresh.text)}</span>
      </div>
      <div class="supplier-money"><strong>${money(info.total)}</strong><span>₽ в текущей заявке</span></div>
      <div class="progress" aria-hidden="true"><div style="width:${percent}%"></div></div>
      <div class="supplier-state">${stateText}</div>
      ${info.used ? `<div class="supplier-actions"><button type="button" class="btn btn-secondary btn-small supplier-order-button" data-action="supplier-order-text" data-supplier-id="${esc(supplier.id)}">${icon('list')} Текст заказа</button></div>` : ''}
    </article>`;
}

function supplierOptions(row) {
  const selected = row.requestedSupplierId || 'auto';
  if (!row.linkedSuppliers.length) {
    return `<option value="auto" selected>Нет в прайсах</option>`;
  }
  let html = `<option value="auto" ${selected === 'auto' ? 'selected' : ''}>Авто · ${esc(supplierName(row.cheapestSupplierId))}</option>`;
  for (const supplier of state.data.suppliers) {
    const offer = row.offers[supplier.id];
    if (!offer) continue;
    const conversion = offer.converted
      ? ` (из ${unitPrice(offer.sourcePrice)} ₽/${esc(offer.sourceUnit)})`
      : '';
    html += `<option value="${supplier.id}" ${selected === supplier.id ? 'selected' : ''}>${esc(supplier.name)} · ${unitPrice(offer.price)} ₽/${esc(offer.unit)}${conversion}</option>`;
  }
  if (selected !== 'auto' && !row.offers[selected]) {
    html += `<option value="${selected}" selected>${esc(supplierName(selected))} — нет предложения</option>`;
  }
  return html;
}

function requestRow(row) {
  const hasQty = row.qty > 0;
  const hasError = hasQty && !row.resolvedSupplierId;
  const linkedCount = row.linkedSuppliers.length;
  const unit = row.unit || row.offers[row.cheapestSupplierId]?.unit || '';
  const separateQty = Math.min(Number(row.separateQty) || 0, row.qty || 0);
  const hasSeparate = separateQty > 0;
  const resolvedOffer = row.resolvedSupplierId ? row.offers[row.resolvedSupplierId] : null;
  const priceOverridden = resolvedOffer?.priceOverridden === true;
  const search = row.name.toLowerCase().replace(/ё/g, 'е');
  const conversionNotes = Object.entries(row.offers || {})
    .filter(([, offer]) => offer.converted)
    .map(([supplierId, offer]) => `${esc(supplierName(supplierId))}: 1 ${esc(offer.sourceUnit)} = ${esc(String(offer.unitFactor).replace('.', ','))} ${esc(offer.unit)}`)
    .join(' · ');
  let sub;
  if (!linkedCount) sub = '<span class="warn-text">Не сопоставлено с прайсами</span>';
  else if (linkedCount < state.data.suppliers.length) sub = `Есть у ${linkedCount} из ${state.data.suppliers.length} поставщиков`;
  else sub = 'Есть у всех трёх поставщиков';
  return `
    <tr data-product-id="${esc(row.productId)}" data-qty="${row.qty}" data-linked="${linkedCount ? '1' : '0'}" data-search="${esc(search)}" class="${hasQty ? 'has-qty' : ''} ${hasError ? 'has-error' : ''}">
      <td>
        <div class="product-name">${esc(row.name)}</div>
        <div class="product-sub"><span>${unit ? `Ед.: ${esc(unit)}` : 'единица не определена'}</span><span class="dot"></span>${sub}${conversionNotes ? `<span class="dot"></span><span class="converted-note">${conversionNotes}</span>` : ''}${hasSeparate ? `<span class="dot"></span><span class="invoice-note">Отдельная накладная: ${qtyFormat.format(separateQty)} ${esc(unit)}</span>` : ''}</div>
      </td>
      <td class="col-qty">
        <input class="qty-input" data-qty-input type="number" min="0" step="any" inputmode="decimal" value="${row.qty > 0 ? row.qty : ''}" placeholder="0" aria-label="Количество: ${esc(row.name)}">
      </td>
      <td class="col-supplier">
        <select class="supplier-select" data-supplier-select aria-label="Поставщик: ${esc(row.name)}" ${linkedCount ? '' : 'disabled'}>${supplierOptions(row)}</select>
      </td>
      <td class="col-price">
        ${row.price !== null ? `
          <div class="price-value ${priceOverridden ? 'price-value-manual' : ''}">${unitPrice(row.price)} ₽</div>
          <span class="price-unit">за ${esc(unit)}</span>
          ${priceOverridden ? `<div class="price-manual-note"><span class="price-manual-badge" title="Цена изменена вручную — не из прайса">Ручная цена</span>${resolvedOffer.originalPrice !== undefined && resolvedOffer.originalPrice !== null ? `<span class="price-old" title="Цена из прайса до ручной правки">по прайсу: ${unitPrice(resolvedOffer.originalPrice)} ₽</span>` : ''}</div>` : ''}
          <div class="price-edit-links">
            <button type="button" class="btn-link price-edit-link" data-action="edit-price" data-product-id="${esc(row.productId)}" title="${priceOverridden ? 'Изменить ручную цену' : 'Указать цену вручную'}">${priceOverridden ? 'Изменить' : 'Своя цена'}</button>
            ${priceOverridden ? `<button type="button" class="btn-link btn-link-danger" data-action="reset-price" data-product-id="${esc(row.productId)}" title="Вернуть цену из прайса">Сбросить</button>` : ''}
          </div>` : '<span class="muted">—</span>'}
      </td>
      <td class="col-total">${hasQty ? `<span class="line-total">${money(row.lineTotal)} ₽</span>` : '<span class="muted">—</span>'}</td>
      <td class="col-action">
        <div class="row-actions">
          <label class="invoice-flag" title="Пометить товар для отдельной накладной. Если нужно и в основную, и в отдельную — укажите общее количество и укажите, сколько из него в отдельную.">
            <input type="checkbox" data-separate-invoice ${hasSeparate ? 'checked' : ''} ${hasQty ? '' : 'disabled'}>
            <span>Отдельная накладная</span>
          </label>
          <button class="btn-link" data-action="match" data-product-id="${esc(row.productId)}">${linkedCount ? 'Изменить' : 'Сопоставить'}</button>
          <button class="btn-link btn-link-danger" data-action="remove-product" data-product-id="${esc(row.productId)}" title="Убрать позицию из «Позиций кухни»">Убрать</button>
        </div>
        ${hasSeparate ? `<label class="separate-qty-row"><span>В отдельную:</span><input class="qty-input" data-separate-qty type="number" min="0" max="${row.qty}" step="any" inputmode="decimal" value="${separateQty}" aria-label="Количество в отдельной накладной: ${esc(row.name)}"><span>${esc(unit)}</span></label>` : ''}
      </td>
    </tr>`;
}

function photoStrip(photos) {
  if (!photos.length) return '';
  return `
    <div class="photos-strip">
      <div class="photos-strip-head">
        <div><strong>Фото заявки</strong> <span class="muted small">· ${photos.length} шт. сохранено в локальной папке</span></div>
        <span class="chip neutral">распознавание — следующий этап</span>
      </div>
      <div class="photos-list">
        ${photos
          .map(
            (photo) => `
              <div class="photo-card">
                <img src="/api/photos/${encodeURIComponent(photo.storedName)}" alt="Фото заявки" loading="lazy">
                <div><div class="photo-name" title="${esc(photo.originalName)}">${esc(photo.originalName)}</div><div class="photo-meta">${formatDateTime(photo.uploadedAt)}</div></div>
                <button class="photo-remove" data-action="remove-photo" data-photo-id="${esc(photo.id)}" aria-label="Удалить фото" title="Удалить фото">×</button>
              </div>`,
          )
          .join('')}
      </div>
    </div>`;
}

function renderPurchase() {
  const d = state.data;
  const plan = d.plan;
  const rows = plan.rows;
  const withQty = rows.filter((row) => row.qty > 0).length;
  const unmatched = rows.filter((row) => !row.linkedSuppliers.length).length;
  const undoCount = Object.keys(d.request?.allocationUndo?.previous || {}).length;
  const hasAllocationReport = Array.isArray(d.request?.allocationUndo?.details?.changes);
  const staleCount = Object.values(d.snapshots).filter((snapshot) =>
    ['expired', 'stale'].includes(snapshot.freshness?.state),
  ).length;
  const issues = plan.issues
    .map((issue) => `<span class="chip ${issue.type === 'minimum' ? 'warn' : 'bad'}">${esc(issue.message)}</span>`)
    .join('');
  let summary;
  if (!plan.activeCount) summary = '<span class="chip neutral">Введите количества — итог посчитается сам</span>';
  else if (plan.status === 'ready') summary = `<span class="chip ok">${icon('check')} Все минимумы соблюдены</span>`;
  else summary = issues;

  let html = `
    <header class="topbar">
      <div>
        <p class="eyebrow">${esc(formatDateTitle(d.today))}</p>
        <h1>Закупка на неделю</h1>
      </div>
      <div class="topbar-actions"></div>
    </header>`;

  if (d.lastLoadError) {
    html += `<div class="notice">${icon('alert')}<div><strong>Хранилище пришлось пересоздать.</strong> ${esc(d.lastLoadError)}</div></div>`;
  }
  if (staleCount && Object.keys(d.snapshots).length) {
    html += `<div class="notice">${icon('alert')}<div><strong>Цены требуют проверки.</strong> В ${staleCount} из ${Object.keys(d.snapshots).length} прайсов срок действия уже прошёл или ценам больше недели. Карточки поставщиков показывают даты — добавьте свежие файлы в папку прайсов.</div></div>`;
  }

  if (!d.catalog.length) {
    html += `
      <div class="empty-panel">
        <h3>Начнём с прайсов</h3>
        <p>Положите в папку прайсов книгу Excel с листами поставщиков и листом «Заказ». Приложение разберёт её и создаст список позиций для закупки.</p>
        <div class="topbar-actions" style="padding-top:0;justify-content:center">
          <button class="btn btn-secondary" data-action="pick-folder" data-kind="prices">${icon('folder')} Выбрать папку</button>
          <button class="btn btn-secondary" data-action="scan">${icon('refresh')} Проверить папку</button>
        </div>
      </div>`;
    return html;
  }

  html += photoStrip(d.request.photos || []);
  html += `<div class="supplier-grid">${d.suppliers.map((supplier) => supplierCard(supplier)).join('')}</div>`;

  html += `
    <div class="section-head">
      <div><p class="eyebrow">Текущая заявка</p><h2 class="section-title">Позиции кухни</h2></div>
      <div class="section-actions">
        <button class="btn btn-primary" data-action="photo-fill" data-kind="vegetables">${icon('image')} Заполнить по фото</button>
        <button class="btn btn-secondary" data-action="autolink">${icon('refresh')} Автосвязать</button>
        <button class="btn btn-secondary" data-action="clear-request-qty" ${withQty ? '' : 'disabled'} title="Обнулить количества всех позиций заявки. Строки, поставщики, связи и ручные цены сохранятся.">${icon('trash')} Очистить количества</button>
        ${undoCount ? `<button class="btn btn-secondary" data-action="undo-suggest" title="Вернуть поставщиков, выбранных до последнего распределения">${icon('refresh')} Отменить распределение</button>` : ''}
        ${hasAllocationReport ? `<button class="btn btn-secondary" data-action="allocation-report" title="Показать, какие позиции и поставщики изменились после подбора">${icon('list')} Что изменилось</button>` : ''}
        <button class="btn btn-secondary" data-action="suggest">${icon('sliders')} Подобрать распределение</button>
      </div>
    </div>
    <div class="toolbar">
      <div class="filters" role="group" aria-label="Фильтр позиций">
        <button class="filter-btn ${state.filter === 'all' ? 'active' : ''}" data-filter="all">Все <span class="count">${rows.length}</span></button>
        <button class="filter-btn ${state.filter === 'qty' ? 'active' : ''}" data-filter="qty">С количеством <span class="count">${withQty}</span></button>
        <button class="filter-btn ${state.filter === 'unmatched' ? 'active' : ''}" data-filter="unmatched">Без цены <span class="count">${unmatched}</span></button>
      </div>
      <div class="toolbar-spacer"></div>
      <div class="search-wrap">
        ${icon('search')}
        <input class="search-input" id="request-search" type="search" placeholder="Найти товар в заявке" value="${esc(state.search)}" autocomplete="off">
      </div>
      <button type="button" class="btn btn-secondary btn-small" data-action="search-in-prices" title="Искать этот товар во всех прайсах и добавить его в закупку">${icon('search')} Искать в прайсах</button>
    </div>
    <div class="table-card">
      <table class="request-table" id="request-table">
        <thead>
          <tr>
            <th>Товар</th>
            <th class="col-qty">Кол-во</th>
            <th class="col-supplier">Поставщик</th>
            <th class="col-price">Цена</th>
            <th class="col-total">Сумма</th>
            <th class="col-action"><span class="sr-only">Действие</span></th>
          </tr>
        </thead>
        <tbody>${rows.map(requestRow).join('')}</tbody>
      </table>
      <div class="table-empty" id="table-no-matches" hidden><strong>Ничего не найдено</strong>Измените фильтр или поисковый запрос.</div>
      <div class="summary-row">
        <div class="summary-total"><span>Итого по заявке</span><strong>${money(plan.total)} ₽</strong></div>
        <div class="summary-issues">${summary}</div>
      </div>
    </div>`;
  return html;
}

function applyPurchaseFilters() {
  if (state.view !== 'purchase') return;
  const query = state.search.trim().toLowerCase().replace(/ё/g, 'е');
  let visible = 0;
  for (const row of document.querySelectorAll('#request-table tbody tr')) {
    const hasQty = Number(row.dataset.qty) > 0;
    const linked = row.dataset.linked === '1';
    let show = state.filter === 'all' || (state.filter === 'qty' && hasQty) || (state.filter === 'unmatched' && !linked);
    if (show && query) show = (row.dataset.search || '').includes(query);
    row.classList.toggle('is-hidden', !show);
    if (show) visible += 1;
  }
  const noMatches = $('#table-no-matches');
  if (noMatches) noMatches.hidden = visible !== 0;
}

/* ---------- Заказ МЕТРО ---------- */

function applyMetroFilters() {
  if (state.view !== 'metro') return;
  const query = state.metroSearch.trim().toLowerCase().replace(/ё/g, 'е');
  let visible = 0;
  for (const row of document.querySelectorAll('#metro-table tbody tr[data-metro-row]')) {
    const hasQty = Number(row.dataset.qty) > 0;
    let show = !state.metroOnlyFilled || hasQty;
    if (show && query) show = (row.dataset.search || '').includes(query);
    row.classList.toggle('is-hidden', !show);
    if (show) visible += 1;
  }
  const noMatches = $('#metro-no-matches');
  if (noMatches) noMatches.hidden = visible !== 0;
}

function renderMetro() {
  const metro = state.data.metro || { items: [], draft: {}, filled: 0, updatedAt: null };
  const items = metro.items || [];
  const draft = metro.draft || {};
  let filledCount = 0;
  for (const item of items) if (Number(draft[item.id]) > 0) filledCount += 1;
  const rows = items
    .map((item, index) => {
      const qty = Number(draft[item.id]) || 0;
      const search = item.name.toLowerCase().replace(/ё/g, 'е');
      return `
        <tr data-metro-row="${esc(item.id)}" data-qty="${qty}" data-search="${esc(search)}" class="${qty > 0 ? 'has-qty' : ''}">
          <td class="col-metro-num">${index + 1}</td>
          <td>
            <div class="product-name">${esc(item.name)}</div>
            <div class="product-sub"><span>${item.column === 'left' ? 'левая колонка' : 'правая колонка'} бланка</span></div>
          </td>
          <td class="col-qty"><input class="qty-input" data-metro-qty type="number" min="0" step="any" inputmode="decimal" value="${qty > 0 ? qty : ''}" placeholder="0" aria-label="Количество: ${esc(item.name)}"></td>
        </tr>`;
    })
    .join('');
  return `
    <header class="topbar">
      <div>
        <p class="eyebrow">Отдельный заказ · бланк «МЕТРО»</p>
        <h1>Заказ МЕТРО</h1>
      </div>
      <div class="topbar-actions">
        <button class="btn btn-primary" data-action="photo-fill" data-kind="metro">${icon('image')} Заполнить по фото</button>
      </div>
    </header>
    <div class="notice info metro-note">${icon('check')}<div><strong>Это отдельный список.</strong> Он хранится в облаке отдельно от «Позиций кухни» и не влияет на расчёт закупки овощей. Количества из фото можно проверить и поправить в таблице.</div></div>
    <div class="section-head">
      <div><p class="eyebrow">Список из бумажного бланка</p><h2 class="section-title">Товары МЕТРО</h2></div>
      <div class="section-actions">
        <button class="btn btn-secondary" data-action="metro-clear" ${filledCount ? '' : 'disabled'}>${icon('trash')} Очистить количества</button>
      </div>
    </div>
    <div class="toolbar">
      <div class="filters" role="group" aria-label="Фильтр заказа МЕТРО">
        <button class="filter-btn ${state.metroOnlyFilled ? 'active' : ''}" data-action="metro-only-filled">Только с количеством <span class="count">${filledCount}</span></button>
      </div>
      <div class="toolbar-spacer"></div>
      <div class="search-wrap">
        ${icon('search')}
        <input class="search-input" id="metro-search" type="search" placeholder="Найти товар в бланке МЕТРО" value="${esc(state.metroSearch)}" autocomplete="off">
      </div>
    </div>
    <div class="table-card metro-card">
      <table class="request-table metro-table" id="metro-table">
        <thead><tr><th class="col-metro-num">№</th><th>Товар</th><th class="col-qty">Кол-во</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="table-empty" id="metro-no-matches" hidden><strong>Ничего не найдено</strong>Измените поисковый запрос или снимите фильтр «Только с количеством».</div>
      <div class="summary-row">
        <div class="summary-total"><span>Заполнено в заказе МЕТРО</span><strong>${filledCount} из ${items.length}</strong></div>
        <div class="summary-issues"><span class="muted small">${metro.updatedAt ? `Изменён ${formatDateTime(metro.updatedAt)}` : 'Количества ещё не введены'}</span></div>
      </div>
    </div>`;
}

function updateMetroItem(id, qty) {
  queueStateMutation(`/api/metro/items/${encodeURIComponent(id)}`, { qty });
}

async function clearMetroOrder() {
  if (!window.confirm('Очистить все количества заказа МЕТРО?')) return;
  try {
    state.data = await api('/api/metro/clear', { method: 'POST' });
    render();
    toast('Количества заказа МЕТРО очищены.');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Прайсы ---------- */

function renderPrices() {
  const d = state.data;
  const sources = d.suppliers
    .map((supplier) => {
      const snapshot = d.snapshots[supplier.id];
      if (!snapshot) {
        return `
          <article class="price-source-card" style="--sup-color:${supplier.color}">
            <div class="supplier-ident"><div class="supplier-badge">${esc(supplier.shortName)}</div><div><div class="supplier-name">${esc(supplier.name)}</div><div class="supplier-date">прайс ещё не загружен</div></div></div>
            <div class="supplier-terms">${esc(supplier.terms)}</div>
          </article>`;
      }
      const fresh = freshnessInfo(snapshot);
      const units = Object.entries(snapshot.units || {})
        .map(([unit, count]) => `<span class="chip neutral">${esc(unit || 'без ед.')} · ${count}</span>`)
        .join('');
      return `
        <article class="price-source-card" style="--sup-color:${supplier.color}">
          <div class="supplier-head">
            <div class="supplier-ident"><div class="supplier-badge">${esc(supplier.shortName)}</div><div><div class="supplier-name">${esc(supplier.name)}</div><div class="supplier-date">прайс от ${esc(snapshot.dateText || shortDate(snapshot.validFrom))}</div></div></div>
            <span class="chip ${fresh.cls}">${esc(fresh.text)}</span>
          </div>
          <div class="price-source-meta"><span class="chip neutral">${snapshot.offerCount} позиций</span>${units}</div>
          <div class="price-source-file">Файл: ${esc(snapshot.fileName)} · лист «${esc(snapshot.sheetName)}» · загружен ${formatDateTime(snapshot.importedAt)}</div>
          <div class="supplier-terms">${esc(supplier.terms)}</div>
          <div class="price-source-actions">
            <button type="button" class="btn btn-ghost btn-small price-delete-button" data-action="delete-price" data-supplier-id="${esc(supplier.id)}" title="Удалить загруженный прайс этого поставщика из облака">${icon('trash')} Удалить прайс</button>
          </div>
        </article>`;
    })
    .join('');

  const logRows = d.imports
    .filter((entry) => entry.status !== 'unchanged')
    .slice(0, 8)
    .map((entry) => {
      const label =
        entry.status === 'error'
          ? `ошибка: ${entry.error}`
          : entry.status === 'imported'
            ? 'загружен'
            : entry.status === 'updated'
              ? 'обновлён'
              : entry.status === 'deleted'
                ? 'удалён'
                : entry.status;
      return `<div class="log-row"><span class="log-time">${formatDateTime(entry.at)}</span><span class="log-file">${esc(entry.fileName)}</span><span class="log-status ${entry.status === 'error' ? 'error' : ''}">${esc(label)}${entry.offers ? ` · ${entry.offers} поз.` : ''}</span></div>`;
    })
    .join('');

  return `
    <header class="topbar">
      <div><p class="eyebrow">Локальные файлы</p><h1>Прайсы поставщиков</h1></div>
    </header>
    <div class="folder-card">
      <div>
        <p class="eyebrow">Папка, за которой следит приложение</p>
        <div class="folder-path-full">${esc(d.priceFolder)}</div>
      <div class="folder-hint">Поддерживаются .xlsx, .xls и .zip · проверка каждые 15 секунд${d.lastPriceScanAt ? ` · последняя: ${formatTime(d.lastPriceScanAt)}` : ''}</div>
      </div>
      <div class="folder-actions">
        <button class="btn btn-secondary" data-action="pick-folder" data-kind="prices">${icon('folder')} Выбрать папку</button>
        <button class="btn btn-secondary" data-action="scan">${icon('refresh')} Проверить папку</button>
      </div>
    </div>
    <div class="price-source-grid">${sources}</div>
    <div class="search-card">
      <div class="section-head">
        <div><p class="eyebrow">Поиск по загруженным прайсам</p><h2 class="section-title">Найти товар у поставщиков</h2></div>
      </div>
      <div class="search-big">${icon('search')}<input id="price-search" type="search" placeholder="Например: лук репчатый" value="${esc(state.priceQuery)}" autocomplete="off" aria-label="Поиск по прайсам"></div>
      <div id="price-results" class="search-results"></div>
    </div>
    <div class="section-head"><div><p class="eyebrow">Что происходило с файлами</p><h2 class="section-title">Журнал импорта</h2></div></div>
    <div class="import-log">${logRows || '<div class="search-hint">Пока нет записей.</div>'}</div>`;
}

function renderPriceResults(data) {
  const root = $('#price-results');
  if (!root) return;
  if (!data) {
    root.innerHTML = '<div class="search-hint">Введите название товара, чтобы найти его во всех трёх прайсах.</div>';
    return;
  }
  if (!data.results.length) {
    root.innerHTML = '<div class="search-hint">Совпадений нет. Попробуйте другое написание.</div>';
    return;
  }
  root.innerHTML = `
    <div class="search-summary">Найдено: ${data.results.length}</div>
    ${data.results
      .map((entry) => {
        const supplier = supplierById(entry.supplierId);
        return `
          <div class="offer-row" style="--sup-color:${supplier?.color || '#888'}">
            <div class="offer-sup">${supplierDot(entry.supplierId)}${esc(supplier?.name || entry.supplierId)}</div>
            <div>
              <div class="offer-name">${esc(entry.offer.name)}</div>
              <div class="offer-details">
                ${entry.offer.article ? `<span class="product-sub">Артикул ${esc(entry.offer.article)}</span>` : ''}
                <button type="button" class="btn btn-small btn-secondary offer-add-button" data-action="add-offer-to-request" data-supplier-id="${esc(entry.supplierId)}" data-key="${esc(entry.offer.key)}">${icon('cart')} В закупку</button>
              </div>
            </div>
            <div class="offer-unit">${esc(entry.offer.unit || '—')}</div>
            <div class="offer-price">${unitPrice(entry.offer.price)} ₽</div>
          </div>`;
      })
      .join('')}`;
}

async function loadPriceSearch() {
  const root = $('#price-results');
  if (!root) return;
  const query = state.priceQuery.trim();
  if (!query) {
    renderPriceResults(null);
    return;
  }
  const requestId = ++state.priceReq;
  root.innerHTML = '<div class="search-hint">Ищем в прайсах…</div>';
  try {
    const data = await api(`/api/offers/search?q=${encodeURIComponent(query)}&limit=60`);
    if (requestId !== state.priceReq) return;
    if ($('#price-results')) renderPriceResults(data);
  } catch (error) {
    if (requestId === state.priceReq && $('#price-results')) {
      $('#price-results').innerHTML = `<div class="modal-message">${esc(error.message)}</div>`;
    }
  }
}

/* ---------- Алкоголь ---------- */

function renderStockAlcohol() {
  const d = state.data;
  const a = d.alcohol;
  const header = `
    <header class="topbar">
      <div><p class="eyebrow">Ежедневные остатки склада</p><h1>Алкоголь</h1></div>
      <div class="topbar-actions">
        <button class="btn btn-secondary" data-action="pick-folder" data-kind="alcohol">${icon('folder')} Выбрать папку</button>
        <button class="btn btn-secondary" data-action="alcohol-scan">${icon('refresh')} Проверить папку</button>
      </div>
    </header>${renderAlcoholTabs()}`;
  const sources = [
    { label: 'Алкоголь', stock: a.stock || null },
    { label: 'Безалкогольная продукция', stock: a.nonalcohol || null },
  ].filter((entry) => entry.stock);
  if (!sources.length) {
    return `${header}
      <div class="empty-panel">
        <h3>Положите выгрузки остатков в папку</h3>
        <p>Подойдёт ZIP из письма «Остатки Бонвин» с алкоголем и отдельный .xls с безалкогольной продукцией. Приложение проверяет папку каждые 15 секунд.</p>
        <p class="folder-inline">${esc(d.alcoholFolder)}</p>
        <div class="topbar-actions" style="padding-top:0;justify-content:center">
          <button class="btn btn-secondary" data-action="pick-folder" data-kind="alcohol">${icon('folder')} Выбрать папку</button>
          <button class="btn btn-secondary" data-action="alcohol-scan">${icon('refresh')} Проверить папку</button>
        </div>
      </div>`;
  }
  const sourceHeroes = sources
    .map(({ label, stock }) => {
      const diff = daysDifference(stock.stockDate, d.today);
      let fresh;
      if (diff === null) fresh = { cls: 'neutral', text: 'дата не указана' };
      else if (diff <= 0) fresh = { cls: 'ok', text: 'остатки на сегодня' };
      else if (diff === 1) fresh = { cls: 'warn', text: 'остатки от вчера' };
      else fresh = { cls: 'bad', text: `остаткам ${diff} дн.` };
      return `
    <div class="alcohol-hero">
      <div>
        <p class="eyebrow">${esc(label)} · остатки «Бонвин»</p>
        <div class="alcohol-date">${esc(stock.stockDateLabel)}</div>
        <p class="alcohol-sub">${stock.itemCount} позиций с артикулом · файл «${esc(stock.sourceFileName)}»</p>
      </div>
      <div class="alcohol-hero-side">
        <span class="chip ${fresh.cls}">${esc(fresh.text)}</span>
        <div class="alcohol-folder" title="${esc(d.alcoholFolder)}">${esc(d.alcoholFolder)}</div>
      </div>
    </div>`;
    })
    .join('');
  const lastImport = d.imports.find((entry) => entry.kind === 'alcohol');
  const lastError = lastImport?.status === 'error' ? lastImport : null;
  const summary = a.summary;
  const canExport = summary.positions > 0 && summary.overStock === 0;
  const draftRows = a.draftLines.length
    ? a.draftLines
        .map(
          (line) => `
            <tr data-alcohol-row="${esc(line.articleKey)}" class="${line.overStock ? 'has-error' : ''}">
              <td><div class="product-name">${esc(line.name)}</div>${line.overStock || line.stockKind === 'nonalcohol' ? `<div class="product-sub">${line.stockKind === 'nonalcohol' ? '<span class="chip neutral">безалкогольное</span>' : ''}${line.overStock ? `<span class="warn-text">Больше, чем свободно: ${line.stock} шт.</span>` : ''}</div>` : ''}</td>
              <td class="alcohol-article">${esc(line.article)}</td>
              <td class="alcohol-stock-cell">${line.stock}${line.unit ? ` ${esc(line.unit)}` : ''}</td>
              <td class="col-qty"><input class="qty-input" data-alcohol-qty type="number" min="0" max="${line.stock}" step="1" inputmode="numeric" value="${line.qty}" aria-label="Количество: ${esc(line.name)}"></td>
              <td class="col-action"><button class="btn-link" data-action="alcohol-remove" data-article-key="${esc(line.articleKey)}">Убрать</button></td>
            </tr>`,
        )
        .join('')
    : '';
  const manualRows = (a.manualLines || [])
    .map(
      (line) => `
        <tr data-manual-row="${esc(line.id)}" class="manual-draft-row">
          <td><div class="product-name">${esc(line.name)}</div><div class="product-sub"><span class="chip neutral">вручную</span>${line.article ? '' : '<span>без артикула</span>'}</div></td>
          <td class="alcohol-article">${line.article ? esc(line.article) : '<span class="muted">—</span>'}</td>
          <td class="alcohol-stock-cell"><span class="muted">—</span></td>
          <td class="col-qty"><input class="qty-input" data-manual-qty type="number" min="1" step="1" inputmode="numeric" value="${line.qty}" aria-label="Количество: ${esc(line.name)}"></td>
          <td class="col-action"><button class="btn-link" data-action="alcohol-manual-remove" data-manual-id="${esc(line.id)}">Убрать</button></td>
        </tr>`,
    )
    .join('');
  const allDraftRows = draftRows + manualRows;
  const manualForm = state.alcoholManualOpen
    ? `
      <div class="manual-form" id="alcohol-manual-form">
        <div class="manual-form-head"><strong>Позиция вручную</strong><span class="muted small">например, «Кока-кола ж/б китай» — её нет в остатках с артикулом</span></div>
        <div class="manual-fields">
          <label class="manual-field manual-field-wide"><span>Наименование</span><input id="manual-name" type="text" maxlength="300" placeholder="Название для поставщика" autocomplete="off"></label>
          <label class="manual-field"><span>Артикул <em>необязательно</em></span><input id="manual-article" type="text" maxlength="80" placeholder="если есть" autocomplete="off"></label>
          <label class="manual-field manual-field-qty"><span>Количество</span><input id="manual-qty" type="number" min="1" step="1" value="1" inputmode="numeric"></label>
          <button class="btn btn-primary btn-small" data-action="alcohol-manual-add">Добавить</button>
          <button class="btn btn-ghost btn-small" data-action="alcohol-manual-toggle">Отмена</button>
        </div>
      </div>`
    : '';
  const exportStatus = !summary.positions
    ? '<span class="chip neutral">Заказ пока пуст</span>'
    : summary.overStock
      ? `<span class="chip bad">Превышен остаток: ${summary.overStock} поз.</span>`
      : '<span class="chip ok">Можно формировать файл</span>';
  return `${header}
    ${lastError ? `<div class="notice">${icon('alert')}<div><strong>Последний файл остатков не разобран.</strong> ${esc(lastError.fileName)}: ${esc(lastError.error)}</div></div>` : ''}
    ${sourceHeroes}
    <div class="search-card alcohol-search-card">
      <div class="section-head">
        <div><p class="eyebrow">Шаг 1</p><h2 class="section-title">Найти напиток или артикул</h2></div>
      </div>
      <div class="search-big">${icon('search')}<input id="alcohol-search" type="search" placeholder="Например: Просекко, Боржоми или 00121143" value="${esc(state.alcoholQuery)}" autocomplete="off" aria-label="Поиск по остаткам «Бонвин»"></div>
      <div id="alcohol-results" class="alcohol-results">${alcoholResultsMarkup()}</div>
    </div>
    <div class="section-head alcohol-draft-head">
      <div><p class="eyebrow">Шаг 2</p><h2 class="section-title">Заказ к отправке</h2></div>
      <div class="alcohol-actions">
        ${a.lastExport ? `<a class="btn btn-secondary" href="/api/alcohol/download?ts=${Date.now()}">${icon('download')} Скачать последний файл</a>` : ''}
        <button class="btn btn-primary" data-action="alcohol-export" ${canExport ? '' : 'disabled'}>${icon('download')} Скачать Excel для письма</button>
        <button class="btn btn-ghost" data-action="alcohol-manual-toggle">+ Добавить вручную</button>
        <button class="btn btn-ghost" data-action="alcohol-clear" ${summary.positions ? '' : 'disabled'}>Очистить</button>
      </div>
    </div>
    ${manualForm}
    <div class="table-card">
      ${allDraftRows
        ? `<table class="alcohol-table">
            <thead><tr><th>Наименование</th><th>Артикул</th><th>Свободно</th><th>Количество</th><th><span class="sr-only">Действие</span></th></tr></thead>
            <tbody>${allDraftRows}</tbody>
          </table>`
        : `<div class="table-empty"><strong>Заказ пока пуст</strong>Найдите напиток выше и нажмите «В заказ». Здесь появятся выбранные позиции.</div>`}
      <div class="summary-row">
        <div class="summary-total"><span>В заказе</span><strong>${summary.positions} поз. · ${summary.totalBottles} ед.</strong></div>
        <div class="summary-issues">${exportStatus}</div>
      </div>
    </div>
    <div class="notice info alcohol-note">${icon('check')}<div><strong>Письмо отправляешь сам.</strong> Скачанный файл называется «${esc(a.lastExport?.fileName || `Заказ Бонвин ${shortDayMonth(d.today).replace('.', '.')}.xls`)}». Прикрепи его к письму поставщику — приложение ничего не отправляет.</div></div>`;
}

function renderAlcoholTabs() {
  const mode = state.alcoholMode === 'zakaznik' ? 'zakaznik' : 'stock';
  return `
    <div class="alcohol-tabs" role="tablist" aria-label="Режим работы с алкоголем">
      <button class="alcohol-tab ${mode === 'stock' ? 'active' : ''}" role="tab" aria-selected="${mode === 'stock'}" data-action="alcohol-mode" data-mode="stock">
        <span class="alcohol-tab-title">${icon('wine')} Остатки «Бонвин»</span>
        <span class="alcohol-tab-sub">ZIP/XLS → Excel для письма</span>
      </button>
      <button class="alcohol-tab ${mode === 'zakaznik' ? 'active' : ''}" role="tab" aria-selected="${mode === 'zakaznik'}" data-action="alcohol-mode" data-mode="zakaznik">
        <span class="alcohol-tab-title">${icon('list')} Заказник</span>
        <span class="alcohol-tab-sub">АСТ, Форте, С-2 → скриншот менеджеру</span>
      </button>
    </div>`;
}

function renderAlcohol() {
  return state.alcoholMode === 'zakaznik' ? renderZakaznik() : renderStockAlcohol();
}

function renderZakaznik() {
  const d = state.data;
  const z = d.zakaznik;
  const companies = z.companies || [];
  const syncButton = `<button class="btn btn-secondary" data-action="zakaznik-sync">${icon('refresh')} Обновить из Google</button>`;
  const transferSelected = z.summary?.positions || 0;
  const transferButton = `<button class="btn btn-primary" data-action="zakaznik-to-alcohol" ${transferSelected ? '' : 'disabled'} title="Перенести позиции с количеством в черновик заказа «Бонвин»">${icon('cart')} Перенести в заказ «Бонвин»</button>`;
  const header = `
    <header class="topbar">
      <div><p class="eyebrow">Встроенный «Заказник»</p><h1>Заказ по компаниям</h1></div>
      <div class="topbar-actions">${transferButton}${syncButton}</div>
    </header>${renderAlcoholTabs()}`;
  if (!z.items.length) {
    return `${header}
      <div class="empty-panel">
        <h3>Список «Заказника» ещё не загружен</h3>
        <p>Нажмите «Обновить из Google» — приложение возьмёт лист «Алкоголь» из таблицы «Заказник». Количества из исходной таблицы не переносятся: это история прошлого заказа.</p>
        <div class="topbar-actions" style="padding-top:0;justify-content:center">
          ${syncButton}
        </div>
      </div>`;
  }
  let company = state.zakaznikCompany;
  if (!companies.some((entry) => entry.name === company)) {
    company = (companies.find((entry) => entry.selected > 0) || companies[0]).name;
  }
  state.zakaznikCompany = company;
  const companyInfo = companies.find((entry) => entry.name === company);
  const items = z.items.filter((item) => item.company === company);
  const lastImport = z.importedAt ? formatDateTime(z.importedAt) : '';
  const companyTabs = companies
    .map(
      (entry) => `
        <button class="filter-btn ${entry.name === company ? 'active' : ''}" data-action="zakaznik-company" data-company="${esc(entry.name)}">
          ${esc(entry.name)} <span class="count">${entry.selected ? `${entry.selected}/${entry.count}` : entry.count}</span>
        </button>`,
    )
    .join('');
  const rows = items
    .map((item) => {
      const qty = Number(item.qty) || 0;
      const search = `${item.name} ${item.article} ${item.category}`.toLowerCase().replace(/ё/g, 'е');
      return `
        <tr data-z-row="${esc(item.id)}" data-z-qty="${qty}" data-z-search="${esc(search)}" class="${qty > 0 ? 'has-qty' : ''}">
          <td><span class="z-category">${esc(item.category || '—')}</span></td>
          <td><div class="product-name">${esc(item.name)}</div></td>
          <td class="alcohol-article">${item.article ? esc(item.article) : '<span class="muted">—</span>'}</td>
          <td class="col-qty"><input class="qty-input" data-z-qty-input type="number" min="0" step="1" inputmode="numeric" value="${qty > 0 ? qty : ''}" placeholder="0" aria-label="Количество: ${esc(item.name)}"></td>
        </tr>`;
    })
    .join('');
  const selected = companyInfo?.selected || 0;
  const bottles = companyInfo?.bottles || 0;
  const summaryChip = selected
    ? `<span class="chip ok">В скриншот войдут ${selected} поз. · ${bottles} бут.</span>`
    : '<span class="chip neutral">Укажите количества — пустые строки в скриншот не попадут</span>';
  return `${header}
    <div class="zk-meta">
      <span>Список из Google обновлён: <strong>${esc(lastImport || '—')}</strong></span>
      <span class="muted">Исходная таблица не изменяется. Количества из неё не переносятся.</span>
    </div>
    <div class="zk-company-card">
      <div>
        <p class="eyebrow">Шаг 1 · Компания</p>
        <div class="filters zk-company-tabs" role="group" aria-label="Компания">${companyTabs}</div>
      </div>
    </div>
    <div class="section-head alcohol-draft-head">
      <div><p class="eyebrow">Шаг 2 · ${esc(company)}</p><h2 class="section-title">Количество в заказе</h2></div>
      <div class="alcohol-actions">
        <button class="btn btn-secondary" data-action="zakaznik-toggle-filled">${state.zakaznikOnlyFilled ? 'Показать все строки' : 'Только с количеством'}</button>
        <button class="btn btn-primary" data-action="zakaznik-screenshot" ${selected ? '' : 'disabled'}>${icon('download')} Скриншот «${esc(company)}»</button>
        <button class="btn btn-ghost" data-action="zakaznik-clear" ${selected ? '' : 'disabled'}>Очистить компанию</button>
      </div>
    </div>
    <div class="toolbar">
      <div class="filters"><span class="chip" style="background:#f3e9e4;color:#5a3444">${esc(company)}</span><span class="muted small">Показано <span id="zakaznik-visible-count">${items.length}</span> из ${items.length}</span></div>
      <div class="toolbar-spacer"></div>
      <div class="search-wrap">${icon('search')}<input class="search-input" id="zakaznik-search" type="search" placeholder="Найти в списке «${esc(company)}»" value="${esc(state.zakaznikSearch)}" autocomplete="off"></div>
    </div>
    <div class="table-card">
      <table class="request-table zakaznik-table" id="zakaznik-table">
        <thead><tr><th>Категория</th><th>Наименование</th><th>Артикул</th><th class="col-qty">Кол-во</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="table-empty" id="zakaznik-no-matches" hidden><strong>Ничего не найдено</strong>Измените запрос или покажите все строки.</div>
      <div class="summary-row">
        <div class="summary-total"><span>В заказе «${esc(company)}»</span><strong>${selected} поз. · ${bottles} бут.</strong></div>
        <div class="summary-issues">${summaryChip}</div>
      </div>
    </div>
    <div class="notice info alcohol-note">${icon('check')}<div><strong>Отправляешь скриншот сам.</strong> В изображение попадут только выбранная компания и строки с количеством больше нуля. Кнопка «Скриншот» скачает готовый PNG с названием, артикулом и количеством. Кнопка <strong>«Перенести в заказ „Бонвин“»</strong> откроет окно проверки и добавит отмеченные количества в «Остатки „Бонвин“ → Заказ к отправке»: совпавшие с остатками позиции — с артикулом, остальные можно добавить вручную или пропустить.</div></div>`;
}

function applyZakaznikFilters() {
  if (state.view !== 'alcohol' || state.alcoholMode !== 'zakaznik') return;
  const query = state.zakaznikSearch.trim().toLowerCase().replace(/ё/g, 'е');
  let visible = 0;
  for (const row of document.querySelectorAll('#zakaznik-table tbody tr')) {
    const qty = Number(row.dataset.zQty) || 0;
    let show = !state.zakaznikOnlyFilled || qty > 0;
    if (show && query) show = (row.dataset.zSearch || '').includes(query);
    row.classList.toggle('is-hidden', !show);
    if (show) visible += 1;
  }
  const count = $('#zakaznik-visible-count');
  if (count) count.textContent = String(visible);
  const noMatches = $('#zakaznik-no-matches');
  if (noMatches) noMatches.hidden = visible !== 0;
}

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of String(text).replace(/\r/g, '').split('\n')) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) {
        line = test;
        continue;
      }
      if (line) {
        lines.push(line);
        line = '';
      }
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
      } else {
        let chunk = '';
        for (const char of word) {
          if (chunk && ctx.measureText(chunk + char).width > maxWidth) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk += char;
          }
        }
        line = chunk;
      }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}

async function downloadZakaznikScreenshot() {
  const z = state.data.zakaznik;
  const company = state.zakaznikCompany;
  const items = z.items.filter((item) => item.company === company && Number(item.qty) > 0);
  if (!items.length) {
    toast(`В заказе «${company}» пока нет позиций с количеством`, 'error');
    return;
  }
  if (document.fonts?.ready) await document.fonts.ready;
  const width = 1200;
  const margin = 56;
  const scale = 2;
  const nameFont = '600 21px "Segoe UI", Arial, sans-serif';
  const categoryFont = '16px "Segoe UI", Arial, sans-serif';
  const articleFont = '17px "Cascadia Mono", Consolas, monospace';
  const categoryX = 98;
  const nameX = 238;
  const articleX = 818;
  const categoryMax = 124;
  const nameMax = 545;
  const quantityRight = width - margin;
  const measure = document.createElement('canvas').getContext('2d');
  const entries = items.map((item) => {
    measure.font = nameFont;
    const nameLines = wrapCanvasText(measure, item.name, nameMax);
    measure.font = categoryFont;
    const categoryLines = wrapCanvasText(measure, item.category || '—', categoryMax);
    return { ...item, nameLines, categoryLines };
  });
  const rowHeights = entries.map(
    (entry) =>
      Math.max(entry.nameLines.length * 28, entry.categoryLines.length * 21, 28) + 26,
  );
  const bandHeight = 140;
  const tableHeadTop = bandHeight + 28;
  const tableHeadHeight = 46;
  const rowsTop = tableHeadTop + tableHeadHeight;
  const rowTops = [];
  let y = rowsTop;
  for (const height of rowHeights) {
    rowTops.push(y);
    y += height;
  }
  const footerTop = y + 30;
  const height = footerTop + 92;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#fffdf8';
  ctx.fillRect(0, 0, width, height);

  const gradient = ctx.createLinearGradient(0, 0, width, bandHeight);
  gradient.addColorStop(0, '#3d1f2d');
  gradient.addColorStop(1, '#1e1720');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, bandHeight);
  ctx.fillStyle = '#d68a3a';
  ctx.fillRect(0, bandHeight - 4, width, 4);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#e2ae6c';
  ctx.font = '700 18px "Segoe UI", Arial, sans-serif';
  ctx.fillText('ЭССЕ  ·  ЗАКУПКИ', margin, 44);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 46px Georgia, "Times New Roman", serif';
  ctx.fillText(`Заказ · ${company}`, margin, 95);
  const date = new Date(`${state.data.today}T12:00:00`);
  const dateLabel = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
  ctx.textAlign = 'right';
  ctx.font = '600 24px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#f2e6de';
  ctx.fillText(dateLabel, width - margin, 74);
  ctx.font = '16px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = '#c8b0ad';
  ctx.fillText('Заказник · скриншот для менеджера', width - margin, 101);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#f2ece4';
  ctx.beginPath();
  ctx.roundRect(margin, tableHeadTop, width - 2 * margin, tableHeadHeight, 14);
  ctx.fill();
  ctx.fillStyle = '#6d5d62';
  ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
  ctx.textBaseline = 'middle';
  const headY = tableHeadTop + tableHeadHeight / 2;
  ctx.fillText('№', categoryX - 40, headY);
  ctx.fillText('КАТЕГОРИЯ', categoryX, headY);
  ctx.fillText('НАИМЕНОВАНИЕ', nameX, headY);
  ctx.fillText('АРТИКУЛ', articleX, headY);
  ctx.textAlign = 'right';
  ctx.fillText('КОЛ-ВО', quantityRight, headY);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const top = rowTops[index];
    const rowHeight = rowHeights[index];
    if (index % 2 === 1) {
      ctx.fillStyle = '#fbf8f2';
      ctx.fillRect(margin - 10, top, width - 2 * margin + 20, rowHeight);
    }
    ctx.fillStyle = '#e8dfd8';
    ctx.fillRect(margin - 10, top + rowHeight - 1, width - 2 * margin + 20, 1);
    ctx.fillStyle = '#8a7b7e';
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillText(String(index + 1), categoryX - 40, top + 15);
    ctx.fillStyle = '#6f5f64';
    ctx.font = categoryFont;
    entry.categoryLines.forEach((line, lineIndex) => ctx.fillText(line, categoryX, top + 15 + lineIndex * 21));
    ctx.fillStyle = '#1f2a25';
    ctx.font = nameFont;
    entry.nameLines.forEach((line, lineIndex) => ctx.fillText(line, nameX, top + 13 + lineIndex * 28));
    ctx.fillStyle = '#4f5b54';
    ctx.font = articleFont;
    ctx.fillText(entry.article || '—', articleX, top + 16);
    ctx.fillStyle = '#3b2130';
    ctx.font = '700 24px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(String(entry.qty), quantityRight, top + 13);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = '#d8cec4';
  ctx.fillRect(margin, footerTop, width - 2 * margin, 1);
  ctx.fillStyle = '#29352e';
  ctx.font = '700 20px "Segoe UI", Arial, sans-serif';
  ctx.fillText(
    `Итого: ${entries.length} поз. · ${entries.reduce((sum, entry) => sum + entry.qty, 0)} бут.`,
    margin,
    footerTop + 22,
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = '#8c7e80';
  ctx.font = '14px "Segoe UI", Arial, sans-serif';
  ctx.fillText('Сформировано в приложении «Закупки»', width - margin, footerTop + 26);
  ctx.textAlign = 'left';

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    toast('Не удалось сформировать изображение', 'error');
    return;
  }
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const fileName = `Заказ ${company} ${day}.${month}.png`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`Скриншот готов: ${fileName} · ${entries.length} поз.`);
}

function daysDifference(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.round((to - from) / 86_400_000);
}

function alcoholResultRow(item) {
  const inOrder = item.qty > 0;
  const atStockLimit = inOrder && item.qty >= item.stock;
  return `
    <div class="stock-row" data-stock-row="${esc(item.articleKey)}">
      <div><div class="offer-name">${esc(item.name)}</div><div class="product-sub"><span>Артикул</span><span class="mono">${esc(item.article)}</span>${item.stockKind === 'nonalcohol' ? '<span class="chip neutral">безалкогольное</span>' : ''}</div></div>
      <div class="stock-qty"><span>Свободно</span><strong>${item.stock}</strong></div>
      <div class="stock-action">
        ${inOrder ? `<span class="chip ok">В заказе · ${item.qty}</span>` : ''}
        <button class="btn btn-small ${inOrder ? 'btn-secondary' : 'btn-primary'}" data-action="alcohol-add" data-article-key="${esc(item.articleKey)}" ${atStockLimit ? 'disabled' : ''}>${atStockLimit ? 'Весь остаток' : inOrder ? '+ ещё' : '+ В заказ'}</button>
      </div>
    </div>`;
}

function alcoholResultsMarkup() {
  if (state.alcoholLoading) return '<div class="search-hint">Ищем по остаткам склада…</div>';
  if (state.alcoholError) return `<div class="modal-message">${esc(state.alcoholError)}</div>`;
  if (!state.alcoholQuery.trim()) {
    return '<div class="search-hint">Введите название или артикул. Поиск идёт по всем позициям из последних остатков.</div>';
  }
  if (!state.alcoholResults.length) {
    return '<div class="search-hint">В остатках ничего не найдено. Проверьте написание или артикул.</div>';
  }
  return `<div class="search-summary">Найдено: ${state.alcoholResults.length}</div>${state.alcoholResults.map(alcoholResultRow).join('')}`;
}

function updateAlcoholResults() {
  const root = $('#alcohol-results');
  if (!root) return;
  root.innerHTML = alcoholResultsMarkup();
}

function syncAlcoholResultQty() {
  if (!state.alcoholResults.length) return;
  const qtyByKey = new Map(
    (state.data.alcohol?.draftLines || []).map((line) => [line.articleKey, line.qty]),
  );
  state.alcoholResults = state.alcoholResults.map((item) => ({
    ...item,
    qty: qtyByKey.get(item.articleKey) || 0,
  }));
}

async function loadAlcoholSearch() {
  const query = state.alcoholQuery.trim();
  const requestId = ++state.alcoholReq;
  if (!query) {
    state.alcoholResults = [];
    state.alcoholError = null;
    state.alcoholLoading = false;
    updateAlcoholResults();
    return;
  }
  state.alcoholLoading = true;
  state.alcoholError = null;
  updateAlcoholResults();
  try {
    const data = await api(`/api/alcohol/search?q=${encodeURIComponent(query)}&limit=30`);
    if (requestId !== state.alcoholReq) return;
    state.alcoholResults = data.results;
    state.alcoholLoading = false;
    updateAlcoholResults();
  } catch (error) {
    if (requestId !== state.alcoholReq) return;
    state.alcoholLoading = false;
    state.alcoholError = error.message;
    updateAlcoholResults();
  }
}

async function syncZakaznik() {
  const buttons = document.querySelectorAll('[data-action="zakaznik-sync"]');
  buttons.forEach((button) => {
    button.disabled = true;
    button.classList.add('loading-dots');
  });
  try {
    const response = await api('/api/zakaznik/sync', { method: 'POST', body: {} });
    state.data = response.state;
    render();
    if (response.result.status === 'unchanged') {
      toast('Список «Заказника» не изменился.');
    } else {
      toast(`«Заказник» обновлён: ${response.result.items} позиций.`);
    }
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

async function scanZakaznik() {
  toast('В облачной версии «Заказник» обновляется из Google кнопкой «Обновить из Google».');
}

function setZakaznikQty(id, qty) {
  queueStateMutation(`/api/zakaznik/items/${encodeURIComponent(id)}`, { qty });
}

async function clearZakaznikCompany(company) {
  if (!window.confirm(`Очистить количества компании «${company}»?`)) return;
  try {
    state.data = await api('/api/zakaznik/clear', {
      method: 'POST',
      body: { company },
    });
    render();
    toast(`Количества компании «${company}» очищены.`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Сопоставление товара ---------- */

function renderModal() {
  const root = $('#modal-root');
  if (!state.modal) {
    root.innerHTML = '';
    return;
  }
  const product = state.data.catalog.find((entry) => entry.id === state.modal.productId);
  if (!product) {
    root.innerHTML = '';
    state.modal = null;
    return;
  }
  root.innerHTML = `
    <div class="modal-backdrop" data-action="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="Сопоставление товара">
        <div class="modal-head">
          <div><p class="eyebrow">Сопоставление с прайсами</p><h2>${esc(product.name)}</h2></div>
          <button class="modal-close" data-action="close-modal" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">
          <div id="modal-linked" class="modal-linked"></div>
          <p class="modal-note">Найдите этот товар в прайсах и нажмите «Связать» у нужного поставщика. Связь сохранится для следующих закупок. Если единицы отличаются, укажите пересчёт: <strong>сколько единиц товара в одной единице прайса</strong>. Например, упаковка 125 г: для товара в «шт» это <strong>1 кг = 8 шт</strong>.</p>
          <div class="search-big">${icon('search')}<input id="modal-search" type="search" value="${esc(state.modal.query)}" placeholder="Название товара в прайсе" autocomplete="off" aria-label="Поиск по прайсам"></div>
          <div id="modal-message"></div>
          <div id="modal-results" class="link-results"></div>
        </div>
      </div>
    </div>`;
  updateModalLinked();
  updateModalResults();
}

function updateModalLinked() {
  const root = $('#modal-linked');
  if (!root || !state.modal) return;
  const product = state.data.catalog.find((entry) => entry.id === state.modal.productId);
  if (!product) return;
  const links = Object.entries(product.links || {});
  if (!links.length) {
    root.innerHTML = '<span class="muted small">Пока не связано ни с одним прайсом.</span>';
    return;
  }
  root.innerHTML = links
    .map(([supplierId]) => {
      const supplier = supplierById(supplierId);
      const conversion = product.unitConversions?.[supplierId];
      const conversionText = conversion
        ? ` · 1 ${esc(conversion.offerUnit)} = ${esc(String(conversion.factor).replace('.', ','))} ${esc(conversion.productUnit)}`
        : '';
      return `<span class="linked-pill" style="--sup-color:${supplier?.color || '#888'}">${supplierDot(supplierId)}${esc(supplier?.name || supplierId)}${conversionText} <button data-action="unlink" data-supplier-id="${supplierId}" aria-label="Отвязать ${esc(supplier?.name || supplierId)}">×</button></span>`;
    })
    .join('');
}

function suggestedUnitFactor(product, entry) {
  const existing = product?.unitConversions?.[entry.supplierId];
  if (
    existing &&
    existing.offerUnit === entry.offer.unit &&
    existing.productUnit === product?.unit
  ) {
    const factor = Number(existing.factor);
    if (Number.isFinite(factor) && factor > 0) return String(factor);
  }
  const row = state.data.plan?.rows?.find((candidate) => candidate.productId === product?.id);
  const names = [
    entry.offer.name,
    product?.name || '',
    ...Object.values(row?.offers || {}).map((offer) => offer.name),
  ];
  let grams = null;
  for (const name of names) {
    const match = String(name || '').match(/(\d+(?:[.,]\d+)?)\s*(кг|гр\.?|г)(?![а-яёa-z])/i);
    if (!match) continue;
    const value = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) continue;
    grams = /^кг/i.test(match[2]) ? value * 1000 : value;
    break;
  }
  if (!grams) return '';
  if (product?.unit === 'шт' && entry.offer.unit === 'кг') {
    return String(Math.round((1000 / grams) * 1e6) / 1e6);
  }
  if (product?.unit === 'кг' && entry.offer.unit === 'шт') {
    return String(Math.round((grams / 1000) * 1e6) / 1e6);
  }
  return '';
}

function updateModalResults() {
  const root = $('#modal-results');
  if (!root || !state.modal) return;
  const message = $('#modal-message');
  if (message) message.innerHTML = state.modal.error ? `<div class="modal-message">${esc(state.modal.error)}</div>` : '';
  if (state.modal.loading) {
    root.innerHTML = '<div class="search-hint">Ищем в прайсах…</div>';
    return;
  }
  if (!state.modal.results.length) {
    root.innerHTML = '<div class="search-hint">Ничего не найдено. Попробуйте изменить запрос или написание.</div>';
    return;
  }
  const product = state.data.catalog.find((entry) => entry.id === state.modal.productId);
  root.innerHTML = state.modal.results
    .map((entry) => {
      const supplier = supplierById(entry.supplierId);
      const alreadyLinked = product?.links?.[entry.supplierId] === entry.offer.key;
      const unitMismatch = Boolean(product?.unit && entry.offer.unit && entry.offer.unit !== product.unit);
      const factorValue = unitMismatch ? suggestedUnitFactor(product, entry) : '';
      const conversion = unitMismatch
        ? `<div class="unit-convert"><span>1 ${esc(entry.offer.unit)} =</span><input type="number" data-unit-factor min="0.000001" step="any" inputmode="decimal" value="${esc(factorValue)}" aria-label="Сколько ${esc(product.unit)} в одном ${esc(entry.offer.unit)}"><span>${esc(product.unit)}</span></div>`
        : '';
      const disabled = alreadyLinked && !unitMismatch;
      const label = alreadyLinked ? (unitMismatch ? 'Обновить' : 'Связано') : 'Связать';
      return `
        <div class="link-row" style="--sup-color:${supplier?.color || '#888'}">
          <div class="offer-sup">${supplierDot(entry.supplierId)}${esc(supplier?.name || entry.supplierId)}</div>
          <div><div class="offer-name">${esc(entry.offer.name)}</div><div class="product-sub">${entry.offer.article ? `Артикул ${esc(entry.offer.article)}` : ''}${unitMismatch ? ' <span class="warn-text">другая единица — укажите пересчёт</span>' : ''}</div>${conversion}</div>
          <div class="offer-unit">${esc(entry.offer.unit || '—')} · ${unitPrice(entry.offer.price)} ₽</div>
          <button class="btn btn-small ${alreadyLinked ? '' : 'btn-primary'}" data-action="link-offer" data-supplier-id="${entry.supplierId}" data-key="${esc(entry.offer.key)}" ${disabled ? 'disabled' : ''}>${label}</button>
        </div>`;
    })
    .join('');
}

async function openMatch(productId) {
  const product = state.data.catalog.find((entry) => entry.id === productId);
  if (!product) return;
  state.modal = { productId, query: product.name, results: [], loading: true, error: null };
  renderModal();
  const input = $('#modal-search');
  if (input) {
    input.focus();
    input.select();
  }
  await loadModalResults();
}

function closeModal() {
  state.modal = null;
  state.modalReq += 1;
  $('#modal-root').innerHTML = '';
}

async function loadModalResults() {
  if (!state.modal) return;
  const product = state.data.catalog.find((entry) => entry.id === state.modal.productId);
  if (!product) return;
  const requestId = ++state.modalReq;
  state.modal.loading = true;
  state.modal.error = null;
  updateModalResults();
  try {
    const data = await api(
      `/api/offers/search?q=${encodeURIComponent(state.modal.query.trim())}&limit=60`,
    );
    if (requestId !== state.modalReq || !state.modal) return;
    state.modal.results = data.results;
    state.modal.loading = false;
    updateModalResults();
  } catch (error) {
    if (requestId !== state.modalReq || !state.modal) return;
    state.modal.loading = false;
    state.modal.error = error.message;
    updateModalResults();
  }
}

async function linkOffer(productId, supplierId, key, factor) {
  try {
    const body = factor === undefined ? { supplierId, key } : { supplierId, key, factor };
    const data = await api(`/api/catalog/${encodeURIComponent(productId)}/links`, {
      method: 'POST',
      body,
    });
    state.data = data;
    render();
    updateModalLinked();
    await loadModalResults();
    toast(`Связано: ${supplierName(supplierId)}`);
  } catch (error) {
    if (state.modal) {
      state.modal.error = error.message;
      updateModalResults();
    }
    toast(error.message, 'error');
  }
}

async function unlinkOffer(productId, supplierId) {
  try {
    const data = await api(
      `/api/catalog/${encodeURIComponent(productId)}/links/${encodeURIComponent(supplierId)}`,
      { method: 'DELETE' },
    );
    state.data = data;
    render();
    updateModalLinked();
    await loadModalResults();
    toast(`Связь с ${supplierName(supplierId)} удалена`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Действия ---------- */

function render() {
  if (!state.data) return;
  if (state.data.cloud) refreshCloudFolderLabels();
  renderSidebar();
  const view = $('#view');
  const titles = { purchase: 'Закупка', prices: 'Прайсы', alcohol: 'Алкоголь', metro: 'Метро' };
  document.title = `${titles[state.view] || 'Закупки'} — Закупки`;
  if (state.view === 'purchase') {
    view.innerHTML = renderPurchase();
    applyPurchaseFilters();
    const search = $('#request-search');
    if (search && state.search && document.activeElement?.id !== 'request-search') {
      // значение уже в разметке; фокус возвращаем только после выбора фильтра
    }
  } else if (state.view === 'prices') {
    view.innerHTML = renderPrices();
    renderPriceResults(null);
    if (state.priceQuery.trim()) loadPriceSearch();
  } else if (state.view === 'alcohol') {
    view.innerHTML = renderAlcohol();
    if (state.alcoholMode === 'zakaznik') applyZakaznikFilters();
  } else {
    view.innerHTML = renderMetro();
    applyMetroFilters();
  }
}

function updateItem(productId, patch) {
  queueStateMutation(`/api/request/items/${encodeURIComponent(productId)}`, patch);
}

async function suggestAllocation() {
  const button = $('[data-action="suggest"]');
  if (button) {
    button.disabled = true;
    button.classList.add('loading-dots');
  }
  try {
    const response = await api('/api/request/suggest', { method: 'POST' });
    state.data = response.state;
    render();
    if (response.result.feasible) {
      const details = response.result.details || state.data.request?.allocationUndo?.details;
      if (details) {
        openAllocationReport();
      } else {
        toast(`Распределение подобрано. Итого: ${money(response.result.total)} ₽. Проверьте заказ перед отправкой.`);
      }
    } else {
      toast(response.result.reason, 'error');
    }
  } catch (error) {
    toast(error.message, 'error');
    if (button) {
      button.disabled = false;
      button.classList.remove('loading-dots');
    }
  }
}

async function undoAllocation() {
  const button = $('[data-action="undo-suggest"]');
  if (button) {
    button.disabled = true;
    button.classList.add('loading-dots');
  }
  try {
    const response = await api('/api/request/suggest/undo', { method: 'POST' });
    state.data = response.state;
    render();
    if (response.result?.restored) {
      toast(`Распределение отменено: восстановлены прежние поставщики (${response.result.restored} поз.).`);
    } else {
      toast('Отменять нечего — распределение уже неактуально.');
    }
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

async function clearRequestQuantities() {
  const active = (state.data.plan.rows || []).filter((row) => Number(row.qty) > 0).length;
  if (!active) {
    toast('В заявке нет количеств для очистки.');
    return;
  }
  if (!window.confirm(`Очистить количества во всех позициях заявки?\n\nБудет обнулено ${active} поз. Строки, выбранные поставщики, связи и ручные цены сохранятся.`)) return;
  const button = $('[data-action="clear-request-qty"]');
  if (button) {
    button.disabled = true;
    button.classList.add('loading-dots');
  }
  try {
    const response = await api('/api/request/clear-quantities', { method: 'POST' });
    state.data = response.state;
    render();
    toast(`Количества очищены: ${response.result?.cleared ?? active} поз. Строки и поставщики сохранены.`);
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

async function deletePriceSnapshot(supplierId, button = null) {
  const supplier = supplierById(supplierId);
  const snapshot = state.data?.snapshots?.[supplierId];
  const title = supplier?.name || supplierId;
  if (!snapshot) {
    toast('Прайс уже удалён или ещё не загружен.', 'error');
    render();
    return;
  }
  const confirmed = window.confirm(
    `Удалить прайс «${title}»?\n\nФайл «${snapshot.fileName || ''}» (${snapshot.offerCount || 0} поз.) будет убран из облака. Количества и выбранные поставщики в заявке сохранятся; позиции, выбранные у этого поставщика, останутся без цены до загрузки нового прайса.`,
  );
  if (!confirmed) return;
  if (button) {
    button.disabled = true;
    button.classList.add('loading-dots');
  }
  try {
    const response = await api(`/api/prices/${encodeURIComponent(supplierId)}`, { method: 'DELETE' });
    state.data = response.state;
    render();
    const result = response.result || {};
    toast(`Прайс «${title}» удалён${result.offerCount ? ` (${result.offerCount} поз.)` : ''}. Теперь можно загрузить новый файл.`);
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

function closeAllocationReport() {
  const root = $('#allocation-report-root');
  if (root) root.innerHTML = '';
}

function allocationPriceText(price, unit) {
  if (price === null || price === undefined || !Number.isFinite(Number(price))) return '—';
  return `${unitPrice(price)} ₽${unit ? ` за ${unit}` : ''}`;
}

function allocationChangeHtml(change, details) {
  const unit = change.unit || '';
  const toSupplier = supplierById(change.toSupplierId);
  const toName = toSupplier?.name || 'новый поставщик';
  const fromName = change.fromSupplierId ? supplierName(change.fromSupplierId) : 'не выбран';
  const delta = Number(change.delta) || 0;
  let reason;
  if (delta < 0) {
    reason = `Дешевле на ${money(-delta)} ₽: у «${toName}» ${allocationPriceText(change.toPrice, unit)} вместо ${allocationPriceText(change.fromPrice, unit)}.`;
  } else if (delta > 0) {
    const afterTotal = Number(details.afterSuppliers?.[change.toSupplierId]) || 0;
    const minAmount = Number(toSupplier?.minAmount) || 0;
    const without = afterTotal - (Number(change.toLineTotal) || 0);
    if (minAmount > 0 && without < minAmount - 0.005) {
      reason = `Дороже на ${money(delta)} ₽, но без этой позиции «${toName}» набрал бы только ${money(without)} ₽ из минимальных ${money(minAmount)} ₽.`;
    } else {
      reason = `Дороже на ${money(delta)} ₽ — часть общего перераспределения, чтобы сохранить минимальные суммы и меньший итог.`;
    }
  } else {
    reason = 'Сумма по позиции не изменилась; поставщик выбран с учётом минимальных сумм.';
  }
  return `
    <article class="allocation-change">
      <div class="allocation-change-head">
        <div>
          <div class="product-name">${esc(change.name)}</div>
          <div class="product-sub">${qtyFormat.format(Number(change.qty) || 0)} ${esc(unit)}</div>
        </div>
        <div class="allocation-diff ${delta < 0 ? 'is-cheaper' : delta > 0 ? 'is-pricier' : ''}">${delta < 0 ? `−${money(-delta)} ₽` : delta > 0 ? `+${money(delta)} ₽` : '0 ₽'}</div>
      </div>
      <div class="allocation-route">
        <div class="allocation-party"><span class="eyebrow">Было</span><strong>${esc(fromName)}</strong><span class="allocation-price">${esc(allocationPriceText(change.fromPrice, unit))}</span></div>
        <div class="allocation-route-arrow" aria-hidden="true">→</div>
        <div class="allocation-party"><span class="eyebrow">Стало</span><strong>${esc(toName)}</strong><span class="allocation-price">${esc(allocationPriceText(change.toPrice, unit))}</span></div>
      </div>
      <p class="allocation-reason">${esc(reason)}</p>
    </article>`;
}

function openAllocationReport() {
  const root = $('#allocation-report-root');
  if (!root) return;
  const details = state.data?.request?.allocationUndo?.details;
  if (!details || !Array.isArray(details.changes)) {
    toast('Отчёт о распределении уже недоступен: распределение отменили или данные обновились.', 'error');
    return;
  }
  const before = Number(details.beforeTotal) || 0;
  const after = Number(details.afterTotal) || 0;
  const saving = Number(details.saving) || 0;
  const changes = details.changes;
  const activeCount = Number(details.activeCount) || 0;
  const savingText = saving > 0
    ? `Экономия ${money(saving)} ₽`
    : saving < 0
      ? `Дороже на ${money(-saving)} ₽`
      : 'Итог не изменился';
  const supplierRows = state.data.suppliers
    .map((supplier) => ({
      supplier,
      before: Number(details.beforeSuppliers?.[supplier.id]) || 0,
      after: Number(details.afterSuppliers?.[supplier.id]) || 0,
    }))
    .filter((entry) => entry.before > 0 || entry.after > 0);
  const supplierHtml = supplierRows
    .map(
      (entry) => `
        <div class="allocation-supplier ${entry.before !== entry.after ? 'is-changed' : ''}">
          <div class="allocation-supplier-name">${esc(entry.supplier.name)}</div>
          <div class="allocation-supplier-flow"><span>${money(entry.before)} ₽</span><span class="allocation-mini-arrow" aria-hidden="true">→</span><strong>${money(entry.after)} ₽</strong></div>
        </div>`,
    )
    .join('');
  root.innerHTML = `
    <div class="modal-backdrop allocation-backdrop" data-action="allocation-report-backdrop">
      <div class="modal allocation-modal" role="dialog" aria-modal="true" aria-labelledby="allocation-report-title">
        <div class="modal-head">
          <div><p class="eyebrow">Подбор распределения</p><h2 id="allocation-report-title">Что изменилось</h2></div>
          <button type="button" class="modal-close" data-action="allocation-report-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body allocation-body">
          <div class="allocation-summary">
            <div class="allocation-total"><span>Было</span><strong>${money(before)} ₽</strong></div>
            <div class="allocation-summary-arrow" aria-hidden="true">→</div>
            <div class="allocation-total"><span>Стало</span><strong>${money(after)} ₽</strong></div>
            <div class="allocation-saving ${saving > 0 ? 'is-good' : saving < 0 ? 'is-bad' : ''}">${icon(saving < 0 ? 'alert' : 'check')}${savingText}</div>
          </div>
          <p class="allocation-count">${changes.length ? `Изменено <strong>${changes.length}</strong> из ${activeCount} позиций с количеством.` : 'Ни одна позиция не сменила поставщика.'}</p>
          <div class="allocation-why">${icon('help')}<div><strong>Почему так.</strong> Подбор ищет минимальную итоговую сумму при условии, что каждый используемый поставщик получает заказ не меньше своей минимальной суммы. Поэтому часть позиций может подорожать — это компромисс ради минималки, но общий итог получается ниже.</div></div>
          ${supplierHtml ? `<div class="allocation-suppliers"><p class="eyebrow">Суммы по поставщикам</p><div class="allocation-supplier-grid">${supplierHtml}</div></div>` : ''}
          <div class="allocation-changes-head"><p class="eyebrow">Перераспределено</p><h3>Позиции</h3></div>
          <div class="allocation-changes">${changes.length ? changes.map((change) => allocationChangeHtml(change, details)).join('') : `<div class="allocation-empty">${icon('check')}<div><strong>Перераспределять было нечего.</strong> Текущий выбор поставщиков уже совпадает с лучшим допустимым вариантом.</div></div>`}</div>
          <div class="allocation-footer"><button type="button" class="btn btn-primary" data-action="allocation-report-close">Понятно</button></div>
        </div>
      </div>
    </div>`;
}

function closePriceEdit() {
  const root = $('#price-edit-root');
  if (root) root.innerHTML = '';
}

function priceEditTarget(productId) {
  const row = state.data?.plan?.rows?.find((candidate) => candidate.productId === productId);
  const supplierId = row?.resolvedSupplierId || null;
  const offer = supplierId ? row.offers?.[supplierId] : null;
  return { row, supplierId, offer };
}

function openPriceEdit(productId) {
  const { row, supplierId, offer } = priceEditTarget(productId);
  const root = $('#price-edit-root');
  if (!root) return;
  if (!row || !supplierId || !offer) {
    toast('Сначала выберите поставщика с ценой в прайсе.', 'error');
    return;
  }
  const supplier = supplierById(supplierId);
  const unit = row.unit || offer.unit || '';
  const basePrice = offer.priceOverridden ? offer.originalPrice : offer.price;
  const initialPrice = offer.priceOverridden ? offer.price : basePrice;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="price-edit-backdrop">
      <div class="modal price-edit-modal" role="dialog" aria-modal="true" aria-labelledby="price-edit-title" data-product-id="${esc(productId)}" data-supplier-id="${esc(supplierId)}">
        <div class="modal-head">
          <div><p class="eyebrow">Ручная цена</p><h2 id="price-edit-title">${esc(row.name)}</h2></div>
          <button type="button" class="modal-close" data-action="price-edit-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">
          <p class="modal-note">Поставщик: <strong>${esc(supplier?.name || supplierId)}</strong> · цена за 1 ${esc(unit)}.</p>
          <div class="price-edit-summary">
            <div class="price-edit-total"><span>По прайсу</span><strong>${unitPrice(basePrice)} ₽</strong></div>
            ${offer.priceOverridden ? `<div class="price-edit-total is-manual"><span>Сейчас вручную</span><strong>${unitPrice(offer.price)} ₽</strong></div>` : ''}
          </div>
          <label class="price-edit-field" for="price-edit-input"><span>Новая цена за 1 ${esc(unit)}</span><input id="price-edit-input" type="number" min="0.01" step="0.01" inputmode="decimal" value="${esc(String(initialPrice))}" autocomplete="off"></label>
          <p class="allocation-why price-edit-why">${icon('help')}<div>Цена сохранится в облаке и будет применяться в расчёте, суммах, подборе распределения и на других устройствах после обновления. Цена в самом прайсе не меняется. При загрузке нового прайса этого поставщика ручная цена сбрасывается.</div></p>
          <p class="price-edit-error" id="price-edit-error" hidden></p>
          <div class="price-edit-actions">
            ${offer.priceOverridden ? `<button type="button" class="btn btn-ghost btn-small price-edit-reset" data-action="price-edit-reset">Вернуть цену прайса</button>` : ''}
            <button type="button" class="btn btn-secondary" data-action="price-edit-close">Отмена</button>
            <button type="button" class="btn btn-primary" data-action="price-edit-save">Сохранить цену</button>
          </div>
        </div>
      </div>
    </div>`;
  const input = $('#price-edit-input');
  input?.focus();
  input?.select();
  input?.addEventListener('input', () => {
    const errorBox = $('#price-edit-error');
    if (errorBox) errorBox.hidden = true;
  });
}

async function savePriceEdit(button) {
  const modal = button.closest('.price-edit-modal');
  if (!modal) return;
  const { productId, supplierId } = modal.dataset;
  const input = $('#price-edit-input');
  const errorBox = $('#price-edit-error');
  const raw = String(input?.value || '').trim().replace(',', '.');
  const price = raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(price) || price <= 0 || price > 10_000_000) {
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = 'Введите положительную цену до 10 000 000 ₽.';
    }
    input?.focus();
    return;
  }
  if (errorBox) errorBox.hidden = true;
  button.disabled = true;
  try {
    const response = await api(`/api/catalog/${encodeURIComponent(productId)}/prices/${encodeURIComponent(supplierId)}`, {
      method: 'POST',
      body: { price: raw },
    });
    state.data = response.state;
    closePriceEdit();
    render();
    const result = response.result || {};
    if (result.manual) {
      toast(`Ручная цена сохранена: ${unitPrice(result.price)} ₽. Она будет использоваться в расчёте и на других устройствах.`);
    } else {
      toast('Цена совпадает с прайсом — ручная цена не установлена.');
    }
  } catch (error) {
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = error.message || 'Не удалось сохранить цену.';
    }
    button.disabled = false;
  }
}

async function resetPriceOverride(productId, supplierId = null, button = null) {
  const target = priceEditTarget(productId);
  const resolvedSupplierId = supplierId || target.supplierId;
  const offer = target.row && resolvedSupplierId ? target.row.offers?.[resolvedSupplierId] : null;
  if (!target.row || !resolvedSupplierId || !offer?.priceOverridden) {
    toast('Ручная цена уже снята — используется цена прайса.', 'error');
    closePriceEdit();
    render();
    return;
  }
  const supplier = supplierById(resolvedSupplierId);
  if (!window.confirm(`Вернуть цену из прайса для «${target.row.name}» у поставщика «${supplier?.name || resolvedSupplierId}»? Ручная цена ${unitPrice(offer.price)} ₽ будет удалена.`)) return;
  if (button) button.disabled = true;
  try {
    const response = await api(`/api/catalog/${encodeURIComponent(productId)}/prices/${encodeURIComponent(resolvedSupplierId)}`, { method: 'DELETE' });
    state.data = response.state;
    closePriceEdit();
    render();
    toast(`Ручная цена снята — снова используется цена прайса: ${unitPrice(response.state?.plan?.rows?.find((row) => row.productId === productId)?.price ?? offer.originalPrice)} ₽.`);
  } catch (error) {
    toast(error.message, 'error');
    if (button) button.disabled = false;
  }
}

async function runAutoLink() {
  const button = $('[data-action="autolink"]');
  if (button) {
    button.disabled = true;
    button.classList.add('loading-dots');
  }
  try {
    const response = await api('/api/catalog/autolink', { method: 'POST' });
    state.data = response.state;
    render();
    if (response.result.changed) {
      const added = response.result.addedLinks || 0;
      toast(`Связи обновлены: добавлено ${added}, автоматически связано ${response.result.linkedProducts} из ${state.data.catalog.length} позиций.`);
    } else {
      toast(`Новых связей нет. Автоматически связано ${response.result.linkedProducts} из ${state.data.catalog.length} позиций — остальные можно связать вручную.`);
    }
  } catch (error) {
    toast(error.message, 'error');
    if (button) {
      button.disabled = false;
      button.classList.remove('loading-dots');
    }
  }
}

async function removeProductFromRequest(productId) {
  const product = state.data.catalog.find((entry) => entry.id === productId);
  const row = state.data.plan.rows.find((entry) => entry.productId === productId);
  if (!product) return;
  if (Number(row?.qty) > 0) {
    const confirmed = window.confirm(
      `Убрать «${product.name}» из «Позиций кухни»? Введённое количество ${qtyFormat.format(row.qty)} ${row.unit || ''} тоже будет удалено.`,
    );
    if (!confirmed) return;
  }
  try {
    const response = await api(`/api/catalog/${encodeURIComponent(productId)}`, { method: 'DELETE' });
    state.data = response.state;
    if (state.modal?.productId === productId) closeModal();
    render();
    toast(`Позиция «${response.result.productName}» убрана из «Позиций кухни».`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function addOfferToRequest(supplierId, key) {
  try {
    const response = await api('/api/catalog/from-offer', {
      method: 'POST',
      body: { supplierId, key },
    });
    state.data = response.state;
    render();
    const result = response.result;
    if (result.activated) {
      toast(`«${result.productName}» добавлен в «Позиции кухни»: ${qtyFormat.format(result.qty)} ${result.unit}.`);
    } else {
      toast(`«${result.productName}» уже в закупке — количество ${qtyFormat.format(result.qty)} ${result.unit} оставлено.`);
    }
  } catch (error) {
    toast(error.message, 'error');
  }
}

function searchInPricesFromRequest() {
  state.priceQuery = state.search.trim();
  state.view = 'prices';
  render();
}

async function scanFolder({ silent = false } = {}) {
  const buttons = document.querySelectorAll('[data-action="scan"]');
  if (!silent) {
    buttons.forEach((button) => {
      button.disabled = true;
      button.classList.add('loading-dots');
    });
  }
  try {
    const handle = folderHandles.prices;
    if (!handle) {
      if (!silent) toast('Сначала выберите папку с прайсами кнопкой «Выбрать папку».', 'error');
      return false;
    }
    const allowed = await ensureFolderPermission(handle, !silent);
    if (!allowed) {
      if (!silent) toast('Chrome не получил доступ к папке. Нажмите «Проверить папку» и разрешите чтение.', 'error');
      return false;
    }
    const files = await listFolderFiles(handle, ['.xlsx', '.xls', '.zip']);
    if (!files.length) {
      if (!silent) toast(`В папке «${handle.name}» нет файлов .xlsx, .xls или .zip`, 'error');
      render();
      return false;
    }
    let processed = false;
    let catalogAdded = 0;
    const suppliers = new Set();
    const errors = [];
    const snapshotsBySupplier = new Map();
    const orderNames = [];
    const orderSeen = new Set();
    for (const file of files) {
      try {
        const parsed = await parsePriceSourceBuffer(await file.arrayBuffer(), file.name);
        for (const snapshot of parsed.snapshots) {
          const previous = snapshotsBySupplier.get(snapshot.supplierId);
          if (!previous || preferPriceSnapshot(snapshot, previous.snapshot, file.lastModified, previous.modifiedAt)) {
            snapshotsBySupplier.set(snapshot.supplierId, { snapshot, modifiedAt: Number(file.lastModified) || 0 });
          }
        }
        for (const name of parsed.orderNames || []) {
          const key = name.toLowerCase();
          if (!orderSeen.has(key)) {
            orderSeen.add(key);
            orderNames.push(name);
          }
        }
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    const snapshots = [...snapshotsBySupplier.values()].map((entry) => entry.snapshot);
    const hasNewSnapshot = snapshots.some((snapshot) => {
      const previous = state.data.snapshots[snapshot.supplierId];
      return !previous || previous.fileHash !== snapshot.fileHash || previous.sheetName !== snapshot.sheetName;
    });
    const needCatalog = !state.data.catalog.length && orderNames.length > 0;
    if (snapshots.length && (hasNewSnapshot || needCatalog)) {
      const response = await api('/api/import/parsed', {
        method: 'POST',
        body: {
          fileName: files.length === 1 ? files[0].name : `Прайсы из папки «${handle.name}»`,
          snapshots,
          orderNames,
        },
      });
      state.data = response.state;
      processed = hasNewSnapshot || (response.catalogAdded || 0) > 0;
      catalogAdded = response.catalogAdded || 0;
      for (const change of response.changes || []) {
        if (change.status !== 'unchanged') suppliers.add(supplierName(change.supplierId));
      }
    }
    render();
    if (silent) return processed;
    if (errors.length) toast(`Ошибка импорта: ${errors[0]}`, 'error');
    else if (processed) {
      toast(`Прайсы обработаны: ${[...suppliers].join(', ') || 'каталог обновлён'}${catalogAdded ? ` · новых товаров: ${catalogAdded}` : ''}`);
    } else if (state.data.catalog.length) toast('Новых прайсов нет — всё уже загружено.');
    else toast(`В папке «${handle.name}» не найдено подходящих прайсов.`, 'error');
    return processed;
  } catch (error) {
    if (!silent) toast(error.message, 'error');
    render();
    return false;
  }
}

async function scanAlcoholFolder({ silent = false } = {}) {
  const buttons = document.querySelectorAll('[data-action="alcohol-scan"]');
  if (!silent) {
    buttons.forEach((button) => {
      button.disabled = true;
      button.classList.add('loading-dots');
    });
  }
  try {
    const handle = folderHandles.alcohol;
    if (!handle) {
      if (!silent) toast('Сначала выберите папку с остатками кнопкой «Выбрать папку».', 'error');
      return false;
    }
    const allowed = await ensureFolderPermission(handle, !silent);
    if (!allowed) {
      if (!silent) toast('Chrome не получил доступ к папке. Нажмите «Проверить папку» и разрешите чтение.', 'error');
      return false;
    }
    const files = await listFolderFiles(handle, ['.zip', '.xls', '.xlsx']);
    if (!files.length) {
      if (!silent) toast(`В папке «${handle.name}» нет файлов .zip, .xls или .xlsx`, 'error');
      render();
      return false;
    }
    const imported = [];
    const errors = [];
    for (const file of files) {
      try {
        const parsed = await parseAlcoholSourceBuffer(await file.arrayBuffer(), file.name, file.lastModified);
        const previous = parsed.stockKind === 'nonalcohol'
          ? state.data.alcohol.nonalcohol
          : state.data.alcohol.stock;
        if (
          previous &&
          previous.fileHash === parsed.fileHash &&
          previous.sourceFileName === parsed.sourceFileName &&
          previous.stockDate === parsed.stockDate
        ) {
          continue;
        }
        const response = await api('/api/alcohol/import', {
          method: 'POST',
          body: { stock: parsed },
        });
        state.data = response.state;
        imported.push(response.result);
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    if (imported.length) {
      state.alcoholReq += 1;
      state.alcoholQuery = '';
      state.alcoholResults = [];
      state.alcoholLoading = false;
      state.alcoholError = null;
      state.alcoholManualOpen = false;
    }
    render();
    if (silent) return imported.length > 0;
    if (errors.length) toast(`Ошибка импорта остатков: ${errors[0]}`, 'error');
    else if (imported.length) {
      const summary = imported
        .map((result) => `${result.stockKind === 'nonalcohol' ? 'безалкогольная продукция' : 'алкоголь'} — ${result.items} поз.`)
        .join(', ');
      toast(`Остатки загружены: ${summary}.`);
    } else if (state.data.alcohol.stock || state.data.alcohol.nonalcohol) toast('Новых остатков нет — загружены последние файлы.');
    else toast(`В папке «${handle.name}» пока нет подходящих файлов остатков.`, 'error');
    return imported.length > 0;
  } catch (error) {
    if (!silent) toast(error.message, 'error');
    render();
    return false;
  }
}

async function chooseFolder(kind) {
  if (typeof window.showDirectoryPicker !== 'function') {
    toast('Выбор папки работает в Chrome или Edge. Откройте приложение в них.', 'error');
    return;
  }
  let handle;
  try {
    handle = await window.showDirectoryPicker({
      id: `zakupki-${kind}`,
      mode: 'read',
      startIn: 'documents',
    });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      toast('Выбор папки отменён');
      return;
    }
    toast(`Не удалось открыть выбор папки: ${error.message}`, 'error');
    return;
  }
  folderHandles[kind] = handle;
  try {
    await saveFolderHandle(kind, handle);
  } catch {
    toast('Папка выбрана, но браузер не смог запомнить её на следующий раз.', 'error');
  }
  if (kind === 'alcohol') {
    state.alcoholReq += 1;
    state.alcoholQuery = '';
    state.alcoholResults = [];
    state.alcoholLoading = false;
    state.alcoholError = null;
    state.alcoholManualOpen = false;
    if (state.view !== 'alcohol') state.view = 'alcohol';
  }
  refreshCloudFolderLabels();
  render();
  toast(`Папка выбрана: ${handle.name}. Проверяю файлы…`);
  if (kind === 'prices') await scanFolder();
  else await scanAlcoholFolder();
}

async function setAlcoholQty(articleKey, qty, { refocus = false } = {}) {
  try {
    state.data = await api(`/api/alcohol/items/${encodeURIComponent(articleKey)}`, {
      method: 'POST',
      body: { qty },
    });
    syncAlcoholResultQty();
    render();
    if (refocus) {
      const input = $('#alcohol-search');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

async function clearAlcoholOrder() {
  if (!window.confirm('Очистить весь заказ по алкоголю?')) return;
  try {
    state.data = await api('/api/alcohol/clear', { method: 'POST' });
    syncAlcoholResultQty();
    render();
    toast('Заказ очищен');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function exportAlcohol() {
  const alcohol = state.data.alcohol;
  if (!alcohol || (!alcohol.stock && !alcohol.nonalcohol)) {
    toast('Сначала загрузите остатки склада.', 'error');
    return;
  }
  const rows = [
    ...(alcohol.draftLines || []).map((line) => ({
      qty: line.qty,
      name: line.name,
      article: line.article,
      overStock: Boolean(line.overStock),
    })),
    ...(alcohol.manualLines || []).map((line) => ({
      qty: line.qty,
      name: line.name,
      article: line.article || '',
      overStock: false,
    })),
  ];
  if (!rows.length) {
    toast('Заказ пуст — укажите количество хотя бы для одной позиции.', 'error');
    return;
  }
  const over = rows.find((row) => row.overStock);
  if (over) {
    toast(`«${over.name}»: количество больше свободного остатка. Исправьте перед выгрузкой.`, 'error');
    return;
  }
  try {
    const XLSX = window.XLSX;
    if (!XLSX) throw new Error('Библиотека Excel не загрузилась. Обновите страницу.');
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Количество', 'Наименование', 'Артикул'],
      ...rows.map((row) => [Number(row.qty), row.name, String(row.article || '')]),
    ]);
    sheet['!cols'] = [{ wch: 12 }, { wch: 100 }, { wch: 14 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Заказ');
    const output = XLSX.write(workbook, { type: 'array', bookType: 'biff8' });
    const blob = new Blob([output], { type: 'application/vnd.ms-excel' });
    const today = String(state.data.today || '').split('-');
    const fileName = `Заказ Бонвин ${today[2] || ''}.${today[1] || ''}.xls`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    const totalBottles = rows.reduce((sum, row) => sum + Number(row.qty || 0), 0);
    toast(`Файл готов: ${fileName} · ${rows.length} поз. · ${totalBottles} ед.`);
  } catch (error) {
    toast(`Не удалось сформировать Excel: ${error.message}`, 'error');
    render();
  }
}

function toggleAlcoholManual() {
  state.alcoholManualOpen = !state.alcoholManualOpen;
  render();
  if (state.alcoholManualOpen) $('#manual-name')?.focus();
}

async function addAlcoholManual() {
  const name = $('#manual-name')?.value.trim() || '';
  const article = $('#manual-article')?.value.trim() || '';
  const qty = Number($('#manual-qty')?.value);
  if (!name) {
    toast('Укажите наименование позиции', 'error');
    $('#manual-name')?.focus();
    return;
  }
  if (!Number.isInteger(qty) || qty <= 0) {
    toast('Количество должно быть целым положительным числом', 'error');
    $('#manual-qty')?.focus();
    return;
  }
  try {
    state.data = await api('/api/alcohol/manual', {
      method: 'POST',
      body: { name, article, qty },
    });
    state.alcoholManualOpen = false;
    render();
    toast(`Позиция добавлена вручную: ${name}`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function setAlcoholManualQty(id, qty) {
  try {
    state.data = await api(`/api/alcohol/manual/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: { qty },
    });
    render();
  } catch (error) {
    toast(error.message, 'error');
    render();
  }
}

async function removeAlcoholManual(id) {
  try {
    state.data = await api(`/api/alcohol/manual/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    render();
    toast('Ручная позиция убрана');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Не удалось прочитать файл ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function uploadPhotos(files) {
  let uploaded = 0;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const response = await api('/api/request/photos', {
        method: 'POST',
        body: { fileName: file.name, dataUrl },
      });
      state.data = response.state;
      uploaded += 1;
    } catch (error) {
      toast(error.message, 'error');
    }
  }
  if (uploaded) {
    render();
    toast(
      `Фото сохранено: ${uploaded}. Распознавание рукописных заявок — следующий этап; пока фото просто приложено к закупке.`,
    );
  }
}

async function removePhoto(photoId) {
  try {
    state.data = await api(`/api/request/photos/${encodeURIComponent(photoId)}`, {
      method: 'DELETE',
    });
    render();
    toast('Фото удалено');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Заполнение по фото (Gemini) ---------- */

function aiInfo() {
  let apiKey = '';
  let model = '';
  try {
    apiKey = localStorage.getItem(AI_KEY_STORAGE) || '';
    model = localStorage.getItem(AI_MODEL_STORAGE) || '';
  } catch {
    apiKey = '';
    model = '';
  }
  const server = state.data?.ai || {};
  return {
    configured: Boolean(apiKey),
    model: model || server.model || GEMINI_DEFAULT_MODEL,
    apiKey,
  };
}

function photoKindLabel(kind) {
  return kind === 'metro' ? 'МЕТРО' : 'ОВОЩИ';
}

function openPhotoDialog(kind) {
  state.photo = {
    kind: kind === 'metro' ? 'metro' : 'vegetables',
    stage: 'choose',
    error: '',
    fileName: '',
    dataUrl: '',
    base64: '',
    mimeType: 'image/jpeg',
    width: 0,
    height: 0,
    entries: [],
    notes: [],
    model: '',
    progress: '',
    replace: true,
  };
  renderPhotoDialog();
}

function closePhotoDialog() {
  state.photo = null;
  const root = $('#photo-root');
  if (root) root.innerHTML = '';
}

function photoDefaultTarget(entry, kind) {
  if (entry.confident && entry.productId) return entry.productId;
  return kind === 'metro' ? '__skip__' : '__new__';
}

function photoTargetOptions(entry) {
  const p = state.photo;
  const candidates = [];
  const seen = new Set();
  if (entry.productId) {
    candidates.push({
      productId: entry.productId,
      name: entry.matchedName || entry.productId,
      score: entry.matchScore || 0,
    });
    seen.add(entry.productId);
  }
  for (const candidate of entry.candidates || []) {
    if (!candidate || seen.has(candidate.productId)) continue;
    seen.add(candidate.productId);
    candidates.push(candidate);
  }
  let html = '';
  for (const candidate of candidates.slice(0, 4)) {
    const percent = Math.round(Number(candidate.score || 0) * 100);
    const suffix = percent < 100 ? ` · ${percent}%` : '';
    html += `<option value="${esc(candidate.productId)}" ${entry.target === candidate.productId ? 'selected' : ''}>Обновить: ${esc(candidate.name)}${suffix}</option>`;
  }
  if (p && p.kind === 'vegetables') {
    html += `<option value="__new__" ${entry.target === '__new__' ? 'selected' : ''}>＋ Новая позиция: ${esc(entry.name)}</option>`;
  }
  html += `<option value="__skip__" ${entry.target === '__skip__' ? 'selected' : ''}>Пропустить</option>`;
  return html;
}

function photoReviewRow(entry) {
  const skipped = entry.target === '__skip__';
  let confidenceChip = '';
  if (entry.confidence === 'LOW') {
    confidenceChip = '<span class="chip bad">неуверенно</span>';
  } else if (entry.confidence === 'MEDIUM') {
    confidenceChip = '<span class="chip warn">сверьте</span>';
  }
  const raw = entry.raw ? `Рукописно: «${esc(entry.raw)}»` : '';
  const meta = [raw, confidenceChip].filter(Boolean).join(' · ');
  return `
    <div class="photo-review-row ${skipped ? 'is-skipped' : ''}" data-photo-entry="${esc(entry.id)}">
      <div class="photo-review-product">
        <div class="product-name">${esc(entry.name)}</div>
        ${meta ? `<div class="photo-entry-meta">${meta}</div>` : ''}
      </div>
      <div class="photo-review-qty">
        <input class="qty-input" data-photo-qty type="number" min="0" step="any" inputmode="decimal" value="${esc(String(entry.qty))}" aria-label="Количество: ${esc(entry.name)}">
        <span class="photo-unit">${esc(entry.unit || '')}</span>
      </div>
      <select class="photo-target-select" data-photo-target aria-label="Куда занести: ${esc(entry.name)}">
        ${photoTargetOptions(entry)}
      </select>
    </div>`;
}

function renderPhotoDialog() {
  const root = $('#photo-root');
  if (!root) return;
  const p = state.photo;
  if (!p) {
    root.innerHTML = '';
    return;
  }
  const kindLabel = photoKindLabel(p.kind);
  let body = '';
  if (p.stage === 'choose') {
    const ai = aiInfo();
    body = `
      <p class="modal-note">Сфотографируйте заполненный бланк «${kindLabel}» целиком при хорошем свете. Gemini прочитает строки, где в колонке «ЗАКАЗ» вписано количество. Результат появится здесь для проверки — без вашего подтверждения заявка не изменится.</p>
      <div class="photo-setup ${ai.configured ? 'ready' : 'need'}">
        <div>${icon(ai.configured ? 'check' : 'alert')}<strong>${ai.configured ? `Распознавание готово · ${esc(ai.model)}` : 'Ключ Gemini API не настроен'}</strong></div>
        <button type="button" class="btn-link" data-action="ai-settings">${ai.configured ? 'Изменить настройки' : 'Настроить'}</button>
      </div>
      <div class="photo-choose">
        <button type="button" class="btn btn-primary" data-action="photo-pick-file">${icon('image')} Выбрать фото бланка</button>
        <p class="password-hint">JPG, PNG или WebP. Фото уменьшается в браузере и отправляется в Google Gemini только для распознавания; в облачной заявке оно не сохраняется.</p>
      </div>
      <div class="photo-tips">
        <div><strong>Что важно на фото</strong></div>
        <ul>
          <li>бланк целиком, все четыре угла в кадре;</li>
          <li>подписи читаются, нет сильных бликов и размытия;</li>
          <li>прочерки, галочки и пустые клетки игнорируются — учитываются только написанные количества.</li>
        </ul>
      </div>`;
  } else if (p.stage === 'preparing') {
    body = `
      <div class="photo-progress" role="status"><span class="photo-spinner" aria-hidden="true"></span><div><strong>Готовлю фото…</strong><div class="muted small">Уменьшаю изображение перед отправкой.</div></div></div>`;
  } else if (p.stage === 'recognizing') {
    body = `
      <div class="photo-progress" role="status"><span class="photo-spinner" aria-hidden="true"></span><div><strong id="photo-progress-text">${esc(p.progress || 'Gemini читает рукописный бланк…')}</strong><div class="muted small">Обычно это занимает 10–40 секунд. При перегрузке Gemini приложение само повторит запрос и попробует резервную модель.</div></div></div>
      ${p.dataUrl ? `<img class="photo-preview" src="${p.dataUrl}" alt="Фото бланка">` : ''}`;
  } else if (p.stage === 'review') {
    const entries = p.entries || [];
    const notes = p.notes || [];
    if (!entries.length) {
      body = `
        <div class="photo-empty">
          <strong>На фото не найдено заполненных количеств.</strong>
          <p class="modal-note">Проверьте, что снимок чёткий и бланк виден целиком. Можно выбрать другое фото или заполнить заявку вручную.</p>
          ${notes.length ? `<ul class="photo-notes-list">${notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>` : ''}
          <div class="photo-actions">
            <button type="button" class="btn btn-secondary" data-action="photo-close">Закрыть</button>
            <button type="button" class="btn btn-primary" data-action="photo-pick-file">${icon('image')} Выбрать другое фото</button>
          </div>
        </div>`;
    } else {
      const replaceLabel =
        p.kind === 'metro'
          ? 'Заменить все количества заказа МЕТРО (очистить прежние)'
          : 'Заменить все количества в «Позициях кухни» (очистить прежние)';
      body = `
        ${p.error ? `<div class="modal-message">${esc(p.error)}</div>` : ''}
        <details class="photo-original">
          <summary>Показать фото бланка крупно</summary>
          <img class="photo-preview" src="${p.dataUrl}" alt="Исходное фото бланка">
        </details>
        <div class="photo-review-top">
          <div>
            <strong>${entries.length} ${entries.length === 1 ? 'позиция' : entries.length < 5 ? 'позиции' : 'позиций'} с количеством</strong>
            <div class="muted small">${esc(p.fileName || '')}${p.model ? ` · модель ${esc(p.model)}` : ''}</div>
          </div>
          <button type="button" class="btn-link" data-action="photo-pick-file">Выбрать другое фото</button>
        </div>
        ${notes.length ? `<div class="photo-notes">${icon('alert')}<div><strong>Проверьте:</strong><ul>${notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul></div></div>` : ''}
        <div class="photo-review-hint">${icon('alert')}<div>Сверьте количества с фото: ИИ может ошибиться в рукописных цифрах. Строки со значением «Пропустить» не изменятся.${p.kind === 'vegetables' ? ' Если товар не найден в «Позициях кухни», можно выбрать «Новая позиция».' : ' Если товар не найден в списке бланка «МЕТРО», выберите «Пропустить».'}</div></div>
        <div class="photo-review-head"><span>Товар в бланке</span><span>Кол-во</span><span>Куда занести</span></div>
        <div class="photo-review-list">${entries.map(photoReviewRow).join('')}</div>
        <div class="photo-options">
          <label class="photo-replace"><input type="checkbox" id="photo-replace" data-photo-replace ${p.replace ? 'checked' : ''}> ${replaceLabel}</label>
          <p class="password-hint">Если снять галочку, распознанные количества применятся к выбранным строкам, а остальные строки останутся как есть.${p.kind === 'vegetables' ? ' Новые позиции появятся в «Позициях кухни» без цен — их можно связать с прайсами.' : ''}</p>
        </div>
        <div class="photo-actions">
          <button type="button" class="btn btn-secondary" data-action="photo-close">Отмена</button>
          <button type="button" class="btn btn-primary" data-action="photo-apply">Применить к ${p.kind === 'metro' ? 'заказу МЕТРО' : 'заявке'}</button>
        </div>`;
    }
  } else if (p.stage === 'applying') {
    body = `
      <div class="photo-progress" role="status"><span class="photo-spinner" aria-hidden="true"></span><div><strong>Сохраняю в облаке…</strong><div class="muted small">Количества записываются в заявку.</div></div></div>`;
  } else {
    const ai = aiInfo();
    body = `
      <div class="modal-message">${esc(p.error || 'Не удалось распознать фото.')}</div>
      ${p.dataUrl ? `<img class="photo-preview" src="${p.dataUrl}" alt="Фото бланка">` : ''}
      <div class="photo-actions">
        <button type="button" class="btn btn-secondary" data-action="photo-close">Закрыть</button>
        ${p.dataUrl && p.base64 && ai.configured ? `<button type="button" class="btn btn-primary" data-action="photo-retry">Повторить распознавание</button>` : ''}
        <button type="button" class="btn btn-primary" data-action="photo-pick-file">${icon('image')} Выбрать другое фото</button>
      </div>`;
  }
  root.innerHTML = `
    <div class="modal-backdrop" data-action="photo-backdrop">
      <div class="modal photo-modal" role="dialog" aria-modal="true" aria-labelledby="photo-modal-title">
        <div class="modal-head">
          <div><p class="eyebrow">Распознавание рукописного бланка</p><h2 id="photo-modal-title">Заполнить по фото · ${kindLabel}</h2></div>
          <button type="button" class="modal-close" data-action="photo-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">${body}</div>
      </div>
    </div>`;
}

function photoPickFile() {
  if (!state.photo) return;
  if (!aiInfo().configured) {
    toast('Сначала укажите ключ Gemini API в настройках распознавания.', 'error');
    openAiSettings();
    return;
  }
  const input = $('#photo-fill-input');
  if (input) {
    input.value = '';
    input.click();
  }
}

function readPhotoForRecognition(file) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) {
      reject(new Error('Выберите файл изображения: JPG, PNG или WebP.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const sourceWidth = image.naturalWidth || image.width;
        const sourceHeight = image.naturalHeight || image.height;
        const maxSide = 1800;
        const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Браузер не смог подготовить фото');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        let quality = 0.86;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        if (dataUrl.length > 5_000_000) {
          quality = 0.72;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        if (dataUrl.length > 7_000_000) {
          throw new Error('Фото слишком большое. Выберите снимок поменьше.');
        }
        resolve({
          dataUrl,
          base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
          mimeType: 'image/jpeg',
          fileName: file.name || 'photo.jpg',
          width,
          height,
        });
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Не удалось открыть фото. Попробуйте JPG или PNG.'));
    };
    image.src = url;
  });
}

async function handlePhotoFile(file) {
  const p = state.photo;
  if (!p || !file) return;
  p.stage = 'preparing';
  p.error = '';
  p.progress = '';
  p.entries = [];
  p.notes = [];
  p.dataUrl = '';
  p.base64 = '';
  renderPhotoDialog();
  let prepared;
  try {
    prepared = await readPhotoForRecognition(file);
  } catch (error) {
    if (state.photo !== p) return;
    p.stage = 'error';
    p.error = error.message;
    renderPhotoDialog();
    return;
  }
  if (state.photo !== p) return;
  p.dataUrl = prepared.dataUrl;
  p.base64 = prepared.base64;
  p.mimeType = prepared.mimeType;
  p.fileName = prepared.fileName;
  p.width = prepared.width;
  p.height = prepared.height;
  if (!aiInfo().configured) {
    p.stage = 'error';
    p.error = 'Ключ Gemini API не настроен. Нажмите «Распознавание фото» в левом меню, укажите ключ, затем нажмите «Повторить распознавание».';
    renderPhotoDialog();
    return;
  }
  await recognizePreparedPhoto();
}

async function requestGeminiPhotoRecognition(p) {
  const ai = aiInfo();
  if (!ai.configured || !ai.apiKey) {
    throw new Error('Ключ Gemini API не настроен. Откройте «Распознавание фото» в левом меню и укажите ключ.');
  }
  const metroNames = (state.data?.metro?.items || []).map((item) => item.name);
  const vegetableHints = state.data?.photoHints || (state.data?.catalog || []).map((product) => product.name);
  const prompt = buildPhotoPrompt(p.kind, metroNames, vegetableHints);
  const models = geminiModelCandidates(ai.model || GEMINI_DEFAULT_MODEL);
  const requestBody = JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ inline_data: { mime_type: p.mimeType, data: p.base64 } }, { text: prompt }],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: PHOTO_RESPONSE_SCHEMA,
        },
  });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const reportProgress = (message) => {
    p.progress = message;
    const text = document.querySelector('#photo-progress-text');
    if (text) text.textContent = message;
  };
  let lastStatus = null;
  for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
    const model = models[modelIndex];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (modelIndex > 0) reportProgress('Основная модель занята — пробую резервную…');
      else if (attempt > 0) reportProgress('Gemini перегружен — повторяю запрос…');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ai.apiKey },
          body: requestBody,
          cache: 'no-store',
        });
      } catch {
        if (attempt === 0) {
          await pause(700);
          continue;
        }
        if (modelIndex < models.length - 1) break;
        throw new Error('Нет связи с Gemini API. Проверьте интернет и попробуйте ещё раз.');
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (response.ok) {
        const text = extractGeminiText(data);
        const parsed = parseGeminiAnswer(text);
        const normalized = await api('/api/photo/parse', {
          method: 'POST',
          body: { kind: p.kind, parsed, fileName: p.fileName, model },
        });
        return normalized.result || {};
      }
      const message = data && data.error ? String(data.error.message || '') : '';
      if (isTransientGeminiStatus(response.status)) {
        lastStatus = response.status;
        if (attempt === 0) {
          await pause(1200);
          continue;
        }
        break;
      }
      throw new Error(geminiErrorMessage(response.status, message, model));
    }
  }
  if (lastStatus === 429) {
    throw new Error('Превышен лимит Gemini API. Подождите минуту и повторите распознавание.');
  }
  if (lastStatus === 503) {
    throw new Error('Gemini API сейчас перегружен (503). Запрос автоматически повторён, и резервная модель тоже не ответила. Попробуйте ещё раз через 20–30 секунд.');
  }
  throw new Error(`Gemini API временно недоступен${lastStatus ? ` (${lastStatus})` : ''}. Запрос автоматически повторён, но сервис не ответил. Попробуйте ещё раз через 20–30 секунд.`);
}

async function recognizePreparedPhoto() {
  const p = state.photo;
  if (!p || !p.base64) return;
  p.stage = 'recognizing';
  p.error = '';
  p.progress = '';
  renderPhotoDialog();
  try {
    const result = await requestGeminiPhotoRecognition(p);
    if (state.photo !== p) return;
    p.entries = (result.entries || []).map((entry) => ({
      ...entry,
      target: photoDefaultTarget(entry, p.kind),
    }));
    p.notes = result.notes || [];
    p.model = result.model || '';
    p.base64 = '';
    p.stage = 'review';
    renderPhotoDialog();
  } catch (error) {
    if (state.photo !== p) return;
    p.stage = 'error';
    p.error = error.message || 'Не удалось распознать фото';
    renderPhotoDialog();
  }
}

async function applyPhotoReview() {
  const p = state.photo;
  if (!p || p.stage !== 'review') return;
  const rows = [...document.querySelectorAll('#photo-root [data-photo-entry]')];
  const entries = [];
  for (const row of rows) {
    const entry = p.entries.find((candidate) => candidate.id === row.dataset.photoEntry);
    if (!entry) continue;
    const target = row.querySelector('[data-photo-target]').value;
    if (target === '__skip__') {
      entries.push({ target: 'skip' });
      continue;
    }
    const qtyText = row.querySelector('[data-photo-qty]').value.trim().replace(',', '.');
    const qty = Number(qtyText);
    if (!qtyText || !Number.isFinite(qty) || qty <= 0 || qty > 100000) {
      toast(`Проверьте количество в строке «${entry.name}»: нужно число больше нуля.`, 'error');
      row.querySelector('[data-photo-qty]')?.focus();
      return;
    }
    if (target === '__new__') {
      entries.push({ target: 'new', name: entry.name, unit: entry.unit, raw: entry.raw, qty });
    } else {
      entries.push({ target: 'product', productId: target, qty });
    }
  }
  p.replace = Boolean($('#photo-replace')?.checked);
  p.stage = 'applying';
  p.error = '';
  renderPhotoDialog();
  try {
    const response = await api('/api/photo/apply', {
      method: 'POST',
      body: { kind: p.kind, replace: p.replace, entries },
    });
    if (state.photo !== p) return;
    state.data = response.state;
    const result = response.result || {};
    closePhotoDialog();
    render();
    const parts = [`Заполнено по фото: ${result.applied || 0} поз.`];
    if (result.created) parts.push(`новых позиций: ${result.created}`);
    if (result.skipped) parts.push(`пропущено: ${result.skipped}`);
    toast(`${parts.join(', ')}.`);
    if (Array.isArray(result.warnings) && result.warnings.length) {
      toast(`${parts.join(', ')}. ${result.warnings.join(' ')}`, 'error');
    }
  } catch (error) {
    if (state.photo !== p) return;
    p.stage = 'review';
    p.error = error.message || 'Не удалось применить распознанные количества';
    renderPhotoDialog();
  }
}

/* ---------- Настройки распознавания Gemini ---------- */

function openAiSettings() {
  const ai = aiInfo();
  state.aiModal = { open: true };
  const root = $('#ai-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop ai-backdrop" data-action="ai-backdrop">
      <div class="modal password-modal" role="dialog" aria-modal="true" aria-labelledby="ai-dialog-title">
        <div class="modal-head">
          <div><p class="eyebrow">Настройки распознавания</p><h2 id="ai-dialog-title">Распознавание фото</h2></div>
          <button type="button" class="modal-close" data-action="ai-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">
          <p class="modal-note">Рукописные количества с фото читает Google Gemini API. Ключ хранится только в этом браузере (localStorage) и отправляется напрямую в Google при распознавании. В репозиторий и на сервер «Закупок» он не попадает; на другом устройстве ключ нужно указать отдельно.</p>
          <form id="ai-form" novalidate>
            <label class="password-field">Ключ Gemini API
              <input id="ai-key" type="password" autocomplete="off" placeholder="${ai.configured ? 'Ключ сохранён в этом браузере — введите новый, чтобы заменить' : 'AIza…'}" ${ai.configured ? '' : 'required'}>
            </label>
            <p class="password-hint">Получить ключ: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio → Get API key</a>. У Gemini API есть бесплатный лимит.</p>
            <label class="password-field">Модель
              <input id="ai-model" type="text" value="${esc(ai.model || GEMINI_DEFAULT_MODEL)}" spellcheck="false" autocomplete="off">
            </label>
            <p class="password-hint">Обычно менять не нужно. Если Google переименует модель, укажите актуальную.</p>
            <div id="ai-error" class="password-error" hidden></div>
            <div class="password-actions">
              ${ai.configured ? '<button type="button" class="btn-link ai-forget" data-action="ai-forget">Убрать сохранённый ключ</button>' : ''}
              <span class="toolbar-spacer"></span>
              <button type="button" class="btn btn-secondary" data-action="ai-close">Отмена</button>
              <button type="submit" class="btn btn-primary" id="ai-save">Проверить и сохранить</button>
            </div>
          </form>
        </div>
      </div>
    </div>`;
  const form = $('#ai-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveAiSettings();
  });
  $('#ai-key')?.focus();
}

function closeAiSettings() {
  state.aiModal = null;
  const root = $('#ai-root');
  if (root) root.innerHTML = '';
}

async function checkGeminiSettings(apiKey, model) {
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
      { method: 'GET', headers: { 'x-goog-api-key': apiKey }, cache: 'no-store' },
    );
  } catch {
    throw new Error('Нет связи с Gemini API. Проверьте интернет и попробуйте ещё раз.');
  }
  if (response.ok) return;
  let message = '';
  try {
    const data = await response.json();
    message = String(data?.error?.message || '');
  } catch {
    message = '';
  }
  throw new Error(geminiErrorMessage(response.status, message, model));
}

async function saveAiSettings() {
  const errorElement = $('#ai-error');
  const saveButton = $('#ai-save');
  const showError = (message) => {
    if (!errorElement) return;
    errorElement.textContent = message;
    errorElement.hidden = false;
  };
  if (!errorElement || !saveButton) return;
  errorElement.hidden = true;
  const ai = aiInfo();
  const apiKey = $('#ai-key').value.trim();
  const model = $('#ai-model').value.trim();
  if (!apiKey && !ai.configured) return showError('Введите ключ Gemini API.');
  if (!model) return showError('Укажите модель.');
  const keyToCheck = apiKey || ai.apiKey;
  saveButton.disabled = true;
  saveButton.textContent = 'Проверяю ключ…';
  try {
    await checkGeminiSettings(keyToCheck, model);
    localStorage.setItem(AI_KEY_STORAGE, keyToCheck);
    localStorage.setItem(AI_MODEL_STORAGE, model);
    closeAiSettings();
    toast(apiKey ? 'Ключ Gemini API проверен и сохранён в этом браузере.' : 'Модель распознавания сохранена.');
    if (state.photo) renderPhotoDialog();
  } catch (error) {
    showError(error.message || 'Не удалось сохранить настройки');
    saveButton.disabled = false;
    saveButton.textContent = 'Проверить и сохранить';
  }
}

async function forgetAiKey() {
  if (!window.confirm('Удалить сохранённый ключ Gemini API с этого устройства? Распознавание фото перестанет работать.')) return;
  try {
    localStorage.removeItem(AI_KEY_STORAGE);
    localStorage.removeItem(AI_MODEL_STORAGE);
    closeAiSettings();
    toast('Ключ Gemini API удалён с этого устройства.');
    if (state.photo) renderPhotoDialog();
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Перенос из «Заказника» в заказ «Бонвин» ---------- */

function ztransferCandidate(entry, articleKey) {
  return (entry.candidates || []).find((candidate) => candidate.articleKey === articleKey) || null;
}

function ztransferTargetOptions(entry) {
  let html = '';
  for (const candidate of entry.candidates || []) {
    const scoreLabel =
      candidate.method === 'article'
        ? 'артикул совпал'
        : candidate.score >= 0.5
          ? `${Math.round(Number(candidate.score) * 100)}%`
          : '';
    let label = `В остатках: ${candidate.name} · свободно ${candidate.stock}`;
    if (candidate.inDraftQty) label += ` · уже в заказе ${candidate.inDraftQty}`;
    if (scoreLabel) label += ` · ${scoreLabel}`;
    html += `<option value="${esc(candidate.articleKey)}" ${entry.target === candidate.articleKey ? 'selected' : ''}>${esc(label)}</option>`;
  }
  html += `<option value="__manual__" ${entry.target === '__manual__' ? 'selected' : ''}>Вручную: ${esc(entry.name)}${entry.article ? ` · арт. ${esc(entry.article)}` : ''}</option>`;
  html += `<option value="__skip__" ${entry.target === '__skip__' ? 'selected' : ''}>Пропустить</option>`;
  return html;
}

function ztransferRow(entry) {
  const skipped = entry.target === '__skip__';
  const sourceQty = Number(entry.sourceQty ?? entry.qty) || 0;
  const selectedCandidate =
    entry.target !== '__manual__' && entry.target !== '__skip__'
      ? ztransferCandidate(entry, entry.target)
      : null;
  const typeChip = entry.confident
    ? `<span class="chip ok">${entry.matchMethod === 'article' ? 'по артикулу' : 'по названию'}</span>`
    : '<span class="chip warn">проверьте</span>';
  const metaParts = [`<span>В «Заказнике»: ${sourceQty} бут.</span>`];
  if (entry.article) metaParts.push(`<span>арт. ${esc(entry.article)}</span>`);
  if (entry.category) metaParts.push(`<span>${esc(entry.category)}</span>`);
  let stockNote = '';
  if (selectedCandidate) {
    const requested = Number(entry.qty) || 0;
    if (requested > selectedCandidate.stock) {
      stockNote = `<div class="zt-stock-warning">Свободно только ${selectedCandidate.stock} — уменьшите количество.</div>`;
    } else if (sourceQty > requested) {
      stockNote = `<div class="zt-stock-warning zt-stock-capped">В «Заказнике» ${sourceQty} — свободно ${selectedCandidate.stock}; подставлено ${requested}.</div>`;
    }
  }
  return `
    <div class="photo-review-row ${skipped ? 'is-skipped' : ''}" data-ztransfer-row="${esc(entry.id)}">
      <div class="photo-review-product">
        <div class="zt-tags"><span class="chip neutral">${esc(entry.company || '—')}</span>${typeChip}</div>
        <div class="product-name">${esc(entry.name)}</div>
        <div class="photo-entry-meta">${metaParts.join('')}</div>
        ${stockNote}
      </div>
      <div class="photo-review-qty">
        <input class="qty-input" data-ztransfer-qty type="number" min="1" step="1" inputmode="numeric" value="${esc(String(entry.qty))}" aria-label="Количество: ${esc(entry.name)}">
        <span class="photo-unit">бут.</span>
      </div>
      <select class="photo-target-select" data-ztransfer-target aria-label="Куда перенести: ${esc(entry.name)}">
        ${ztransferTargetOptions(entry)}
      </select>
    </div>`;
}

function renderZakaznikTransferDialog() {
  const root = $('#zakaznik-transfer-root');
  if (!root) return;
  const t = state.zakaznikTransfer;
  if (!t) {
    root.innerHTML = '';
    return;
  }
  let body = '';
  if (t.stage === 'loading') {
    body = `
      <div class="photo-progress" role="status"><span class="photo-spinner" aria-hidden="true"></span><div><strong>Подбираю позиции в остатках «Бонвин»…</strong><div class="muted small">Проверяю артикулы и названия выбранных позиций «Заказника».</div></div></div>`;
  } else if (t.stage === 'error') {
    body = `
      <div class="modal-message">${esc(t.error || 'Не удалось подготовить перенос.')}</div>
      <div class="photo-actions">
        <button type="button" class="btn btn-secondary" data-action="ztransfer-close">Закрыть</button>
        <button type="button" class="btn btn-primary" data-action="ztransfer-retry">Повторить</button>
      </div>`;
  } else if (t.stage === 'review') {
    const entries = t.entries || [];
    const result = t.result || { summary: {}, existing: {} };
    const summary = result.summary || {};
    const existing = result.existing || {};
    const byCompany = new Map();
    for (const entry of entries) {
      const name = entry.company || '—';
      byCompany.set(name, (byCompany.get(name) || 0) + 1);
    }
    const companyText = [...byCompany.entries()].map(([name, count]) => `${name}: ${count}`).join(' · ');
    const activeCount = entries.filter((entry) => entry.target !== '__skip__').length;
    const hasExisting = Number(existing.positions) > 0;
    const replaceLabel = hasExisting
      ? `Заменить текущий заказ «Бонвин» (очистить ${existing.positions} поз. · ${existing.bottles} бут.)`
      : 'Заменить текущий заказ «Бонвин» (он сейчас пуст)';
    body = `
      ${t.error ? `<div class="modal-message">${esc(t.error)}</div>` : ''}
      <p class="modal-note">В «Заказнике» выбрано <strong>${summary.selectedCount || entries.length} поз. · ${summary.totalBottles || 0} бут.</strong>${companyText ? ` (${esc(companyText)})` : ''}. Уверенно сопоставлено с остатками: <strong>${summary.confidentCount || 0}</strong>, требуют выбора: <strong>${summary.manualCount || 0}</strong>.</p>
      <div class="photo-review-hint">${icon('alert')}<div>Проверьте сопоставление. Где совпал артикул или название — позиция уже выбрана из остатков; в колонке «Куда перенести» можно выбрать другой вариант. Где совпадения нет, по умолчанию будет добавлена ручная строка с названием и артикулом из «Заказника» — так она тоже попадёт в Excel. Ненужные строки выберите «Пропустить».</div></div>
      <div class="photo-review-head transfer-review-head"><span>Товар из «Заказника»</span><span>Кол-во</span><span>Куда перенести</span></div>
      <div class="photo-review-list transfer-list">${entries.map(ztransferRow).join('')}</div>
      <div class="photo-options">
        <label class="photo-replace"><input type="checkbox" id="ztransfer-replace" data-ztransfer-replace ${t.replace ? 'checked' : ''}> ${esc(replaceLabel)}</label>
        <p class="password-hint">Если снять галочку, позиции добавятся к текущему заказу «Бонвин», а количество в уже существующих строках заменится на указанное здесь. Ручные строки «Заказника» попадут в тот же Excel для письма.</p>
      </div>
      <div class="photo-actions">
        <button type="button" class="btn btn-secondary" data-action="ztransfer-close">Отмена</button>
        <button type="button" class="btn btn-primary" data-action="ztransfer-apply" ${activeCount ? '' : 'disabled'}>Перенести в заказ «Бонвин»</button>
      </div>`;
  } else if (t.stage === 'applying') {
    body = `
      <div class="photo-progress" role="status"><span class="photo-spinner" aria-hidden="true"></span><div><strong>Переношу в заказ «Бонвин»…</strong><div class="muted small">Позиции и ручные строки сохраняются в облаке.</div></div></div>`;
  }
  root.innerHTML = `
    <div class="modal-backdrop" data-action="ztransfer-backdrop">
      <div class="modal photo-modal transfer-modal" role="dialog" aria-modal="true" aria-labelledby="ztransfer-title">
        <div class="modal-head">
          <div><p class="eyebrow">Из «Заказника» в остатки «Бонвин»</p><h2 id="ztransfer-title">Перенос в заказ «Бонвин»</h2></div>
          <button type="button" class="modal-close" data-action="ztransfer-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">${body}</div>
      </div>
    </div>`;
}

async function openZakaznikTransfer() {
  state.zakaznikTransfer = { stage: 'loading', error: '', result: null, entries: [], replace: true };
  renderZakaznikTransferDialog();
  try {
    const response = await api('/api/zakaznik/to-alcohol/preview', { method: 'POST', body: {} });
    const t = state.zakaznikTransfer;
    if (!t) return;
    const result = response.result || {};
    t.result = result;
    t.entries = (result.items || []).map((item) => {
      let target = item.confident && item.suggestedArticleKey ? item.suggestedArticleKey : '__manual__';
      let qty = item.qty;
      if (target !== '__manual__') {
        const candidate = ztransferCandidate(item, target);
        if (candidate && qty > candidate.stock) qty = candidate.stock;
      }
      return { ...item, sourceQty: item.qty, target, qty };
    });
    t.stage = 'review';
    renderZakaznikTransferDialog();
  } catch (error) {
    const t = state.zakaznikTransfer;
    if (!t) return;
    t.stage = 'error';
    t.error = error.message || 'Не удалось подготовить перенос в заказ «Бонвин».';
    renderZakaznikTransferDialog();
  }
}

function closeZakaznikTransferDialog() {
  state.zakaznikTransfer = null;
  const root = $('#zakaznik-transfer-root');
  if (root) root.innerHTML = '';
}

async function applyZakaznikTransfer() {
  const t = state.zakaznikTransfer;
  if (!t || t.stage !== 'review') return;
  const rows = [...document.querySelectorAll('#zakaznik-transfer-root [data-ztransfer-row]')];
  const entries = [];
  for (const row of rows) {
    const entry = t.entries.find((candidate) => candidate.id === row.dataset.ztransferRow);
    if (!entry) continue;
    const target = row.querySelector('[data-ztransfer-target]').value;
    if (target === '__skip__') {
      entries.push({ target: 'skip' });
      continue;
    }
    const qtyText = row.querySelector('[data-ztransfer-qty]').value.trim().replace(',', '.');
    const qty = Number(qtyText);
    if (!qtyText || !Number.isInteger(qty) || qty <= 0) {
      toast(`Проверьте количество в строке «${entry.name}»: нужно целое число больше нуля.`, 'error');
      row.querySelector('[data-ztransfer-qty]')?.focus();
      return;
    }
    if (target === '__manual__') {
      entries.push({ target: 'manual', name: entry.name, article: entry.article || '', qty });
      continue;
    }
    const candidate = ztransferCandidate(entry, target);
    if (!candidate) {
      toast(`Не найдена позиция остатков для «${entry.name}».`, 'error');
      return;
    }
    if (qty > candidate.stock) {
      toast(`«${candidate.name}»: свободно только ${candidate.stock} шт. — уменьшите количество.`, 'error');
      row.querySelector('[data-ztransfer-qty]')?.focus();
      return;
    }
    entries.push({ target: 'stock', articleKey: target, qty });
  }
  if (!entries.some((entry) => entry.target !== 'skip')) {
    toast('Нет строк для переноса в заказ «Бонвин».', 'error');
    return;
  }
  t.replace = Boolean($('#ztransfer-replace')?.checked);
  t.stage = 'applying';
  t.error = '';
  renderZakaznikTransferDialog();
  try {
    const response = await api('/api/zakaznik/to-alcohol/apply', {
      method: 'POST',
      body: { replace: t.replace, entries },
    });
    if (state.zakaznikTransfer !== t) return;
    state.data = response.state;
    state.zakaznikTransfer = null;
    const root = $('#zakaznik-transfer-root');
    if (root) root.innerHTML = '';
    state.view = 'alcohol';
    state.alcoholMode = 'stock';
    render();
    const result = response.result || {};
    const message = `В заказ «Бонвин» перенесено: ${result.applied || 0} поз. · ${result.bottles || 0} бут.${result.skipped ? ` Пропущено: ${result.skipped}.` : ''}`;
    toast(message);
    if (Array.isArray(result.warnings) && result.warnings.length) {
      toast(`${message} ${result.warnings.join(' ')}`, 'error');
    }
  } catch (error) {
    if (state.zakaznikTransfer !== t) return;
    t.stage = 'review';
    t.error = error.message || 'Не удалось перенести позиции в заказ «Бонвин».';
    renderZakaznikTransferDialog();
  }
}

async function copyPriceFolder() {
  const isAlcohol = state.view === 'alcohol';
  const folder = isAlcohol ? state.data.alcoholFolder : state.data.priceFolder;
  try {
    await navigator.clipboard.writeText(folder);
    toast(`Путь к папке ${isAlcohol ? 'остатков' : 'прайсов'} скопирован`);
  } catch {
    toast(`Папка: ${folder}`);
  }
}

/* ---------- События ---------- */

document.addEventListener('click', async (event) => {
  const navButton = event.target.closest('[data-nav]');
  if (navButton) {
    state.view = navButton.dataset.nav;
    render();
    if (state.view === 'prices' && !state.priceQuery.trim()) renderPriceResults(null);
    return;
  }
  const filterButton = event.target.closest('[data-filter]');
  if (filterButton) {
    state.filter = filterButton.dataset.filter;
    render();
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (!actionButton) return;
  const action = actionButton.dataset.action;
  if (action === 'mobile-more') {
    openMobileMenu();
    return undefined;
  }
  if (action === 'mobile-menu-close') {
    closeMobileMenu();
    return undefined;
  }
  if (action === 'mobile-menu-backdrop') {
    if (event.target === actionButton) closeMobileMenu();
    return undefined;
  }
  if (action === 'mobile-menu-help') {
    closeMobileMenu();
    return startTour();
  }
  if (action === 'mobile-menu-ai') {
    closeMobileMenu();
    openAiSettings();
    return undefined;
  }
  if (action === 'mobile-menu-password') {
    closeMobileMenu();
    showPasswordDialog();
    return undefined;
  }
  if (action === 'help') return startTour();
  if (action === 'tour-close') {
    closeTour();
    return undefined;
  }
  if (action === 'tour-prev') {
    goToTourStep(-1);
    return undefined;
  }
  if (action === 'tour-next') {
    if (!state.tour) return undefined;
    if (state.tour.index >= state.tour.steps.length - 1) closeTour();
    else goToTourStep(1);
    return undefined;
  }
  if (action === 'backdrop') {
    if (event.target === actionButton) closeModal();
    return;
  }
  if (action === 'close-modal') return closeModal();
  if (action === 'change-password') {
    showPasswordDialog();
    return undefined;
  }
  if (action === 'password-close') {
    closePasswordDialog();
    return undefined;
  }
  if (action === 'password-backdrop') {
    if (event.target === actionButton) closePasswordDialog();
    return undefined;
  }
  if (action === 'supplier-order-text') {
    showSupplierOrderText(actionButton.dataset.supplierId);
    return undefined;
  }
  if (action === 'order-text-close') {
    closeSupplierOrderText();
    return undefined;
  }
  if (action === 'order-text-backdrop') {
    if (event.target === actionButton) closeSupplierOrderText();
    return undefined;
  }
  if (action === 'order-text-copy') {
    return copySupplierOrderText(actionButton.dataset.supplierId);
  }
  if (action === 'order-text-download') {
    return downloadSupplierOrderText(actionButton.dataset.supplierId);
  }
  if (action === 'photo-fill') {
    openPhotoDialog(actionButton.dataset.kind === 'metro' ? 'metro' : 'vegetables');
    return undefined;
  }
  if (action === 'photo-close' || action === 'photo-cancel') {
    closePhotoDialog();
    return undefined;
  }
  if (action === 'photo-backdrop') {
    if (event.target === actionButton) closePhotoDialog();
    return undefined;
  }
  if (action === 'photo-pick-file') {
    photoPickFile();
    return undefined;
  }
  if (action === 'photo-retry') {
    return recognizePreparedPhoto();
  }
  if (action === 'photo-apply') {
    return applyPhotoReview();
  }
  if (action === 'ai-settings') {
    openAiSettings();
    return undefined;
  }
  if (action === 'ai-close') {
    closeAiSettings();
    return undefined;
  }
  if (action === 'ai-backdrop') {
    if (event.target === actionButton) closeAiSettings();
    return undefined;
  }
  if (action === 'ai-forget') {
    return forgetAiKey();
  }
  if (action === 'metro-clear') {
    return clearMetroOrder();
  }
  if (action === 'metro-only-filled') {
    state.metroOnlyFilled = !state.metroOnlyFilled;
    render();
    return undefined;
  }
  if (action === 'photo') return $('#photo-input').click();
  if (action === 'pick-folder') return chooseFolder(actionButton.dataset.kind);
  if (action === 'scan') return scanFolder();
  if (action === 'alcohol-scan') return scanAlcoholFolder();
  if (action === 'suggest') return suggestAllocation();
  if (action === 'clear-request-qty') return clearRequestQuantities();
  if (action === 'delete-price') return deletePriceSnapshot(actionButton.dataset.supplierId, actionButton);
  if (action === 'undo-suggest') return undoAllocation();
  if (action === 'allocation-report') {
    openAllocationReport();
    return undefined;
  }
  if (action === 'allocation-report-close') {
    closeAllocationReport();
    return undefined;
  }
  if (action === 'allocation-report-backdrop') {
    if (event.target === actionButton) closeAllocationReport();
    return undefined;
  }
  if (action === 'edit-price') {
    openPriceEdit(actionButton.dataset.productId);
    return undefined;
  }
  if (action === 'price-edit-save') return savePriceEdit(actionButton);
  if (action === 'price-edit-close') {
    closePriceEdit();
    return undefined;
  }
  if (action === 'price-edit-backdrop') {
    if (event.target === actionButton) closePriceEdit();
    return undefined;
  }
  if (action === 'price-edit-reset') {
    const modal = actionButton.closest('.price-edit-modal');
    if (modal) return resetPriceOverride(modal.dataset.productId, modal.dataset.supplierId, actionButton);
    return undefined;
  }
  if (action === 'reset-price') return resetPriceOverride(actionButton.dataset.productId, null, actionButton);
  if (action === 'autolink') return runAutoLink();
  if (action === 'remove-product') return removeProductFromRequest(actionButton.dataset.productId);
  if (action === 'add-offer-to-request') {
    return addOfferToRequest(actionButton.dataset.supplierId, actionButton.dataset.key);
  }
  if (action === 'search-in-prices') return searchInPricesFromRequest();
  if (action === 'alcohol-add') {
    const key = actionButton.dataset.articleKey;
    const item = state.alcoholResults.find((entry) => entry.articleKey === key);
    if (item) return setAlcoholQty(key, item.qty + 1, { refocus: true });
    return undefined;
  }
  if (action === 'alcohol-remove') {
    return setAlcoholQty(actionButton.dataset.articleKey, 0);
  }
  if (action === 'alcohol-clear') return clearAlcoholOrder();
  if (action === 'alcohol-export') return exportAlcohol();
  if (action === 'alcohol-manual-toggle') return toggleAlcoholManual();
  if (action === 'alcohol-manual-add') return addAlcoholManual();
  if (action === 'alcohol-manual-remove') {
    return removeAlcoholManual(actionButton.dataset.manualId);
  }
  if (action === 'alcohol-mode') {
    state.alcoholMode = actionButton.dataset.mode === 'zakaznik' ? 'zakaznik' : 'stock';
    state.alcoholManualOpen = false;
    render();
    return undefined;
  }
  if (action === 'zakaznik-company') {
    state.zakaznikCompany = actionButton.dataset.company;
    state.zakaznikSearch = '';
    state.zakaznikOnlyFilled = false;
    render();
    return undefined;
  }
  if (action === 'zakaznik-toggle-filled') {
    state.zakaznikOnlyFilled = !state.zakaznikOnlyFilled;
    render();
    return undefined;
  }
  if (action === 'zakaznik-screenshot') return downloadZakaznikScreenshot();
  if (action === 'zakaznik-sync') return syncZakaznik();
  if (action === 'zakaznik-scan') return scanZakaznik();
  if (action === 'zakaznik-clear') return clearZakaznikCompany(state.zakaznikCompany);
  if (action === 'zakaznik-to-alcohol') return openZakaznikTransfer();
  if (action === 'ztransfer-close') {
    closeZakaznikTransferDialog();
    return undefined;
  }
  if (action === 'ztransfer-backdrop') {
    if (event.target === actionButton) closeZakaznikTransferDialog();
    return undefined;
  }
  if (action === 'ztransfer-apply') return applyZakaznikTransfer();
  if (action === 'ztransfer-retry') return openZakaznikTransfer();
  if (action === 'remove-photo') return removePhoto(actionButton.dataset.photoId);
  if (action === 'copy-path') return copyPriceFolder();
  if (action === 'match') return openMatch(actionButton.dataset.productId);
  if (action === 'link-offer' && state.modal) {
    const supplierId = actionButton.dataset.supplierId;
    const key = actionButton.dataset.key;
    const product = state.data.catalog.find((entry) => entry.id === state.modal.productId);
    const result = state.modal.results.find(
      (entry) => entry.supplierId === supplierId && entry.offer.key === key,
    );
    let factor;
    if (product?.unit && result && result.offer.unit && result.offer.unit !== product.unit) {
      const input = actionButton.closest('.link-row')?.querySelector('[data-unit-factor]');
      const raw = String(input?.value || '').trim().replace(',', '.');
      factor = Number(raw);
      if (!raw || !Number.isFinite(factor) || factor <= 0) {
        toast(`Укажите, сколько «${product.unit}» в одном «${result.offer.unit}».`, 'error');
        input?.focus();
        return undefined;
      }
    }
    return linkOffer(state.modal.productId, supplierId, key, factor);
  }
  if (action === 'unlink' && state.modal) {
    return unlinkOffer(state.modal.productId, actionButton.dataset.supplierId);
  }
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-ztransfer-target]')) {
    const row = event.target.closest('[data-ztransfer-row]');
    const t = state.zakaznikTransfer;
    if (row && t && t.stage === 'review') {
      const entry = t.entries.find((candidate) => candidate.id === row.dataset.ztransferRow);
      if (entry) {
        const qtyInput = row.querySelector('[data-ztransfer-qty]');
        if (qtyInput) entry.qty = qtyInput.value;
        entry.target = event.target.value;
      }
      renderZakaznikTransferDialog();
    }
    return;
  }
  if (event.target.matches('[data-ztransfer-replace]')) {
    if (state.zakaznikTransfer) state.zakaznikTransfer.replace = event.target.checked;
    return;
  }
  if (event.target.matches('[data-photo-target]')) {
    const row = event.target.closest('[data-photo-entry]');
    if (row && state.photo) {
      const entry = state.photo.entries.find((candidate) => candidate.id === row.dataset.photoEntry);
      if (entry) entry.target = event.target.value;
      row.classList.toggle('is-skipped', event.target.value === '__skip__');
    }
    return;
  }
  if (event.target.matches('[data-photo-replace]')) {
    if (state.photo) state.photo.replace = event.target.checked;
    return;
  }
  if (event.target.matches('[data-metro-qty]')) {
    const row = event.target.closest('[data-metro-row]');
    if (!row) return;
    const normalized = event.target.value.trim().replace(',', '.');
    const qty = normalized === '' ? 0 : Number(normalized);
    if (!Number.isFinite(qty) || qty < 0) {
      toast('Количество должно быть неотрицательным числом', 'error');
      render();
      return;
    }
    return updateMetroItem(row.dataset.metroRow, qty);
  }
  if (event.target.matches('[data-qty-input]')) {
    const row = event.target.closest('[data-product-id]');
    if (!row) return;
    const normalized = event.target.value.trim().replace(',', '.');
    const qty = normalized === '' ? 0 : Number(normalized);
    if (!Number.isFinite(qty) || qty < 0) {
      toast('Количество должно быть неотрицательным числом', 'error');
      render();
      return;
    }
    const patch = { qty };
    const separateToggle = row.querySelector('[data-separate-invoice]');
    if (separateToggle?.checked) {
      const separateInput = row.querySelector('[data-separate-qty]');
      const separateRaw = separateInput ? separateInput.value.trim().replace(',', '.') : row.dataset.qty;
      const separateValue = separateRaw === '' ? 0 : Number(separateRaw);
      if (Number.isFinite(separateValue) && separateValue >= 0) {
        patch.separateQty = Math.min(separateValue, qty);
      }
    }
    row.dataset.qty = String(qty);
    return updateItem(row.dataset.productId, patch);
  }
  if (event.target.matches('[data-separate-invoice]')) {
    const row = event.target.closest('[data-product-id]');
    if (!row) return;
    const qty = Number(row.dataset.qty) || 0;
    if (event.target.checked && qty <= 0) {
      event.target.checked = false;
      toast('Сначала укажите количество товара.', 'error');
      return;
    }
    return updateItem(row.dataset.productId, { separateQty: event.target.checked ? qty : 0 });
  }
  if (event.target.matches('[data-separate-qty]')) {
    const row = event.target.closest('[data-product-id]');
    if (!row) return;
    const normalized = event.target.value.trim().replace(',', '.');
    const separateQty = normalized === '' ? 0 : Number(normalized);
    const qty = Number(row.dataset.qty) || 0;
    if (!Number.isFinite(separateQty) || separateQty < 0 || separateQty > qty + 1e-9) {
      toast(`Количество в отдельной накладной — от 0 до ${qtyFormat.format(qty)}.`, 'error');
      render();
      return;
    }
    return updateItem(row.dataset.productId, { separateQty });
  }
  if (event.target.matches('[data-supplier-select]')) {
    const row = event.target.closest('[data-product-id]');
    if (!row) return;
    return updateItem(row.dataset.productId, { supplierId: event.target.value });
  }
  if (event.target.matches('[data-alcohol-qty]')) {
    const row = event.target.closest('[data-alcohol-row]');
    if (!row) return;
    const normalized = event.target.value.trim().replace(',', '.');
    const qty = normalized === '' ? 0 : Number(normalized);
    if (!Number.isInteger(qty) || qty < 0) {
      toast('Количество бутылок должно быть целым неотрицательным числом', 'error');
      render();
      return;
    }
    return setAlcoholQty(row.dataset.alcoholRow, qty);
  }
  if (event.target.matches('[data-manual-qty]')) {
    const row = event.target.closest('[data-manual-row]');
    if (!row) return;
    const qty = Number(event.target.value.trim());
    if (!Number.isInteger(qty) || qty <= 0) {
      toast('Количество должно быть целым положительным числом', 'error');
      render();
      return;
    }
    return setAlcoholManualQty(row.dataset.manualRow, qty);
  }
  if (event.target.matches('[data-z-qty-input]')) {
    const row = event.target.closest('[data-z-row]');
    if (!row) return;
    const normalized = event.target.value.trim().replace(',', '.');
    const qty = normalized === '' ? 0 : Number(normalized);
    if (!Number.isInteger(qty) || qty < 0) {
      toast('Количество должно быть целым неотрицательным числом', 'error');
      render();
      return;
    }
    return setZakaznikQty(row.dataset.zRow, qty);
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-ztransfer-qty]')) {
    const row = event.target.closest('[data-ztransfer-row]');
    const t = state.zakaznikTransfer;
    if (row && t) {
      const entry = t.entries.find((candidate) => candidate.id === row.dataset.ztransferRow);
      if (entry) entry.qty = event.target.value;
    }
    return;
  }
  if (event.target.id === 'request-search') {
    state.search = event.target.value;
    applyPurchaseFilters();
    return;
  }
  if (event.target.id === 'metro-search') {
    state.metroSearch = event.target.value;
    applyMetroFilters();
    return;
  }
  if (event.target.id === 'price-search') {
    state.priceQuery = event.target.value;
    clearTimeout(state.offerDebounce);
    state.offerDebounce = setTimeout(loadPriceSearch, 250);
    return;
  }
  if (event.target.id === 'modal-search' && state.modal) {
    state.modal.query = event.target.value;
    state.modal.loading = true;
    state.modal.error = null;
    clearTimeout(state.offerDebounce);
    state.offerDebounce = setTimeout(loadModalResults, 250);
    return;
  }
  if (event.target.id === 'alcohol-search') {
    state.alcoholQuery = event.target.value;
    state.alcoholLoading = true;
    state.alcoholError = null;
    updateAlcoholResults();
    clearTimeout(state.offerDebounce);
    state.offerDebounce = setTimeout(loadAlcoholSearch, 250);
    return;
  }
  if (event.target.id === 'zakaznik-search') {
    state.zakaznikSearch = event.target.value;
    applyZakaznikFilters();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#price-edit-root')?.innerHTML.trim()) {
    closePriceEdit();
    return;
  }
  if (event.key === 'Escape' && $('#allocation-report-root')?.innerHTML.trim()) {
    closeAllocationReport();
    return;
  }
  if (event.key === 'Escape' && state.aiModal) {
    closeAiSettings();
    return;
  }
  if (event.key === 'Escape' && state.zakaznikTransfer) {
    closeZakaznikTransferDialog();
    return;
  }
  if (event.key === 'Escape' && state.photo) {
    closePhotoDialog();
    return;
  }
  if (event.key === 'Escape' && state.modal) closeModal();
  if (
    event.key === 'Enter' &&
    state.view === 'alcohol' &&
    ['manual-name', 'manual-article', 'manual-qty'].includes(event.target.id)
  ) {
    event.preventDefault();
    addAlcoholManual();
  }
});

$('#photo-input').addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  await uploadPhotos(files);
});

$('#photo-fill-input').addEventListener('change', async (event) => {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (file) await handlePhotoFile(file);
});

const TOUR_STEPS = [
  {
    view: 'purchase',
    title: 'Разделы приложения',
    text: 'Слева — «Закупка», «Прайсы», «Метро» и «Алкоголь». Кнопка <strong>«Помощь»</strong> в любой момент снова запустит этот короткий тур.',
    target: () => document.querySelector('.nav'),
  },
  {
    view: 'prices',
    title: 'Папка с прайсами',
    text: 'Нажмите <strong>«Выбрать папку»</strong> один раз на рабочем ПК и разрешите Chrome чтение. Можно класть отдельные <strong>.xls/.xlsx</strong> или <strong>ZIP-архив</strong>. Кнопка «Проверить папку» запускает чтение вручную.',
    target: () => document.querySelector('.folder-card'),
  },
  {
    view: 'prices',
    title: 'Поиск по прайсам',
    text: 'Пишите здесь название товара, даже если вы его <strong>раньше не заказывали</strong>: например «сироп». У подходящего предложения нажмите <strong>«В закупку»</strong> — товар появится в «Позициях кухни» с количеством 1.',
    target: () => document.querySelector('.search-card .search-big'),
  },
  {
    view: 'purchase',
    title: 'Кнопка «Автосвязать»',
    text: '<strong>«Автосвязать»</strong> одним нажатием пересчитывает связи по всем позициям. Похожие написания вроде «Ред Глоб» и «Рэдглоб» связываются автоматически, если совпадает единица измерения.',
    target: () => document.querySelector('[data-action="autolink"]') || document.querySelector('.section-actions'),
  },
  {
    view: 'purchase',
    title: 'Количество и поставщик',
    text: 'Введите <strong>количество</strong> в строке. В колонке «Поставщик» режим <strong>«Авто»</strong> выбирает самый дешёвый связанный вариант; можно выбрать поставщика вручную. Цена и сумма пересчитаются сами.',
    target: () => document.querySelector('#request-table tbody tr') || document.querySelector('.table-card') || document.querySelector('.view'),
  },
  {
    view: 'purchase',
    title: 'Подобрать распределение',
    text: 'Кнопка <strong>«Подобрать распределение»</strong> помогает разложить количества между поставщиками с учётом минимальных сумм. Это подсказка — перед отправкой заказ проверьте.',
    target: () => document.querySelector('[data-action="suggest"]') || document.querySelector('.section-actions'),
  },
  {
    view: 'purchase',
    title: 'Текст заказа поставщику',
    text: 'Когда у поставщика есть позиции с количеством, в его карточке появляется <strong>«Текст заказа»</strong>: только «название — количество», без цен. Его можно скопировать в сообщение или скачать <strong>.txt</strong>.',
    target: () => document.querySelector('[data-action="supplier-order-text"]') || document.querySelector('.supplier-card') || document.querySelector('.supplier-grid'),
  },
  {
    view: 'purchase',
    title: 'Убрать ненужную строку',
    text: 'Ссылка <strong>«Убрать»</strong> удаляет позицию из «Позиций кухни» вместе с количеством. Если позиция понадобится снова — найдите её через поиск по прайсам и добавьте кнопкой «В закупку».',
    target: () => document.querySelector('#request-table tbody tr [data-action="remove-product"]') || document.querySelector('#request-table') || document.querySelector('.view'),
  },
  {
    view: 'alcohol',
    title: 'Алкоголь и «Заказник»',
    text: 'Вкладка <strong>«Остатки „Бонвин“»</strong> — поиск по названию или артикулу, количества, ручные строки и Excel для письма. Вкладка <strong>«Заказник»</strong> — выбор компании, количества и готовый PNG-скриншот.',
    target: () => document.querySelector('.alcohol-tabs') || document.querySelector('.alcohol-mode-tabs') || document.querySelector('.view'),
  },
  {
    view: 'purchase',
    title: 'Пароль и доступ',
    text: 'Вход общий для сотрудников. Пароль можно сменить кнопкой <strong>«Сменить пароль»</strong>; после смены другие устройства выйдут из системы. На этом компьютере можно оставаться в системе.',
    target: () => document.querySelector('[data-action="change-password"]'),
    optional: true,
  },
];

function startTour() {
  if (!state.data || state.tour) return;
  if (state.modal) closeModal();
  closePasswordDialog();
  closeSupplierOrderText();
  const steps = TOUR_STEPS.filter((step) => !step.optional || step.target());
  if (!steps.length) return;
  state.tour = {
    steps,
    index: -1,
    target: null,
    startView: state.view,
    startFilter: state.filter,
    startSearch: state.search,
  };
  state.filter = 'all';
  state.search = '';
  const root = $('#tour-root');
  root.innerHTML = '<div class="tour-blocker"></div><div id="tour-spotlight" class="tour-spotlight"></div><div id="tour-card" class="tour-card" role="dialog" aria-modal="true" aria-label="Обучение работе с приложением"></div>';
  goToTourStep(1);
}

async function goToTourStep(direction) {
  const tour = state.tour;
  if (!tour) return;
  let index = tour.index + direction;
  while (index >= 0 && index < tour.steps.length) {
    if (!state.tour) return;
    const step = tour.steps[index];
    if (state.view !== step.view) {
      state.view = step.view;
      render();
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!state.tour || state.tour !== tour) return;
    const target = step.target();
    if (target && target.getBoundingClientRect().width > 0) {
      tour.index = index;
      renderTourStep(step, target);
      return;
    }
    index += direction;
  }
  closeTour();
}

function renderTourStep(step, target) {
  const tour = state.tour;
  if (tour.target) tour.target.classList.remove('tour-target');
  tour.target = target;
  target.classList.add('tour-target');
  target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
  const card = $('#tour-card');
  if (!card) return;
  const isLast = tour.index === tour.steps.length - 1;
  card.innerHTML = `
    <div class="tour-top">
      <span class="tour-progress">Шаг ${tour.index + 1} из ${tour.steps.length}</span>
      <button type="button" class="modal-close" data-action="tour-close" aria-label="Закрыть обучение">×</button>
    </div>
    <p class="eyebrow">Помощь по приложению</p>
    <h2>${esc(step.title)}</h2>
    <p class="tour-text">${step.text}</p>
    <div class="tour-actions">
      <button type="button" class="btn btn-secondary btn-small" data-action="tour-prev" ${tour.index === 0 ? 'disabled' : ''}>Назад</button>
      <button type="button" class="btn btn-primary btn-small" data-action="tour-next">${isLast ? 'Готово' : 'Далее'}</button>
    </div>`;
  positionTour();
  requestAnimationFrame(positionTour);
}

function positionTour() {
  const tour = state.tour;
  const card = $('#tour-card');
  const spotlight = $('#tour-spotlight');
  if (!tour || !tour.target || !card || !spotlight) return;
  const rect = tour.target.getBoundingClientRect();
  const padding = 6;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const spotLeft = Math.max(4, rect.left - padding);
  const spotTop = Math.max(4, rect.top - padding);
  const spotRight = Math.min(viewportWidth - 4, rect.right + padding);
  const spotBottom = Math.min(viewportHeight - 4, rect.bottom + padding);
  spotlight.style.left = `${spotLeft}px`;
  spotlight.style.top = `${spotTop}px`;
  spotlight.style.width = `${Math.max(0, spotRight - spotLeft)}px`;
  spotlight.style.height = `${Math.max(0, spotBottom - spotTop)}px`;
  const edge = 14;
  const gap = 14;
  const cardWidth = card.offsetWidth || 360;
  const cardHeight = card.offsetHeight || 220;
  let top;
  if (rect.bottom + gap + cardHeight <= viewportHeight - edge) top = rect.bottom + gap;
  else if (rect.top - gap - cardHeight >= edge) top = rect.top - gap - cardHeight;
  else top = Math.max(edge, viewportHeight - cardHeight - edge);
  const left = Math.min(Math.max(edge, rect.left), Math.max(edge, viewportWidth - cardWidth - edge));
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

function closeTour() {
  const tour = state.tour;
  if (!tour) return;
  if (tour.target) tour.target.classList.remove('tour-target');
  const root = $('#tour-root');
  if (root) root.innerHTML = '';
  state.tour = null;
  state.view = tour.startView;
  state.filter = tour.startFilter;
  state.search = tour.startSearch;
  render();
}

function showPasswordDialog() {
  const root = $('#password-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="password-backdrop">
      <div class="modal password-modal" role="dialog" aria-modal="true" aria-labelledby="password-dialog-title">
        <div class="modal-head">
          <div><p class="eyebrow">Настройки доступа</p><h2 id="password-dialog-title">Сменить пароль</h2></div>
          <button type="button" class="modal-close" data-action="password-close" aria-label="Закрыть">×</button>
        </div>
        <div class="modal-body">
          <p class="modal-note">После смены пароля другие устройства выйдут из приложения — на них нужно будет снова войти с новым паролем. Это устройство останется в системе.</p>
          <form id="password-form" novalidate>
            <label class="password-field">Текущий пароль
              <input id="password-current" type="password" autocomplete="current-password" required autofocus>
            </label>
            <label class="password-field">Новый пароль
              <input id="password-new" type="password" autocomplete="new-password" minlength="8" required>
            </label>
            <label class="password-field">Повторите новый пароль
              <input id="password-repeat" type="password" autocomplete="new-password" minlength="8" required>
            </label>
            <p class="password-hint">Не менее 8 символов. Пароль можно сменить в любой момент — например, если его узнал кто-то лишний.</p>
            <div id="password-error" class="password-error" hidden></div>
            <div class="password-actions">
              <button type="button" class="btn btn-secondary" data-action="password-close">Отмена</button>
              <button type="submit" class="btn btn-primary" id="password-save">Сохранить пароль</button>
            </div>
          </form>
        </div>
      </div>
    </div>`;
  $('#password-form').addEventListener('submit', changePassword);
  $('#password-current')?.focus();
}

function closePasswordDialog() {
  const root = $('#password-root');
  if (root) root.innerHTML = '';
}

async function changePassword(event) {
  event.preventDefault();
  const errorElement = $('#password-error');
  const saveButton = $('#password-save');
  const showError = (message) => {
    errorElement.textContent = message;
    errorElement.hidden = false;
  };
  errorElement.hidden = true;
  const currentPassword = $('#password-current').value;
  const newPassword = $('#password-new').value;
  const repeatPassword = $('#password-repeat').value;
  if (!currentPassword) return showError('Введите текущий пароль.');
  if (newPassword.length < 8 || newPassword.trim().length < 8) {
    return showError('Новый пароль должен содержать не менее 8 символов.');
  }
  if (newPassword !== repeatPassword) return showError('Новый пароль и подтверждение не совпадают.');
  if (newPassword === currentPassword) return showError('Новый пароль совпадает с текущим.');
  saveButton.disabled = true;
  saveButton.textContent = 'Сохраняю…';
  try {
    const result = await cloudPost({
      action: 'change-password',
      token: cloudToken,
      currentPassword,
      newPassword,
    });
    if (!result.ok) {
      if (result.code === 'AUTH') {
        closePasswordDialog();
        cloudToken = '';
        localStorage.removeItem(TOKEN_KEY);
        showLogin('Сессия истекла — войдите снова.');
        return;
      }
      showError(result.error || 'Не удалось сменить пароль');
      saveButton.disabled = false;
      saveButton.textContent = 'Сохранить пароль';
      return;
    }
    cloudToken = result.token;
    localStorage.setItem(TOKEN_KEY, cloudToken);
    closePasswordDialog();
    toast('Пароль изменён. На других устройствах нужно войти с новым паролем.');
  } catch (error) {
    showError(error.message || 'Нет связи с сервером');
    saveButton.disabled = false;
    saveButton.textContent = 'Сохранить пароль';
  }
}

function showLogin(message = '') {
  const root = $('#login-root');
  if (!root) return;
  const mobileNav = $('#mobile-nav');
  if (mobileNav) {
    mobileNav.hidden = true;
    mobileNav.innerHTML = '';
  }
  closeMobileMenu();
  root.hidden = false;
  root.innerHTML = `
    <div class="login-screen">
      <div class="login-card">
        <div class="brand-mark">З</div>
        <p class="eyebrow">Закупки · ресторан «Эссе»</p>
        <h1>Вход в приложение</h1>
        <p>Введите общий пароль. После входа это устройство запомнится на 30 дней.</p>
        <form id="login-form" autocomplete="on">
          <label class="login-field">Пароль
            <input id="login-password" name="password" type="password" autocomplete="current-password" required autofocus>
          </label>
          <div id="login-error" class="login-error" ${message ? '' : 'hidden'}>${esc(message)}</div>
          <button class="btn btn-primary" id="login-submit" type="submit">Войти</button>
        </form>
        <p class="login-foot">Доступ к данным только у сотрудников. Пароль можно сменить в приложении после входа: «Сменить пароль» в левом меню.</p>
      </div>
    </div>`;
  const form = $('#login-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = $('#login-password').value;
    if (!password) return;
    const button = $('#login-submit');
    button.disabled = true;
    button.textContent = 'Вхожу…';
    try {
      const result = await cloudPost({ action: 'login', password });
      if (!result.ok) {
        showLogin(result.error || 'Неверный пароль');
        return;
      }
      cloudToken = result.token;
      localStorage.setItem(TOKEN_KEY, cloudToken);
      hideLogin();
      await loadStateAndRender();
      autoScanIfGranted();
    } catch (error) {
      showLogin(error.message || 'Не удалось войти');
    }
  });
}

function hideLogin() {
  const root = $('#login-root');
  if (!root) return;
  root.hidden = true;
  root.innerHTML = '';
}

async function loadStateAndRender() {
  state.data = await api('/api/state');
  refreshCloudFolderLabels();
  render();
}

async function autoScanIfGranted() {
  if (!state.data || !cloudToken) return;
  try {
    if (folderHandles.prices && (await ensureFolderPermission(folderHandles.prices, false))) {
      await scanFolder({ silent: true });
    }
    if (folderHandles.alcohol && (await ensureFolderPermission(folderHandles.alcohol, false))) {
      await scanAlcoholFolder({ silent: true });
    }
  } catch {
    // Тихий фоновый опрос не мешает работе; ошибки видны при ручной проверке.
  }
}

let folderScanning = false;
function startFolderAutoScan() {
  setInterval(async () => {
    if (document.hidden || folderScanning || !cloudToken || !state.data || state.tour) return;
    folderScanning = true;
    try {
      await autoScanIfGranted();
    } finally {
      folderScanning = false;
    }
  }, 25000);
}

async function boot() {
  await loadCloudFolderHandles();
  if (!cloudToken) {
    showLogin();
    return;
  }
  try {
    await loadStateAndRender();
    autoScanIfGranted();
  } catch (error) {
    if (error.code === 'AUTH') return;
    $('#view').innerHTML = `<div class="empty-panel"><h3>Не удалось запустить приложение</h3><p>${esc(error.message)}</p></div>`;
  }
}

boot();
startFolderAutoScan();
window.addEventListener('resize', positionTour);
document.addEventListener('scroll', positionTour, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.tour) closeTour();
});
