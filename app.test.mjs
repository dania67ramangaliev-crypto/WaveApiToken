import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('./app.js', import.meta.url), 'utf8');

// Small DOM and virtual clock: test polling without real keys, network, or waits.
function harness({ reducedMotion = true } = {}) {
  let now = Date.now();
  let nextTimer = 1;
  const timers = new Map();
  const elements = new Map();
  const windowEvents = new Map();
  const requests = [];
  const animationFrames = new Set();
  let focused;
  let respond = async () => ({ kind: 'wallet', amount: 12.3456, currency: 'USD', updatedAt: new Date(now).toISOString() });

  function element(selector) {
    if (elements.has(selector)) return elements.get(selector);
    const classes = new Set();
    const attributes = new Map();
    const listeners = new Map();
    const e = {
      textContent: '', value: '', type: 'password', disabled: false, hidden: false,
      dataset: {}, firstChild: { nodeValue: 'Signed in' }, offsetWidth: 100,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
        contains: name => classes.has(name),
      },
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
      getAttribute: name => attributes.get(name),
      addEventListener: (name, fn) => listeners.set(name, fn),
      fire: (name, event = {}) => listeners.get(name)?.({ preventDefault() {}, ...event }),
      focus: () => { if (!e.disabled) focused = selector; },
      closest: target => target === '.input-wrap' ? element(target) : e,
      querySelectorAll: () => [element('en-button'), element('ru-button')],
      reset: () => { element('#api-key').value = ''; },
    };
    elements.set(selector, e);
    return e;
  }
  element('#success-view').hidden = true;
  element('#balance-view').hidden = true;
  element('#balance-panel').dataset.state = 'live';
  element('en-button').dataset.language = 'en';
  element('ru-button').dataset.language = 'ru';
  const document = { querySelector: element, documentElement: { lang: 'en' }, title: 'Wave — Sign in' };
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const context = {
    document, Date: ClockDate, Intl, AbortController,
    window: {
      matchMedia: () => ({ matches: reducedMotion }),
      performance: { now: () => now },
      requestAnimationFrame: callback => {
        const id = nextTimer++;
        animationFrames.add(id);
        timers.set(id, { at: now + 16, callback: () => { animationFrames.delete(id); callback(now); } });
        return id;
      },
      cancelAnimationFrame: id => { timers.delete(id); animationFrames.delete(id); },
      setTimeout: (callback, delay) => { const id = nextTimer++; timers.set(id, { callback, at: now + delay }); return id; },
      clearTimeout: id => timers.delete(id),
      addEventListener: (name, fn) => windowEvents.set(name, fn),
    },
    fetch: async (url, options) => {
      requests.push({ url, options, at: now });
      const result = await respond(options);
      return result?.ok === false ? result : { ok: true, json: async () => result };
    },
    // Any accidental browser persistence must fail the test.
    get localStorage() { throw new Error('Persistent storage is forbidden'); },
    get sessionStorage() { throw new Error('Persistent storage is forbidden'); },
  };
  vm.runInNewContext(source, context, { filename: 'app.js' });
  async function settle() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
  async function advance(ms) {
    const target = now + ms;
    await settle();
    for (let i = 0; i < 200; i++) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) { now = target; await settle(); return; }
      const [id, timer] = next;
      now = timer.at;
      timers.delete(id);
      timer.callback();
      await settle();
    }
    throw new Error('Unexpected timer loop');
  }
  return {
    element, document, requests, timers, animationFrames, advance, settle,
    get focused() { return focused; },
    setResponder: fn => { respond = fn; },
    replyError: code => ({ ok: false, json: async () => ({ error: { code } }) }),
    submit: key => { element('#api-key').value = key; element('#access-form').fire('submit'); },
    setLanguage: lang => element('.language-switch').fire('click', { target: element(`${lang}-button`) }),
    pagehide: () => windowEvents.get('pagehide')(),
  };
}

test('empty and rejected keys never open the balance view', async () => {
  const h = harness();
  h.submit('');
  assert.equal(h.requests.length, 0);
  assert.equal(h.element('#key-error').textContent, 'Enter your API key');
  h.setResponder(async () => h.replyError('INVALID_KEY'));
  h.submit('test-only-invalid-placeholder');
  await h.advance(0);
  assert.equal(h.element('#balance-view').hidden, true);
  assert.equal(h.element('#success-view').hidden, true);
  assert.equal(h.element('#login-view').hidden, false);
  assert.equal(h.element('#api-key').value, '');
  assert.equal(h.element('#api-key').disabled, false);
  assert.equal(h.focused, '#api-key');
  assert.match(h.element('#key-error').textContent, /Key rejected/);
});

