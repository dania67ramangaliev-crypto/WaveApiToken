const form = document.querySelector('#access-form');
const keyInput = document.querySelector('#api-key');
const toggleButton = document.querySelector('#toggle-key');
const submitButton = document.querySelector('#submit-button');
const loginView = document.querySelector('#login-view');
const successView = document.querySelector('#success-view');
const balanceView = document.querySelector('#balance-view');
const balancePanel = document.querySelector('#balance-panel');
const amountElement = document.querySelector('#balance-amount');
const tokensElement = document.querySelector('#tokens-amount');
const backButton = document.querySelector('#back-button');
const error = document.querySelector('#key-error');
const status = document.querySelector('#form-status');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const languageSwitch = document.querySelector('.language-switch');
const REFRESH_INTERVAL = 15_000;
let busy = false;
let language = 'en';
let languageAnimation;
const metricAnimations = new Map();
let activeKey = '';
let balance = null;
let formErrorCode = '';
let balanceErrorCode = '';
let refreshTimer;
let requestController;
let refreshing = false;
let session = 0;
let screen = 'login';

const translations = {
  en: {
    title: 'Wave — Sign in', description: 'Wave — sign in with your API key.',
    region: 'Sign in to Wave', language: 'Language', show: 'Show key', hide: 'Hide key',
    signIn: 'Sign in', signOut: 'Sign out', note: 'Xingchi API · no saved keys',
    success: 'Signed in', opening: 'Checking your key…', completed: 'Signed in.',
    wallet: 'Balance', quota: 'Key quota remaining', subscription: 'Plan allowance remaining',
    window_5h: '5-hour allowance remaining', window_1d: 'Daily allowance remaining',
    window_7d: 'Weekly allowance remaining', unavailable: 'Balance', unlimited: 'Plan allowance',
    unlimitedValue: 'Unlimited', live: 'Refreshes every 15s', refreshing: 'Updating…',
    stale: 'Last known balance · retrying every 15s', expired: 'Updates stopped', updated: 'Updated',
    noBalance: 'This key does not expose a monetary balance.',
    estTokens: 'Est. tokens', usageEstimate: 'Usage-based estimate', noTokenHistory: 'No GPT 6.1 SOL spending data',
    noPaidHistory: 'Not enough paid usage to estimate tokens',
    estimateHint: 'Estimate from your recent GPT 6.1 SOL spending, including input, output and cache. Not a fixed tariff or guaranteed token allowance.',
    errors: {
      EMPTY_KEY: 'Enter your API key', INVALID_REQUEST: 'Enter a valid API key',
      INVALID_KEY: 'Key rejected. Enter a valid Xingchi API key.',
      ACCESS_DENIED: 'This key is not allowed to read the balance.',
      RATE_LIMITED: 'Too many requests. Please try again shortly.',
      PROVIDER_TIMEOUT: 'Xingchi API took too long to respond. Please retry.',
      PROVIDER_UNAVAILABLE: 'Unable to reach Xingchi API. Please retry.',
      INVALID_RESPONSE: 'Xingchi API returned an unsupported response.',
      NETWORK_ERROR: 'Connection lost. Please check your network.',
      REQUEST_TOO_LARGE: 'The API key is too long.',
    },
  },
  ru: {
    title: 'Wave — Вход', description: 'Wave — вход по API-ключу.',
    region: 'Вход в Wave', language: 'Язык', show: 'Показать ключ', hide: 'Скрыть ключ',
    signIn: 'Войти', signOut: 'Выйти', note: 'Xingchi API · ключ не сохраняется',
    success: 'Вход выполнен', opening: 'Проверяем ключ…', completed: 'Вход выполнен.',
    wallet: 'Баланс', quota: 'Остаток квоты ключа', subscription: 'Доступно по подписке',
    window_5h: 'Доступно на 5 часов', window_1d: 'Доступно на сутки',
    window_7d: 'Доступно на неделю', unavailable: 'Баланс', unlimited: 'Лимит подписки',
    unlimitedValue: 'Безлимит', live: 'Обновление каждые 15 с', refreshing: 'Обновляем…',
    stale: 'Последний баланс · повтор каждые 15 с', expired: 'Обновления остановлены', updated: 'Обновлено',
    noBalance: 'Провайдер не возвращает денежный баланс для этого ключа.',
    estTokens: 'Оценка токенов', usageEstimate: 'Оценка по вашим тратам', noTokenHistory: 'Ещё нет трат GPT 6.1 SOL',
    noPaidHistory: 'Недостаточно платных запросов для оценки',
    estimateHint: 'Оценка по недавним списаниям GPT 6.1 SOL: ввод, вывод и кэш. Это не фиксированный тариф и не гарантированная квота токенов.',
    errors: {
      EMPTY_KEY: 'Введите API-ключ', INVALID_REQUEST: 'Введите корректный API-ключ',
      INVALID_KEY: 'Ключ отклонён. Введите действующий ключ Xingchi API.',
      ACCESS_DENIED: 'У этого ключа нет доступа к балансу.',
      RATE_LIMITED: 'Слишком много запросов. Попробуйте чуть позже.',
      PROVIDER_TIMEOUT: 'Xingchi API не ответил вовремя. Повторите попытку.',
      PROVIDER_UNAVAILABLE: 'Не удалось связаться с Xingchi API. Повторите попытку.',
      INVALID_RESPONSE: 'Xingchi API вернул неподдерживаемый ответ.',
      NETWORK_ERROR: 'Соединение потеряно. Проверьте подключение.',
      REQUEST_TOO_LARGE: 'API-ключ слишком длинный.',
    },
  },
};

