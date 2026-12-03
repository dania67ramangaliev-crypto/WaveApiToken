import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBalance, normalizeUsage, estimateSolTokens, USAGE_ENDPOINT } from './provider.mjs';

const wallet = amount => ({ mode: 'unrestricted', isValid: true, balance: amount, unit: 'USD' });

test('reads wallet balances, including zero, negative, and fractional values', () => {
  for (const amount of [0, -1.5, 25.42, 0.0003]) {
    const result = normalizeUsage(wallet(amount));
    assert.equal(result.kind, 'wallet');
    assert.equal(result.amount, amount);
    assert.equal(result.currency, 'USD');
    assert.ok(Number.isFinite(Date.parse(result.updatedAt)));
  }
});

test('separates key quotas, rate-window allowances, and subscription allowances from wallets', () => {
  const quota = normalizeUsage({ mode: 'quota_limited', isValid: true, quota: { remaining: 9.5 } });
  assert.equal(quota.kind, 'quota');
  assert.equal(quota.amount, 9.5);
  const window = normalizeUsage({ mode: 'quota_limited', isValid: true, rate_limits: [
    { window: '1d', remaining: 4 }, { window: '5h', remaining: 2 },
  ] });
  assert.equal(window.kind, 'window_5h');
  assert.equal(window.amount, 2);
  const subscription = normalizeUsage({ mode: 'unrestricted', isValid: true, subscription: {}, remaining: 12 });
  assert.equal(subscription.kind, 'subscription');
  assert.equal(subscription.amount, 12);
  assert.equal(normalizeUsage({ mode: 'unrestricted', isValid: true, subscription: {}, remaining: -1 }).kind, 'unlimited');
});

test('never invents zero balances for missing or malformed money fields', () => {
  for (const amount of [null, undefined, '', '20', false]) {
    const result = normalizeUsage(wallet(amount));
    assert.equal(result.kind, 'unavailable');
    assert.equal(result.amount, null);
  }
  assert.throws(() => normalizeUsage({}), { code: 'INVALID_RESPONSE' });
  assert.throws(() => normalizeUsage({ isValid: false }), { code: 'INVALID_KEY', status: 401 });
  assert.throws(() => normalizeUsage({ ...wallet(20), unit: 'CNY' }), { code: 'INVALID_RESPONSE' });
});

test('sends the key only in the Authorization header to the fixed HTTPS endpoint', async () => {
  const result = await fetchBalance('test-only-placeholder', { fetchImpl: async (url, options) => {
    assert.equal(url, USAGE_ENDPOINT);
    assert.equal(new URL(url).origin, 'https://api.xingchiapi.com');
    assert.equal(new URL(url).pathname, '/v1/usage');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer test-only-placeholder');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({ ...wallet(14.5), email: 'not-returned@example.invalid', apiKey: 'not-returned' });
  } });
  assert.deepEqual(Object.keys(result).sort(), ['amount', 'currency', 'kind', 'tokenEstimate', 'updatedAt']);
});

test('estimates GPT 6.1 SOL tokens using actual spending, not list or account costs', () => {
  const result = estimateSolTokens([
    { model: 'gpt-6.1-sol', total_tokens: 1_000_000, actual_cost: 2, cost: 100, account_cost: 999 },
    { model: 'openai/gpt-6.1-sol-2026-09-29', total_tokens: 1_000_000, actual_cost: 4 },
    { model: 'gpt-6.1-astra', total_tokens: 9_000_000, actual_cost: 900 },
    { model: 'gpt-6.1-sol-ultrafast', total_tokens: 9_000_000, actual_cost: 900 },
  ], 30);
  assert.equal(result.status, 'ready');
  assert.equal(result.usdPerMillion, 3);
  assert.equal(result.remainingTokens, 10_000_000);
  assert.equal(result.basis, 'observed_spending');
});

