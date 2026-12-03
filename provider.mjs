// Only this fixed HTTPS destination ever receives a key. Never follow redirects.
export const USAGE_ENDPOINT = 'https://api.xingchiapi.com/v1/usage?days=1';

export class ProviderError extends Error {
  constructor(code, status = 502) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isSolModel(model) {
  if (typeof model !== 'string') return false;
  const name = model.trim().toLowerCase().split('/').pop().replace(/\s+/g, '-');
  // Do not mix Astra, Terra, other releases, or differently priced fast variants.
  return /^gpt-?6\.1-sol(?:-\d{4}-\d{2}-\d{2})?$/.test(name);
}

export function estimateSolTokens(modelStats, balanceAmount) {
  let sampleTokens = 0;
  let sampleCost = 0;
  if (Array.isArray(modelStats)) {
    for (const row of modelStats) {
      if (!row || !isSolModel(row.model) || !Number.isSafeInteger(row.total_tokens) ||
          row.total_tokens <= 0 || number(row.actual_cost) === null || row.actual_cost < 0) continue;
      // total_tokens already includes the provider's input/output/cache accounting.
      // actual_cost is the amount deducted, not list-price cost or upstream cost.
      sampleTokens += row.total_tokens;
      sampleCost += row.actual_cost;
    }
  }
  const result = {
    model: 'GPT 6.1 SOL', basis: 'observed_spending', status: 'no_history',
    usdPerMillion: null, remainingTokens: null,
  };
  if (!Number.isSafeInteger(sampleTokens) || !Number.isFinite(sampleCost) || sampleTokens <= 0) return result;
  if (sampleCost <= 0) return { ...result, status: 'no_paid_history' };
  const usdPerMillion = sampleCost / sampleTokens * 1_000_000;
  if (!Number.isFinite(usdPerMillion) || usdPerMillion <= 0) return result;
  const remaining = number(balanceAmount) === null ? null : Math.floor(Math.max(0, balanceAmount) / usdPerMillion * 1_000_000);
  return {
    ...result, status: 'ready', usdPerMillion,
    remainingTokens: Number.isSafeInteger(remaining) ? remaining : null,
  };
}

// Based on the provider's own /key-usage screen and its /v1/usage response.
// Missing balances are never replaced with zero; allowances are not wallets.
export function normalizeUsage(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ProviderError('INVALID_RESPONSE');
  }
  if (data.isValid === false) throw new ProviderError('INVALID_KEY', 401);
  if (data.isValid !== true || !['unrestricted', 'quota_limited'].includes(data.mode)) {
    throw new ProviderError('INVALID_RESPONSE');
  }
  if ((data.unit && data.unit !== 'USD') || (data.quota?.unit && data.quota.unit !== 'USD')) {
    throw new ProviderError('INVALID_RESPONSE');
  }

  let kind = 'unavailable';
  let amount = null;
  if (data.mode === 'quota_limited') {
    if (number(data.quota?.remaining) !== null) {
      kind = 'quota';
      amount = Math.max(0, data.quota.remaining);
    } else if (Array.isArray(data.rate_limits)) {
      const windows = data.rate_limits.filter(item =>
        item && ['5h', '1d', '7d'].includes(item.window) && number(item.remaining) !== null);
      const tightest = windows.sort((a, b) => a.remaining - b.remaining)[0];
      if (tightest) {
        kind = `window_${tightest.window}`;
        amount = Math.max(0, tightest.remaining);
      }
    }
  } else if (number(data.balance) !== null) {
    kind = 'wallet';
    amount = data.balance;
  } else if (data.subscription && typeof data.subscription === 'object') {
    kind = 'subscription';
    // The provider returns the minimum remaining allowance across all periods.
    if (number(data.remaining) !== null && data.remaining >= 0) {
      amount = data.remaining;
    } else if (data.remaining === -1) {
      kind = 'unlimited';
    }
  }

  return {
    kind, amount, currency: 'USD', updatedAt: new Date().toISOString(),
    tokenEstimate: estimateSolTokens(data.model_stats, amount),
  };
}

export async function fetchBalance(apiKey, { fetchImpl = fetch, signal, timeoutMs = 8000 } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetchImpl(USAGE_ENDPOINT, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      cache: 'no-store',
      signal: requestSignal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new ProviderError('INVALID_KEY', 401);
      if (response.status === 403) throw new ProviderError('ACCESS_DENIED', 403);
      if (response.status === 429) throw new ProviderError('RATE_LIMITED', 429);
      throw new ProviderError('PROVIDER_UNAVAILABLE');
    }
    if (!response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      throw new ProviderError('INVALID_RESPONSE');
    }
    // Discard raw history and identity fields; return balance and a derived estimate.
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 524288) {
        await reader.cancel();
        throw new ProviderError('INVALID_RESPONSE');
      }
      chunks.push(Buffer.from(value));
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new ProviderError('INVALID_RESPONSE'); }
    return normalizeUsage(data);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (timeout.aborted) throw new ProviderError('PROVIDER_TIMEOUT', 504);
    // Do not expose raw errors or upstream bodies: they could contain secrets.
    throw new ProviderError('PROVIDER_UNAVAILABLE');
  }
}