function errorText(code) {
  return translations[language].errors[code] || translations[language].errors.PROVIDER_UNAVAILABLE;
}

function currentView() {
  return screen === 'balance' ? balanceView : screen === 'success' ? successView : loginView;
}

function stopMetricAnimations() {
  for (const animation of metricAnimations.values()) {
    if (animation.frame !== undefined) window.cancelAnimationFrame?.(animation.frame);
  }
  metricAnimations.clear();
}

function renderMetric(element, target, format, intro = false) {
  const previous = metricAnimations.get(element);
  if (previous && !intro && previous.target === target) {
    previous.format = format;
    if (previous.frame === undefined) element.textContent = format(target);
    return;
  }
  if (previous?.frame !== undefined) window.cancelAnimationFrame?.(previous.frame);
  const start = intro ? 0 : previous?.current ?? target;
  const animation = { target, current: start, format, frame: undefined };
  metricAnimations.set(element, animation);
  if (reducedMotion.matches || screen !== 'balance' || typeof target !== 'number' ||
      start === target || !window.requestAnimationFrame) {
    animation.current = target;
    element.textContent = format(target);
    return;
  }
  const startedAt = window.performance.now();
  element.textContent = format(start);
  function frame(time) {
    const progress = reducedMotion.matches ? 1 : Math.min(1, (time - startedAt) / 850);
    animation.current = progress === 1 ? target : start + (target - start) * (1 - Math.pow(1 - progress, 4));
    element.textContent = animation.format(animation.current);
    animation.frame = progress < 1 ? window.requestAnimationFrame(frame) : undefined;
  }
  animation.frame = window.requestAnimationFrame(frame);
}

