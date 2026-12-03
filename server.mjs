import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fetchBalance, ProviderError } from './provider.mjs';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/fonts/InterVariable.woff2', ['fonts/InterVariable.woff2', 'font/woff2']],
  ['/fonts/OFL.txt', ['fonts/OFL.txt', 'text/plain; charset=utf-8']],
  ['/fonts/MontserratVariable.woff2', ['fonts/MontserratVariable.woff2', 'font/woff2']],
  ['/fonts/Montserrat-OFL.txt', ['fonts/Montserrat-OFL.txt', 'text/plain; charset=utf-8']],
]);

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'self'",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function json(res, status, data, extraHeaders = {}) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 2048) {
        if (!tooLarge) reject(new ProviderError('REQUEST_TOO_LARGE', 413));
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ProviderError('INVALID_REQUEST', 400)); }
    });
    req.on('error', () => reject(new ProviderError('INVALID_REQUEST', 400)));
  });
}

function normalizePublicOrigin(value) {
  if (value === null || value === undefined || value === '') return null;
  let url;
  try { url = new URL(value); } catch { throw new Error('Public origin must be an HTTPS origin.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Public origin must be an HTTPS origin.');
  }
  return url.origin;
}

export function deploymentConfig(env = {}) {
  const publicOrigin = normalizePublicOrigin(env.PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL);
  if (env.RENDER === 'true' && !publicOrigin) throw new Error('Render public URL is missing.');
  const port = Number(env.PORT || 5173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid server port.');
  return { publicOrigin, port, host: publicOrigin ? '0.0.0.0' : '127.0.0.1' };
}

export function createWaveServer({ fetchImpl = fetch, timeoutMs = 8000, requestLimit = 30, publicOrigin = null } = {}) {
  const expectedPublicOrigin = normalizePublicOrigin(publicOrigin);
  const publicHost = expectedPublicOrigin ? new URL(expectedPublicOrigin).host : null;
  let recentRequests = [];
  let activeRequests = 0;
  const server = createServer(async (req, res) => {
    const port = server.address()?.port;
    const hosts = publicHost ? [publicHost] : [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host)) {
      json(res, 403, { error: { code: 'FORBIDDEN_ORIGIN' } });
      return;
    }
    if (expectedPublicOrigin) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    let url;
    try { url = new URL(req.url, `http://${req.headers.host}`); }
    catch {
      json(res, 400, { error: { code: 'INVALID_REQUEST' } });
      return;
    }
    if (url.pathname === '/api/balance') {
      if (req.method !== 'POST') {
        json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED' } }, { Allow: 'POST' });
        return;
      }
      // Pin the public HTTPS origin; never trust client-supplied forwarding headers.
      const expectedOrigin = expectedPublicOrigin || `http://${req.headers.host}`;
      if (req.headers.origin !== expectedOrigin ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        req.resume();
        json(res, 403, { error: { code: 'FORBIDDEN_ORIGIN' } });
        return;
      }
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json' || url.search) {
        req.resume();
        json(res, 400, { error: { code: 'INVALID_REQUEST' } });
        return;
      }
      const now = Date.now();
      recentRequests = recentRequests.filter(time => time > now - 60000);
      if (recentRequests.length >= requestLimit || activeRequests >= 4) {
        req.resume();
        json(res, 429, { error: { code: 'RATE_LIMITED' } }, { 'Retry-After': '15' });
        return;
      }
      recentRequests.push(now);
      activeRequests++;
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      try {
        const body = await readBody(req);
        const key = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!key || key.length > 512 || !/^[\x21-\x7e]+$/.test(key)) {
          throw new ProviderError('INVALID_REQUEST', 400);
        }
        // No sessions, files, cookies, logs, or environment variables hold the key.
        const balance = await fetchBalance(key, { fetchImpl, signal: controller.signal, timeoutMs });
        json(res, 200, balance);
      } catch (error) {
        const safe = error instanceof ProviderError ? error : new ProviderError('PROVIDER_UNAVAILABLE');
        json(res, safe.status, { error: { code: safe.code } });
      } finally {
        activeRequests--;
      }
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD' });
      res.end();
      return;
    }
    const entry = files.get(url.pathname);
    if (!entry) {
      res.writeHead(404, headers);
      res.end('Not found');
      return;
    }
    try {
      const data = await readFile(new URL(entry[0], import.meta.url));
      res.writeHead(200, { ...headers, 'Content-Type': entry[1] });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(500, headers);
      res.end('Unable to load page');
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = deploymentConfig(process.env);
  const server = createWaveServer({ publicOrigin: config.publicOrigin });
  server.listen(config.port, config.host, () => {
    console.log(`Wave is ready at ${config.publicOrigin || `http://127.0.0.1:${server.address().port}`}`);
  });
}