test('verified sign-in clears the input and schedules refreshes exactly 15 seconds apart', async () => {
  const h = harness();
  h.submit(' test-only-placeholder ');
  assert.equal(h.element('#api-key').value, '');
  assert.equal(h.element('#submit-button').disabled, true);
  await h.advance(0);
  assert.equal(h.element('#balance-view').hidden, false);
  assert.equal(h.element('#login-view').hidden, true);
  assert.equal(h.element('#balance-amount').textContent, '$12.3456');
  assert.equal(h.requests[0].url, '/api/balance');
  assert.equal(h.requests[0].options.credentials, 'omit');
  assert.equal(JSON.parse(h.requests[0].options.body).apiKey, 'test-only-placeholder');
  await h.advance(14999);
  assert.equal(h.requests.length, 1);
  await h.advance(1);
  assert.equal(h.requests.length, 2);
  await h.advance(15000);
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests[2].at - h.requests[1].at, 15000);
});

test('failed refreshes preserve the original amount and timestamp, then recover', async () => {
  const h = harness();
  h.submit('test-only-placeholder');
  await h.advance(0);
  const amount = h.element('#balance-amount').textContent;
  const timestamp = h.element('#balance-updated').dateTime;
  h.setResponder(async () => h.replyError('PROVIDER_UNAVAILABLE'));
  await h.advance(15000);
  assert.equal(h.element('#balance-panel').dataset.state, 'stale');
  assert.equal(h.element('#balance-amount').textContent, amount);
  assert.equal(h.element('#balance-updated').dateTime, timestamp);
  h.setResponder(async () => ({ kind: 'wallet', amount: 7, currency: 'USD', updatedAt: new Date().toISOString() }));
  await h.advance(15000);
  assert.equal(h.element('#balance-panel').dataset.state, 'live');
  assert.equal(h.element('#balance-amount').textContent, '$7.00');
  assert.equal(h.element('#balance-error').textContent, '');
});

test('a revoked key stops polling rather than repeatedly sending a rejected key', async () => {
  const h = harness();
  h.submit('test-only-placeholder');
  await h.advance(0);
  h.setResponder(async () => h.replyError('INVALID_KEY'));
  await h.advance(15000);
  assert.equal(h.element('#balance-panel').dataset.state, 'expired');
  const count = h.requests.length;
  await h.advance(60000);
  assert.equal(h.requests.length, count);
});

test('language switching preserves typed keys and translates balance labels and errors', async () => {
  const h = harness();
  h.element('#api-key').value = 'test-only-placeholder';
  h.setLanguage('ru');
  assert.equal(h.document.documentElement.lang, 'ru');
  assert.equal(h.element('#api-key').value, 'test-only-placeholder');
  h.submit('test-only-placeholder');
  await h.advance(0);
  assert.equal(h.element('#balance-title').textContent, 'Баланс');
  h.setLanguage('en');
  assert.equal(h.element('#balance-title').textContent, 'Balance');
  assert.equal(h.requests.length, 1);
  h.setResponder(async () => h.replyError('ACCESS_DENIED'));
  await h.advance(15000);
  h.setLanguage('ru');
  assert.match(h.element('#balance-error').textContent, /нет доступа/);
});

