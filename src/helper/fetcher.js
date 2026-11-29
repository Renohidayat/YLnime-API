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

/**
 * Fetch HTML page with retry, backoff, Cloudflare detection, and in-memory cache.
 * @param {string} url Target URL
 * @param {number} ttlSeconds Cache TTL in seconds
 * @returns {Promise<string>} HTML content
 */
async function fetchPage(url, ttlSeconds = 600) {
  const cached = getCached(url);
  if (cached && cached.isFresh) {
    return cached.html;
  }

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
        // Avoid retrying deterministic 4xx client errors other than 408/429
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
        const err = new Error(
          "Source is temporarily unavailable (anti-bot)"
        );
        err.noRetry = true;
        throw err;
      }

      if (html.trim().length < 100) {
        throw new Error("Failed to fetch data from source");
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

  const message =
    lastError &&
    (lastError.message.startsWith("Source returned HTTP") ||
      lastError.message.startsWith("Source is temporarily unavailable"))
      ? lastError.message
      : "Failed to fetch data from source";

  console.error(
    `[fetchPage] Failed for ${url}:`,
    lastError ? lastError.message : "Unknown error"
  );
  throw new Error(message);
}

module.exports = { fetchPage };
