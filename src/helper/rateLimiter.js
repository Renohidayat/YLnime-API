const MAX_TRACKED_IPS = 2000;

/**
 * Lightweight zero-dependency sliding-window rate limiter per client IP.
 * Protects upstream origin and serverless quota against automated bursts.
 */
function createRateLimiter({
  windowMs = 60 * 1000,
  maxRequests = Number(process.env.RATE_LIMIT_MAX || 180),
} = {}) {
  const buckets = new Map();

  return function rateLimiter(req, res, next) {
    if (req.path === "/health" || req.path === "/") {
      return next();
    }

    // Rely on Express's trusted `req.ip` (governed by `app.set("trust proxy", 1)`)
    // instead of trusting client-spoofable leftmost X-Forwarded-For headers.
    const rawIp = String(req.ip || req.socket?.remoteAddress || "unknown").trim();
    const ip = rawIp || "unknown";

    const now = Date.now();
    let timestamps = buckets.get(ip);
    if (!timestamps) {
      if (buckets.size >= MAX_TRACKED_IPS) {
        const oldestKey = buckets.keys().next().value;
        buckets.delete(oldestKey);
      }
      timestamps = [];
      buckets.set(ip, timestamps);
    }

    while (timestamps.length > 0 && now - timestamps[0] >= windowMs) {
      timestamps.shift();
    }

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] || now;
      const retryAfterSec = Math.max(
        1,
        Math.ceil((windowMs - (now - oldest)) / 1000)
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        status: false,
        message: "Too many requests, please retry shortly",
        data: null,
      });
    }

    timestamps.push(now);
    return next();
  };
}

module.exports = { createRateLimiter };