function renderBalance(intro = false) {
  if (!balance) return;
  const text = translations[language];
  document.querySelector('#balance-title').textContent = text[balance.kind] || text.wallet;
  const locale = language === 'ru' ? 'ru-RU' : 'en-US';
  const money = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2, maximumFractionDigits: 4,
  });
  renderMetric(amountElement, balance.amount, value => balance.kind === 'unlimited' ? text.unlimitedValue :
    value === null ? '—' : money.format(value), intro);

  const estimate = balance.tokenEstimate;
  const rate = estimate?.status === 'ready' ? estimate.usdPerMillion : null;
  const remaining = estimate?.status === 'ready' ? estimate.remainingTokens : null;
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 });
  document.querySelector('#tokens-title').textContent = text.estTokens;
  renderMetric(tokensElement, remaining, value => value === null ? '—' : `≈ ${compact.format(Math.max(0, Math.floor(value)))}`, intro);
  tokensElement.title = remaining === null ? text.estimateHint : `≈ ${new Intl.NumberFormat(locale).format(remaining)} tokens · GPT 6.1 SOL`;
  const rateElement = document.querySelector('#token-rate');
  // Significant digits avoid falsely displaying a tiny positive observed rate as $0.
  const rateValue = rate === null ? '—' : rate < .01 ? `$${rate.toPrecision(3)}` : new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(rate);
  rateElement.textContent = `1M tokens = ${rateValue}`;
  rateElement.title = text.estimateHint;
  document.querySelector('#token-note').textContent = rate !== null ? text.usageEstimate :
    estimate?.status === 'no_paid_history' ? text.noPaidHistory : text.noTokenHistory;
  const state = balancePanel.dataset.state;
  document.querySelector('#balance-status').textContent = text[state] || text.live;
  document.querySelector('#updated-label').textContent = text.updated;
  const time = document.querySelector('#balance-updated');
  time.dateTime = balance.updatedAt;
  time.textContent = new Date(balance.updatedAt).toLocaleTimeString(language === 'ru' ? 'ru-RU' : 'en-US', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
  document.querySelector('#balance-error').textContent = balanceErrorCode ? errorText(balanceErrorCode) :
    balance.amount === null && balance.kind !== 'unlimited' ? text.noBalance : '';
}

function setLanguage(nextLanguage) {
  if (!translations[nextLanguage] || nextLanguage === language) return;
  language = nextLanguage;
  const text = translations[language];
  document.documentElement.lang = language;
  document.title = text.title;
  document.querySelector('meta[name="description"]').content = text.description;
  document.querySelector('.access').setAttribute('aria-label', text.region);
  languageSwitch.setAttribute('aria-label', text.language);
  languageSwitch.dataset.language = language;
  for (const button of languageSwitch.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.language === language));
  }
  toggleButton.setAttribute('aria-label', keyInput.type === 'password' ? text.show : text.hide);
  submitButton.setAttribute('aria-label', text.signIn);
  backButton.setAttribute('aria-label', text.signOut);
  backButton.title = text.signOut;
  document.querySelector('#key-note').textContent = text.note;
  document.querySelector('#success-title').firstChild.nodeValue = text.success;
  error.textContent = formErrorCode ? errorText(formErrorCode) : '';
  if (status.textContent) status.textContent = screen === 'login' ? text.opening : text.completed;
  renderBalance();
  if (!reducedMotion.matches) {
    const view = currentView();
    window.clearTimeout(languageAnimation);
    for (const element of [loginView, successView, balanceView]) element.classList.remove('language-changing');
    void view.offsetWidth;
    view.classList.add('language-changing');
    languageAnimation = window.setTimeout(() => view.classList.remove('language-changing'), 350);
  }
}

languageSwitch.addEventListener('click', event => {
  const button = event.target.closest('button[data-language]');
  if (button) setLanguage(button.dataset.language);
});

function clearError() {
  formErrorCode = '';
  error.textContent = '';
  keyInput.removeAttribute('aria-invalid');
  keyInput.closest('.input-wrap').classList.remove('invalid');
}

function showError(code) {
  formErrorCode = code;
  error.textContent = errorText(code);
  keyInput.setAttribute('aria-invalid', 'true');
  keyInput.closest('.input-wrap').classList.add('invalid');
}

