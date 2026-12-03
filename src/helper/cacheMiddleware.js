const { CACHE_MAX_SIZE } = require("../constant/config");

const responseCache = new Map();

function canonicalCacheKey(rawUrl) {
  const input = String(rawUrl || "/");
  const qIndex = input.indexOf("?");
  if (qIndex === -1) return `__express__${input}`;

  const pathPart = input.slice(0, qIndex);
  const params = new URLSearchParams(input.slice(qIndex + 1));
  params.delete("refresh");
  params.delete("_t");
  const qs = params.toString();
  return `__express__${qs ? `${pathPart}?${qs}` : pathPart}`;
}

function setResponseCacheEntry(key, body, durationInSeconds) {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= CACHE_MAX_SIZE) {
    const oldestKey = responseCache.keys().next().value;
    responseCache.delete(oldestKey);
  }

  responseCache.set(key, {
    data: body,
    expireAt: Date.now() + durationInSeconds * 1000,
  });
}

function hasEmptyPayload(body) {
  if (!body || body.status !== true) return true;
  if (body.data === null || body.data === undefined) return true;
  if (Array.isArray(body.data) && body.data.length === 0) return true;
  if (
    typeof body.data === "object" &&
    !Array.isArray(body.data) &&
    Object.keys(body.data).length === 0
  ) {
    return true;
  }
  return false;
}

/**
 * Express middleware to cache successful JSON GET responses in memory.
 * @param {number} durationInSeconds Cache TTL in seconds
 */
function cacheMiddleware(durationInSeconds = 600) {
  return (req, res, next) => {
    if (req.method !== "GET") {
      return next();
    }

    const forceRefresh =
      req.query &&
      (req.query.refresh === "1" || req.query.refresh === "true");

    const key = canonicalCacheKey(req.originalUrl || req.url);
    const cachedEntry = forceRefresh ? null : responseCache.get(key);

    const edgeTtl = Math.max(60, Math.floor(durationInSeconds));
    const swrTtl = Math.min(86400, edgeTtl * 2);
    const cacheControlValue = `public, max-age=${edgeTtl}, s-maxage=${edgeTtl}, stale-while-revalidate=${swrTtl}`;

    if (cachedEntry && Date.now() < cachedEntry.expireAt) {
      res.set("Cache-Control", cacheControlValue);
      return res.status(200).json(cachedEntry.data);
    }

    const originalJson = res.json.bind(res);

    res.json = function cachedJson(body) {
      if (res.statusCode === 200 && !hasEmptyPayload(body)) {
        setResponseCacheEntry(key, body, durationInSeconds);
      }

      if (forceRefresh) {
        res.set("Cache-Control", "no-store, no-cache, must-revalidate");
        return originalJson(body);
      }

      if (res.statusCode === 200 && !hasEmptyPayload(body)) {
        res.set("Cache-Control", cacheControlValue);
      }

      return originalJson(body);
    };

    return next();
  };
}

function clearResponseCache() {
  responseCache.clear();
}

module.exports = cacheMiddleware;
module.exports.clearResponseCache = clearResponseCache;
module.exports.hasEmptyPayload = hasEmptyPayload;
module.exports.canonicalCacheKey = canonicalCacheKey;
