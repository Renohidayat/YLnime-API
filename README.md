# YLnime-API

Stateless Node.js and Express REST API that parses server-rendered anime pages from `ylnime.com` into JSON, proxies external poster images with SSRF checks, and runs scheduled Firebase Cloud Messaging notifications for new episodes and newly completed series.

## Response format

All JSON endpoints return a consistent envelope:

```json
{
  "status": true,
  "message": "success",
  "data": {}
}
```

Paginated endpoints (`/api/v1/completed`, `/api/v1/latest`, `/api/v1/genres/:genre`) include a `pagination` object alongside `data`. Error responses return `status: false`, a descriptive `message`, and `data: null`.

## Endpoints

### System

| Method | Path | Cache | Description |
| --- | --- | --- | --- |
| `GET` | `/` | None | API metadata and endpoint index |
| `GET` | `/health` | `no-store` | Uptime and runtime environment (`node` or `vercel`) |

### Catalog and discovery

| Method | Path | Cache TTL | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/ongoing` | 10 min | Ongoing anime list; supports `?refresh=1` |
| `GET` | `/api/v1/completed` | 10 min | Completed catalog; supports `?page=` |
| `GET` | `/api/v1/recently-completed` | 30 min | Newly finished ex-ongoing series; supports `?refresh=1` |
| `GET` | `/api/v1/movie` | 10 min | Anime movies catalog |
| `GET` | `/api/v1/latest` | 10 min | Latest episode releases; supports `?page=` and `?refresh=1` |
| `GET` | `/api/v1/popular` | 10 min | Top viewed titles (`?period=` tab filter) |
| `GET` | `/api/v1/top-views` | 10 min | Alias for `/api/v1/popular` |
| `GET` | `/api/v1/search/:query` | 10 min | Search series by keyword |

### Metadata, streams, and media

| Method | Path | Cache TTL | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/recommendations` | 1 hour | Featured recommendations |
| `GET` | `/api/v1/schedule` | 1 hour | Weekly release schedule; supports `?refresh=1` |
| `GET` | `/api/v1/anime-list` | 1 hour | Alphabetical directory (`?letter=A-Z` or `#`) |
| `GET` | `/api/v1/genres` | 1 hour | Available genre slugs and labels |
| `GET` | `/api/v1/genres/:genre` | 1 hour | Filter catalog by genre slug (`?page=`) |
| `GET` | `/api/v1/detail/:slug` | 1 hour | Series synopsis, metadata, and episode list (`?refresh=1`) |
| `GET` | `/api/v1/episode/:slug/:episodeId` | 1 hour | Episode stream and download links (`?reso=360p\|480p\|720p\|1080p`) |
| `GET` | `/api/v1/proxy-image` | 7 days | Image proxy via `?url=` with SSRF IP filtering |
| `GET` / `POST` | `/api/v1/cron/notify` | None | Triggers notifier (`?dry=1` supported); requires `CRON_SECRET` |

## Caching, rate limits, and security

- **In-memory cache (`src/helper/fetcher.js`, `src/helper/cacheMiddleware.js`):** Stores up to 500 entries, skips empty or failed payloads, deduplicates concurrent in-flight fetches, bypasses stale entries when `?refresh=1` is passed, and falls back to cached HTML on upstream network failure.
- **Rate limiting (`src/helper/rateLimiter.js`):** Per-IP sliding window (`180` requests/min globally by default, `90` requests/min on `/api/v1/proxy-image`), returning HTTP `429` with `Retry-After`.
- **Proxy SSRF guard (`src/controller/animeController.js`):** Resolves hostnames and blocks loopback, link-local, CGNAT, and private IPv4/IPv6 ranges before fetching images.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `SERVER_PORT` | `8000` | HTTP listen port when running locally |
| `CORS_ORIGINS` | Open (`*`) | Comma-separated allowed origins |
| `RATE_LIMIT_MAX` | `180` | Max requests per minute per IP |
| `PROXY_RATE_LIMIT_MAX` | `90` | Max image proxy requests per minute per IP |
| `CRON_SECRET` | Unset | Shared secret accepted via `Bearer`, `x-cron-secret`, or `?secret=` on `/api/v1/cron/notify` |
| `FIREBASE_SERVICE_ACCOUNT` | Unset | JSON credentials required by `scripts/notify.js` and `/api/v1/cron/notify` |
| `YLNIME_API_BASE_URL` | `https://ylnime-api.vercel.app` | Base URL for `scripts/notify.js` outside in-process Vercel runs |

## Notification scheduler

Episode release tracking runs through two paths backed by `scripts/notify.js` and Firestore state (`system/anime_notifier_state`):

1. **HTTP Cron (`/api/v1/cron/notify`):** Invoked by external schedulers such as Google Apps Script every 15 minutes using `CRON_SECRET`. Supports `?dry=1` for verification without writing to Firestore or sending FCM messages.
2. **GitHub Actions (`.github/workflows/anime-notify.yml`):** Hourly scheduled job running `node scripts/notify.js` on Node 22 using the `FIREBASE_SERVICE_ACCOUNT` repository secret.

## Local setup and deployment

```bash
npm install
npm test
npm start
```

Tests run via Node's built-in test runner (`node --test tests/*.test.js`), covering HTML parsing, cache behavior, rate limiting, SSRF checks, and notification diffing without hitting live Firestore. Deployment targets Vercel Serverless Functions via `vercel.json` (`@vercel/node`), with fetch timeouts automatically tightened when `VERCEL` is set.