function hideKey() {
  keyInput.type = 'password';
  toggleButton.setAttribute('aria-pressed', 'false');
  toggleButton.setAttribute('aria-label', translations[language].show);
}

function setBusy(value) {
  busy = value;
  form.setAttribute('aria-busy', String(value));
  submitButton.disabled = value;
  toggleButton.disabled = value;
  keyInput.disabled = value;
  submitButton.classList.toggle('is-loading', value);
}

function delay(ms) {
  return new Promise(resolve => window.setTimeout(resolve, reducedMotion.matches ? 0 : ms));
}

async function switchView(nextScreen, focusTarget) {
  const thisSession = session;
  const from = currentView();
  from.classList.remove('language-changing', 'is-entering');
  from.classList.add('is-leaving');
  await delay(250);
  if (thisSession !== session) return;
  from.hidden = true;
  from.classList.remove('is-leaving', 'is-entering');
  screen = nextScreen;
  const to = currentView();
  to.hidden = false;
  to.classList.add('is-entering');
  if (nextScreen === 'balance') renderBalance(true);
  focusTarget.focus({ preventScroll: true });
}

async function requestBalance(key) {
  const controller = new AbortController();
  requestController = controller;
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch('/api/balance', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: key }), credentials: 'omit', cache: 'no-store', signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error('Balance request failed'), {
      code: data?.error?.code || 'PROVIDER_UNAVAILABLE',
    });
    const kinds = ['wallet', 'quota', 'subscription', 'unlimited', 'unavailable', 'window_5h', 'window_1d', 'window_7d'];
    if (!data || !kinds.includes(data.kind) || data.currency !== 'USD' ||
        !(data.amount === null || (typeof data.amount === 'number' && Number.isFinite(data.amount))) ||
        !Number.isFinite(Date.parse(data.updatedAt))) {
      throw Object.assign(new Error('Unsupported balance response'), { code: 'INVALID_RESPONSE' });
    }
    if (data.tokenEstimate !== undefined) {
      const estimate = data.tokenEstimate;
      if (!estimate || estimate.model !== 'GPT 6.1 SOL' || estimate.basis !== 'observed_spending' ||
          !['ready', 'no_history', 'no_paid_history'].includes(estimate.status) ||
          !(estimate.usdPerMillion === null || (typeof estimate.usdPerMillion === 'number' && Number.isFinite(estimate.usdPerMillion) && estimate.usdPerMillion > 0)) ||
          !(estimate.remainingTokens === null || (Number.isSafeInteger(estimate.remainingTokens) && estimate.remainingTokens >= 0)) ||
          (estimate.status === 'ready' && estimate.usdPerMillion === null)) {
        throw Object.assign(new Error('Unsupported token estimate'), { code: 'INVALID_RESPONSE' });
      }
    }
    return data;
  } catch (failure) {
    if (failure.code && translations.en.errors[failure.code]) throw failure;
    throw Object.assign(new Error('Balance request failed'), {
      code: controller.signal.aborted ? 'PROVIDER_TIMEOUT' : 'NETWORK_ERROR',
    });
  } finally {
    window.clearTimeout(timeout);
    if (requestController === controller) requestController = undefined;
  }
}

function stopPolling() {
  window.clearTimeout(refreshTimer);
  refreshTimer = undefined;
}

function scheduleRefresh(startedAt = Date.now()) {
  stopPolling();
  if (!activeKey || screen !== 'balance') return;
  // Start-to-start 15s cadence, with no overlapping requests or catch-up bursts.
  refreshTimer = window.setTimeout(() => void refreshBalance(), Math.max(0, REFRESH_INTERVAL - (Date.now() - startedAt)));
}

