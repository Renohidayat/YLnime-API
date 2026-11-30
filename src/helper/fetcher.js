const axios = require("axios");
const http = require("http");
const https = require("https");
const {
  TIMEOUT,
  DEFAULT_HEADERS,
  RETRY_CONFIG,
  CACHE_MAX_SIZE,
} = require("../constant/config");

const httpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 25,
  timeout: TIMEOUT,
});

const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 25,
  timeout: TIMEOUT,
});

const cache = new Map();
const inFlight = new Map();

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  return {
    html: entry.html,
    isFresh: Date.now() < entry.expireAt,
  };
}

function setCached(key, html, ttlSeconds) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= CACHE_MAX_SIZE) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }

  cache.set(key, {
    html,
    expireAt: Date.now() + ttlSeconds * 1000,
  });
}

function isCloudflareChallenge(html) {
  return (
    html.includes("<title>Just a moment...</title>") ||
    html.includes("Just a moment...") ||
    html.includes("cf-browser-verification")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function performFetchWithRetry(url, ttlSeconds, cached) {
  const maxAttempts = RETRY_CONFIG.maxRetries + 1;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await axios.get(url, {
        timeout: TIMEOUT,
        httpAgent,
        httpsAgent,
        headers: DEFAULT_HEADERS,
        validateStatus: () => true,
      });

      if (response.status !== 200) {
        const err = new Error(`Source returned HTTP ${response.status}`);
        err.statusCode = 502;
        if (
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          response.status !== 429
        ) {
          err.noRetry = true;
        }
        throw err;
      }

      const html =
        typeof response.data === "string"
          ? response.data
          : String(response.data || "");

      if (isCloudflareChallenge(html)) {
        const err = new Error("Source is temporarily unavailable (anti-bot)");
        err.statusCode = 503;
        err.noRetry = true;
        throw err;
      }

      if (html.trim().length < 100) {
        const err = new Error("Failed to fetch data from source");
        err.statusCode = 502;
        throw err;
      }

      setCached(url, html, ttlSeconds);
      return html;
    } catch (error) {
      lastError = error;
      if (error.noRetry || attempt >= maxAttempts) {
        break;
      }
      await sleep(RETRY_CONFIG.backoffMs * attempt);
    }
  }

  if (cached && cached.html) {
    console.warn(`[fetchPage] Network failed for ${url}, serving stale cache.`);
    return cached.html;
  }

  const isKnownSourceError =
    lastError &&
    (lastError.message.startsWith("Source returned HTTP") ||
      lastError.message.startsWith("Source is temporarily unavailable"));

  const finalErr = new Error(
    isKnownSourceError ? lastError.message : "Failed to fetch data from source"
  );
  finalErr.statusCode =
    (lastError && lastError.statusCode) ||
    (lastError && lastError.code === "ECONNABORTED" ? 504 : 502);

  console.error(
    `[fetchPage] Failed for ${url}:`,
    lastError ? lastError.message : "Unknown error"
  );
  throw finalErr;
}

/**
 * Fetch HTML page with in-flight deduplication, retry, backoff,
 * Cloudflare detection, and in-memory cache.
 * @param {string} url Target URL
 * @param {number} ttlSeconds Cache TTL in seconds
 * @returns {Promise<string>} HTML content
 */
async function fetchPage(url, ttlSeconds = 600, options = {}) {
  const forceRefresh = Boolean(options && options.forceRefresh);
  const cached = forceRefresh ? null : getCached(url);
  if (cached && cached.isFresh) {
    return cached.html;
  }

  // Coalesce concurrent requests for the same URL to protect upstream rate limits
  if (!forceRefresh && inFlight.has(url)) {
    return inFlight.get(url);
  }

  const promise = performFetchWithRetry(url, ttlSeconds, cached).finally(() => {
    inFlight.delete(url);
  });

  inFlight.set(url, promise);
  return promise;
}

function evictFetchCache(url) {
  cache.delete(url);
}

function clearFetchCache() {
  cache.clear();
  inFlight.clear();
}

module.exports = {
  fetchPage,
  evictFetchCache,
  clearFetchCache,
  isCloudflareChallenge,
};