test('does not double count cached tokens or infer a price from another model', () => {
  const result = estimateSolTokens([
    { model: 'GPT 6.1 SOL', total_tokens: 1_000_000, cache_read_tokens: 800000, actual_cost: 1 },
  ], 2);
  assert.equal(result.usdPerMillion, 1);
  assert.equal(result.remainingTokens, 2_000_000);
  assert.equal(estimateSolTokens([{ model: 'gpt-6-sol', total_tokens: 1_000_000, actual_cost: 3 }], 2).usdPerMillion, null);
});

test('handles missing history, free samples, unavailable balances, and zero budgets honestly', () => {
  assert.equal(estimateSolTokens(undefined, 20).remainingTokens, null);
  assert.equal(estimateSolTokens([{ model: 'gpt-6.1-sol', total_tokens: 100, cost: 10 }], 20).status, 'no_history');
  assert.equal(estimateSolTokens([{ model: 'gpt-6.1-sol', total_tokens: 100, actual_cost: 0 }], 20).status, 'no_paid_history');
  for (const amount of [0, -5]) {
    assert.equal(estimateSolTokens([{ model: 'gpt-6.1-sol', total_tokens: 1_000_000, actual_cost: 2 }], amount).remainingTokens, 0);
  }
  const noBalance = estimateSolTokens([{ model: 'gpt-6.1-sol', total_tokens: 1_000_000, actual_cost: 2 }], null);
  assert.equal(noBalance.usdPerMillion, 2);
  assert.equal(noBalance.remainingTokens, null);
});

test('ignores malformed model statistics and does not return unsafe token counts', () => {
  const rows = [null, {}, { model: 'gpt-6.1-sol', total_tokens: '100', actual_cost: 2 },
    { model: 'gpt-6.1-sol', total_tokens: 100, actual_cost: -1 }];
  assert.equal(estimateSolTokens(rows, 10).usdPerMillion, null);
  const huge = estimateSolTokens([{ model: 'gpt-6.1-sol', total_tokens: 1_000_000, actual_cost: 0.000001 }], Number.MAX_VALUE);
  assert.equal(huge.remainingTokens, null);
});

test('maps upstream errors without leaking their bodies or secrets', async () => {
  for (const [status, code] of [[401, 'INVALID_KEY'], [403, 'ACCESS_DENIED'], [429, 'RATE_LIMITED'], [500, 'PROVIDER_UNAVAILABLE'], [302, 'PROVIDER_UNAVAILABLE']]) {
    await assert.rejects(fetchBalance('test-only-placeholder', {
      fetchImpl: async () => Response.json({ message: 'secret echoed by upstream' }, { status }),
    }), failure => failure.code === code && !failure.message.includes('secret'));
  }
  await assert.rejects(fetchBalance('test-only-placeholder', {
    fetchImpl: async () => { throw new Error('test-only-placeholder must not leak'); },
  }), { code: 'PROVIDER_UNAVAILABLE' });
});

test('rejects invalid JSON, HTML pages, and oversized upstream responses', async () => {
  for (const response of [
    new Response('<html>Cloudflare</html>', { headers: { 'Content-Type': 'text/html' } }),
    new Response('{broken', { headers: { 'Content-Type': 'application/json' } }),
    new Response(' '.repeat(524289), { headers: { 'Content-Type': 'application/json' } }),
  ]) {
    await assert.rejects(fetchBalance('test-only-placeholder', { fetchImpl: async () => response }), { code: 'INVALID_RESPONSE' });
  }
});

test('times out hanging provider calls', async () => {
  await assert.rejects(fetchBalance('test-only-placeholder', {
    timeoutMs: 15,
    fetchImpl: async (_url, { signal }) => new Promise((resolve, reject) => {
      // Keep the test event loop alive; AbortSignal.timeout intentionally does not.
      const timer = setTimeout(resolve, 1000);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    }),
  }), { code: 'PROVIDER_TIMEOUT', status: 504 });
});
