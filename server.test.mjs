import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createWaveServer } from './server.mjs';

let server;
let origin;
let upstreamCalls = 0;
let upstream = async () => Response.json({ mode: 'unrestricted', isValid: true, balance: 42.125, unit: 'USD' });

before(async () => {
  server = createWaveServer({ fetchImpl: (...args) => { upstreamCalls++; return upstream(...args); }, requestLimit: 100 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('serves the English login and success screens', async () => {
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /lang="en"/);
  assert.match(html, /id="api-key"[^>]+type="password"/);
  assert.match(html, /id="success-view"[^>]+hidden/);
  assert.match(html, /id="balance-view"[^>]+hidden/);
  assert.match(html, /id="tokens-amount"/);
  assert.match(html, /1M tokens =/);
  assert.doesNotMatch(html, /id="balance-currency"/);
  assert.match(html, /Signed in/);
  assert.match(html, /data-language="en"/);
  assert.match(html, /data-language="ru"/);
});

test('serves all local assets', async () => {
  for (const path of ['/styles.css', '/app.js', '/favicon.svg', '/fonts/MontserratVariable.woff2', '/fonts/Montserrat-OFL.txt']) {
    assert.equal((await fetch(origin + path)).status, 200, path);
  }
});

test('self-hosts the UI font and preserves the original wave wordmark typography', async () => {
  const response = await fetch(origin + '/fonts/MontserratVariable.woff2');
  assert.equal(response.headers.get('content-type'), 'font/woff2');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), 'wOF2');
  const css = await (await fetch(origin + '/styles.css')).text();
  assert.match(css, /font-family: 'Montserrat', Arial, Helvetica, sans-serif/);
  assert.match(css, /src: url\('\.\/fonts\/MontserratVariable\.woff2'\)/);
  const wordmark = css.match(/\.wordmark\s*\{([^}]+)\}/)?.[1];
  assert.ok(wordmark);
  for (const property of [
    'font-family: Arial, Helvetica, sans-serif;',
    'font-size: clamp(56px, 11vw, 76px);',
    'font-weight: 900;', 'letter-spacing: -5px;', 'line-height: 1;', 'margin: 0 0 38px;',
  ]) assert.ok(wordmark.includes(property), property);
  const html = await (await fetch(origin)).text();
  assert.match(html, /rel="preload" href="\.\/fonts\/MontserratVariable\.woff2"/);
  const license = await (await fetch(origin + '/fonts/Montserrat-OFL.txt')).text();
  assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(license, /Montserrat/);
});

test('allows only same-origin connections and blocks form submissions through CSP', async () => {
  const response = await fetch(origin);
  const policy = response.headers.get('content-security-policy');
  assert.match(policy, /connect-src 'self'/);
  assert.doesNotMatch(policy, /https:/);
  assert.match(policy, /form-action 'none'/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('does not expose repository files', async () => {
  for (const path of ['/.git/config', '/package.json', '/server.mjs', '/provider.mjs', '/README.md', '/provider.test.mjs']) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
});

test('rejects POST without processing credentials', async () => {
  const response = await fetch(origin, { method: 'POST', body: 'test-only-placeholder' });
  assert.equal(response.status, 405);
});

test('supports HEAD without a body', async () => {
  const response = await fetch(origin, { method: 'HEAD' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});

function postBalance(body = { apiKey: 'test-only-placeholder' }, extraHeaders = {}) {
  return fetch(origin + '/api/balance', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
}

test('returns real upstream money fields only, never the key or cookies', async () => {
  const response = await postBalance();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  const body = await response.json();
  assert.equal(body.amount, 42.125);
  assert.equal(body.kind, 'wallet');
  assert.doesNotMatch(JSON.stringify(body), /placeholder|apiKey|Bearer/);
});

test('returns a derived SOL token estimate without exposing raw model history', async () => {
  const previous = upstream;
  upstream = async () => Response.json({
    mode: 'unrestricted', isValid: true, balance: 30, unit: 'USD',
    model_stats: [{ model: 'gpt-6.1-sol', total_tokens: 2_000_000, actual_cost: 6, cost: 100 }],
  });
  try {
    const response = await postBalance();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.tokenEstimate.usdPerMillion, 3);
    assert.equal(body.tokenEstimate.remainingTokens, 10_000_000);
    assert.equal(body.tokenEstimate.basis, 'observed_spending');
    assert.equal(body.model_stats, undefined);
  } finally { upstream = previous; }
});

test('blocks cross-site requests, missing origins, and non-JSON forms before upstream access', async () => {
  const before = upstreamCalls;
  assert.equal((await postBalance(undefined, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(origin + '/api/balance', { method: 'POST' })).status, 403);
  assert.equal((await postBalance(undefined, { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await postBalance(undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal(upstreamCalls, before);
});

test('rejects empty, malformed, oversized, and control-character keys locally', async () => {
  const before = upstreamCalls;
  for (const body of [{}, null, { apiKey: '' }, { apiKey: 123 }, { apiKey: 'bad\r\nheader' }, { apiKey: 'x'.repeat(513) }]) {
    assert.equal((await postBalance(body)).status, 400);
  }
  assert.equal((await postBalance({ apiKey: 'x'.repeat(3000) })).status, 413);
  const malformed = await fetch(origin + '/api/balance', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{broken',
  });
  assert.equal(malformed.status, 400);
  assert.equal(upstreamCalls, before);
});

test('does not accept keys in GET requests or query parameters', async () => {
  assert.equal((await fetch(origin + '/api/balance')).status, 405);
  const response = await fetch(origin + '/api/balance?apiKey=test-only-placeholder', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 400);
});

test('does not treat rejected provider keys as successful sign-ins', async () => {
  const previous = upstream;
  upstream = async () => Response.json({ message: 'test-only-placeholder' }, { status: 401 });
  try {
    const response = await postBalance();
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { code: 'INVALID_KEY' } });
  } finally { upstream = previous; }
});

test('limits upstream traffic instead of creating an open request relay', async () => {
  const limited = createWaveServer({ requestLimit: 1, fetchImpl: async () => Response.json({ mode: 'unrestricted', isValid: true, balance: 0 }) });
  limited.listen(0, '127.0.0.1');
  await once(limited, 'listening');
  const base = `http://127.0.0.1:${limited.address().port}`;
  const options = { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: 'test-only-placeholder' }) };
  try {
    assert.equal((await fetch(base + '/api/balance', options)).status, 200);
    const response = await fetch(base + '/api/balance', options);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '15');
  } finally { await new Promise(resolve => limited.close(resolve)); }
});
