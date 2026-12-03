# Wave — your space

A minimal black-and-white Xingchi API balance viewer with a centered glass API key bar, bold typography, and EN / РУ language switching.

**Live site:** [wave-api-token.onrender.com](https://wave-api-token.onrender.com/)

UI typography uses the locally bundled Montserrat variable font (`fonts/MontserratVariable.woff2`; SIL Open Font License in `fonts/Montserrat-OFL.txt`). The `wave.` wordmark keeps its original Arial/Helvetica font, size, weight, and spacing.

## Run

Requires Node.js 22 LTS. No dependencies to install.

```sh
npm start
```

Open `http://127.0.0.1:5173`.

## GitHub and public hosting

Publishing this repository does not by itself publish a working balance viewer. GitHub Pages serves static files and cannot run this app's Node.js `/api/balance` backend. The provider currently rejects browser CORS preflights from the GitHub Pages origin, so the page cannot safely replace the backend with a direct browser request.

Local startup remains loopback-only. The repository includes a Render Blueprint (`render.yaml`) for one free Node.js web service, with no database or stored API keys. It runs the tests before deployment and deploys updates from `main`.

To publish, sign in to Render, create a Blueprint from this GitHub repository, and review the service's free plan before deploying. Render supplies `RENDER_EXTERNAL_URL`; the app uses that exact HTTPS origin for Host/Origin checks and only then binds to `0.0.0.0`. Do not set an API key in Render: each visitor enters their own key on the page. A custom HTTPS domain can be configured with `PUBLIC_ORIGIN`.

The public service uses Render-managed HTTPS and is connected to this repository. Do not publish credentials or use a third-party public CORS proxy to forward API keys. Free services can sleep when idle, so the first visit can take longer.

## Important

Enter a Xingchi API key yourself. The same-origin backend makes a read-only request to `https://api.xingchiapi.com/v1/usage?days=1` with Bearer authentication. A successful provider response opens a brief “Signed in” animation, followed by the glass balance screen. Invalid keys no longer open the success screen.

The screen automatically refreshes every 15 seconds while signed in, without overlapping requests. Temporary failures keep the last known balance and its original update timestamp visible, mark it stale, and retry. Rejected or forbidden keys stop refreshing; sign out to enter another key.

Wallet balances, key quotas, rate-window allowances, and subscription allowances are labelled separately in USD. Missing values are shown as unavailable, never as a fabricated zero. Unlimited subscriptions are labelled explicitly.

## GPT 6.1 SOL token estimate

The balance screen shows **Est. tokens** next to the dollar balance, and **1M tokens = $…** in place of the old `USD` label. It stays in the same monochrome glass design, with animated counters, staggered entrance animations, a subtle moving highlight, and reduced-motion support. English remains the default UI language; the existing optional EN / РУ switch is preserved.

The estimate uses this key's recent `model_stats` returned by the same read-only `/v1/usage` request:

- Match GPT 6.1 SOL only, including provider-prefixed and date-versioned names. Do not mix other models or fast variants.
- Use `actual_cost` (deducted spend), not the list-price `cost` or upstream `account_cost`.
- Use the provider's `total_tokens` as-is, without adding cached tokens again.
- Observed dollars per million = summed actual cost / summed tokens × 1,000,000.
- Estimated tokens remaining = floor(max(balance, 0) / observed dollars per million × 1,000,000).

This is an **observed blended estimate**, not a fixed provider tariff or a guaranteed token allowance. Future input/output/cache mix, context size, pricing, or discounts can change the effective rate. No public list price is silently substituted. Missing model history or only zero-cost history shows a dash and an explanatory note, never a made-up rate or infinite tokens. Both figures refresh with the balance every 15 seconds; no additional provider requests or model calls are made.

## Key handling

- The key is sent to the same-origin backend (loopback locally, HTTPS on Render) and then only to the fixed Xingchi HTTPS endpoint. The hosting provider necessarily handles this encrypted connection and runs the backend. Redirects are not followed. There are no model calls or purchases.
- The input is cleared immediately on submission. For automatic updates, the key remains only in the page's JavaScript memory until sign-out, reload, or navigation; the backend holds it only during each request.
- The app never writes keys to files, logs, URLs, cookies, localStorage, sessionStorage, or environment variables. No third-party scripts, externally hosted fonts, or analytics are loaded.
- The backend checks Host and Origin, accepts bounded JSON bodies only, applies timeouts and request limits, and never exposes raw provider error bodies. Browser connections are restricted to the same origin by CSP.
- This is an API-key balance viewer, not a multi-user account system. It creates no login accounts or server sessions. Public mode pins a configured HTTPS origin; unconfigured startup stays on `127.0.0.1`. Request limits (30 requests per minute, at most four in flight) are shared by the service instance, so this configuration targets light use, not high-traffic production. Public hosting still requires a trusted hosting account and operational security review.

## Checks

```sh
npm test
```

Automated tests use synthetic keys and mock provider responses; they never send real keys. A live account balance can only be verified after you enter your own key. The integration follows the provider's public `/key-usage` frontend and the upstream Sub2API `GatewayHandler.Usage` response schema.

## Files

- `index.html` — markup and accessible form controls.
- `styles.css` — layout, glass effects, responsive styles, and reduced-motion support.
- `app.js` — key verification, animated transitions, live polling, and language switching.
- `server.mjs` — same-origin backend, loopback by default and explicitly configured for HTTPS hosting.
- `render.yaml` — free Render service configuration with tests and GitHub auto-deploys.
- `provider.mjs` — fixed-destination, read-only provider request and balance normalization.
- `*.test.mjs` — local automated checks with mocked upstream responses.