test('sign-out cancels an in-flight refresh, clears the balance, and prevents overlap', async () => {
  const h = harness();
  h.submit('test-only-placeholder');
  await h.advance(0);
  h.setResponder(options => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  await h.advance(15000);
  assert.equal(h.requests.length, 2);
  h.element('#back-button').fire('click');
  await h.advance(0);
  assert.equal(h.requests[1].options.signal.aborted, true);
  assert.equal(h.element('#login-view').hidden, false);
  assert.equal(h.element('#balance-amount').textContent, '—');
  await h.advance(60000);
  assert.equal(h.requests.length, 2);
});

test('navigation clears secrets and financial data from the page and cancels polling', async () => {
  const h = harness();
  h.submit('test-only-placeholder');
  await h.advance(0);
  h.pagehide();
  assert.equal(h.element('#api-key').value, '');
  assert.equal(h.element('#balance-amount').textContent, '—');
  assert.equal(h.element('#login-view').hidden, false);
  assert.equal(h.element('#balance-view').hidden, true);
  await h.advance(60000);
  assert.equal(h.requests.length, 1);
});

const tokenEstimate = (remainingTokens = 5_000_000, usdPerMillion = 2) => ({
  model: 'GPT 6.1 SOL', basis: 'observed_spending', status: 'ready', usdPerMillion, remainingTokens,
});
const balanceResponse = (amount, estimate = tokenEstimate()) => ({
  kind: 'wallet', amount, currency: 'USD', tokenEstimate: estimate, updatedAt: new Date().toISOString(),
});

test('shows an approximate token count beside the balance and a usage-based price per million', async () => {
  const h = harness();
  h.setResponder(async () => balanceResponse(10));
  h.submit('test-only-placeholder');
  await h.advance(0);
  assert.equal(h.element('#balance-amount').textContent, '$10.00');
  assert.equal(h.element('#tokens-title').textContent, 'Est. tokens');
  assert.equal(h.element('#tokens-amount').textContent, '≈ 5M');
  assert.equal(h.element('#token-rate').textContent, '1M tokens = $2.00');
  assert.equal(h.element('#token-note').textContent, 'Usage-based estimate');
  assert.match(h.element('#tokens-amount').title, /5,000,000/);
  assert.equal(h.animationFrames.size, 0, 'reduced-motion users get no JS animation');
});

test('updates token estimates with the balance every 15 seconds and preserves them on failure', async () => {
  const h = harness();
  h.setResponder(async () => balanceResponse(10));
  h.submit('test-only-placeholder');
  await h.advance(0);
  h.setResponder(async () => balanceResponse(6, tokenEstimate(2_000_000, 3)));
  await h.advance(15000);
  assert.equal(h.element('#tokens-amount').textContent, '≈ 2M');
  assert.equal(h.element('#token-rate').textContent, '1M tokens = $3.00');
  h.setResponder(async () => h.replyError('PROVIDER_UNAVAILABLE'));
  await h.advance(15000);
  assert.equal(h.element('#tokens-amount').textContent, '≈ 2M');
  assert.equal(h.element('#token-rate').textContent, '1M tokens = $3.00');
  assert.equal(h.element('#balance-panel').dataset.state, 'stale');
});

test('does not fabricate a token price when this key has no paid model history', async () => {
  const h = harness();
  h.setResponder(async () => balanceResponse(10, {
    model: 'GPT 6.1 SOL', basis: 'observed_spending', status: 'no_history', usdPerMillion: null, remainingTokens: null,
  }));
  h.submit('test-only-placeholder');
  await h.advance(0);
  assert.equal(h.element('#tokens-amount').textContent, '—');
  assert.equal(h.element('#token-rate').textContent, '1M tokens = —');
  assert.match(h.element('#token-note').textContent, /No GPT 6.1 SOL spending/);
});

test('does not round a very small positive observed rate to a free price', async () => {
  const h = harness();
  h.setResponder(async () => balanceResponse(10, tokenEstimate(10_000_000, 0.0000001)));
  h.submit('test-only-placeholder');
  await h.advance(0);
  assert.equal(h.element('#token-rate').textContent, '1M tokens = $1.00e-7');
});

test('animates balance and token counters, then cancels every frame on sign-out', async () => {
  const h = harness({ reducedMotion: false });
  h.setResponder(async () => balanceResponse(10));
  h.submit('test-only-placeholder');
  await h.advance(1450);
  assert.equal(h.element('#balance-view').hidden, false);
  assert.ok(h.animationFrames.size > 0);
  await h.advance(1000);
  assert.equal(h.element('#balance-amount').textContent, '$10.00');
  assert.equal(h.element('#tokens-amount').textContent, '≈ 5M');
  assert.equal(h.animationFrames.size, 0);
  h.setResponder(async () => balanceResponse(4, tokenEstimate(2_000_000)));
  await h.advance(14000);
  assert.ok(h.animationFrames.size > 0);
  h.element('#back-button').fire('click');
  await h.advance(250);
  assert.equal(h.animationFrames.size, 0);
  assert.equal(h.element('#tokens-amount').textContent, '—');
  assert.equal(h.element('#token-rate').textContent, '1M tokens = —');
});