async function refreshBalance() {
  if (!activeKey || refreshing || screen !== 'balance') return;
  const thisSession = session;
  const startedAt = Date.now();
  refreshing = true;
  balancePanel.dataset.state = 'refreshing';
  renderBalance();
  try {
    const next = await requestBalance(activeKey);
    if (thisSession !== session) return;
    balance = next;
    balanceErrorCode = '';
    balancePanel.dataset.state = 'live';
  } catch (failure) {
    if (thisSession !== session) return;
    balanceErrorCode = failure.code;
    const rejected = ['INVALID_KEY', 'ACCESS_DENIED'].includes(failure.code);
    balancePanel.dataset.state = rejected ? 'expired' : 'stale';
    if (rejected) activeKey = '';
  } finally {
    if (thisSession === session) {
      refreshing = false;
      renderBalance();
      scheduleRefresh(startedAt);
    }
  }
}

async function signIn() {
  if (busy) return;
  let key = keyInput.value.trim();
  if (!key) {
    showError('EMPTY_KEY');
    keyInput.focus();
    return;
  }
  clearError();
  setBusy(true);
  status.textContent = translations[language].opening;
  keyInput.value = '';
  hideKey();
  const thisSession = ++session;
  try {
    const result = await requestBalance(key);
    if (thisSession !== session) return;
    activeKey = key;
    key = '';
    balance = result;
    balanceErrorCode = '';
    balancePanel.dataset.state = 'live';
    renderBalance();
    await switchView('success', document.querySelector('#success-title'));
    if (thisSession !== session) return;
    status.textContent = translations[language].completed;
    await delay(950);
    if (thisSession !== session) return;
    await switchView('balance', document.querySelector('#balance-title'));
    if (thisSession === session) scheduleRefresh();
  } catch (failure) {
    if (thisSession !== session) return;
    activeKey = '';
    showError(failure.code || 'NETWORK_ERROR');
    status.textContent = '';
    keyInput.focus();
  } finally {
    key = '';
    if (thisSession === session) {
      setBusy(false);
      if (screen === 'login') keyInput.focus();
    }
  }
}

toggleButton.addEventListener('click', () => {
  const showing = keyInput.type === 'password';
  keyInput.type = showing ? 'text' : 'password';
  toggleButton.setAttribute('aria-pressed', String(showing));
  toggleButton.setAttribute('aria-label', showing ? translations[language].hide : translations[language].show);
});

keyInput.addEventListener('input', clearError);
form.addEventListener('submit', event => {
  event.preventDefault();
  void signIn();
});

backButton.addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  ++session;
  activeKey = '';
  balance = null;
  balanceErrorCode = '';
  stopPolling();
  stopMetricAnimations();
  requestController?.abort();
  refreshing = false;
  form.reset();
  clearError();
  hideKey();
  await switchView('login', keyInput);
  amountElement.textContent = '—';
  tokensElement.textContent = '—';
  tokensElement.title = '';
  document.querySelector('#token-rate').textContent = '1M tokens = —';
  document.querySelector('#token-note').textContent = '';
  document.querySelector('#balance-updated').textContent = '—';
  document.querySelector('#balance-error').textContent = '';
  status.textContent = '';
  setBusy(false);
  keyInput.focus();
});

window.addEventListener('pagehide', () => {
  ++session;
  activeKey = '';
  balance = null;
  keyInput.value = '';
  stopPolling();
  stopMetricAnimations();
  requestController?.abort();
  // Do not leave financial data in the back-forward cache.
  loginView.hidden = false;
  successView.hidden = true;
  balanceView.hidden = true;
  screen = 'login';
  refreshing = false;
  for (const view of [loginView, successView, balanceView]) {
    view.classList.remove('is-leaving', 'is-entering', 'language-changing');
  }
  amountElement.textContent = '—';
  tokensElement.textContent = '—';
  tokensElement.title = '';
  document.querySelector('#token-rate').textContent = '1M tokens = —';
  document.querySelector('#token-note').textContent = '';
  document.querySelector('#balance-updated').textContent = '—';
  document.querySelector('#balance-error').textContent = '';
  status.textContent = '';
  setBusy(false);
});
