const axios = require("axios");
const crypto = require("crypto");
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");
const {
  BASE_URL,
  USER_AGENT,
  TIMEOUT,
  RETRY_CONFIG,
  IS_VERCEL,
} = require("../constant/config");
const { scrapeOngoing } = require("../scraper/ongoing");
const { scrapeCompleted } = require("../scraper/completed");
const { scrapeRecentlyCompleted } = require("../scraper/recentlyCompleted");
const { scrapeMovie } = require("../scraper/movie");
const { scrapeLatest } = require("../scraper/latest");
const { scrapeSchedule } = require("../scraper/schedule");
const { scrapeSearch } = require("../scraper/search");
const { scrapeAnimeList } = require("../scraper/animeList");
const { scrapeGenres, scrapeAnimeByGenre } = require("../scraper/genre");
const { scrapeDetail } = require("../scraper/detail");
const { scrapeEpisode } = require("../scraper/episode");
const { scrapeRecommendations } = require("../scraper/recommendation");
const { scrapePopular } = require("../scraper/popular");

function handleEndpoint(name, fetcherFn, fallbackMessage) {
  return async function controller(req, res) {
    try {
      const data = await fetcherFn(req);
      return res.status(200).json({
        status: true,
        message: "success",
        data,
      });
    } catch (error) {
      console.error(`[${name}]`, error.message);
      if (!res.headersSent) {
        const statusCode = error.statusCode || 500;
        const message =
          statusCode >= 400 && statusCode < 500
            ? error.message || fallbackMessage
            : fallbackMessage;
        return res.status(statusCode).json({
          status: false,
          message,
          data: null,
        });
      }
    }
  };
}

function handlePaginatedEndpoint(name, fetcherFn, fallbackMessage) {
  return async function controller(req, res) {
    try {
      const { items, pagination } = await fetcherFn(req);
      return res.status(200).json({
        status: true,
        message: "success",
        data: items,
        pagination,
      });
    } catch (error) {
      console.error(`[${name}]`, error.message);
      if (!res.headersSent) {
        const statusCode = error.statusCode || 500;
        const message =
          statusCode >= 400 && statusCode < 500
            ? error.message || fallbackMessage
            : fallbackMessage;
        return res.status(statusCode).json({
          status: false,
          message,
          data: null,
        });
      }
    }
  };
}

function getApiInfo(req, res) {
  try {
    return res.status(200).json({
      status: true,
      message: "success",
      data: {
        name: "YLnime Anime REST API",
        version: "1.1.0",
        endpoints: {
          info: "/",
          health: "/health",
          ongoing: "/api/v1/ongoing",
          completed: "/api/v1/completed?page=1",
          recentlyCompleted: "/api/v1/recently-completed",
          movie: "/api/v1/movie",
          latest: "/api/v1/latest?page=1",
          popular: "/api/v1/popular?period=all",
          recommendations: "/api/v1/recommendations",
          schedule: "/api/v1/schedule",
          search: "/api/v1/search/:query",
          animeList: "/api/v1/anime-list?letter=A",
          genres: "/api/v1/genres",
          genreAnime: "/api/v1/genres/:genre?page=1",
          detail: "/api/v1/detail/:slug",
          episode: "/api/v1/episode/:slug/:episodeId",
          proxyImage: "/api/v1/proxy-image?url={imageUrl}",
        },
      },
    });
  } catch (error) {
    console.error("[getApiInfo]", error.message);
    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: "Internal server error",
        data: null,
      });
    }
  }
}

function getHealth(req, res) {
  res.set("Cache-Control", "no-store");
  return res.status(200).json({
    status: true,
    message: "ok",
    data: {
      uptime_seconds: Math.floor(process.uptime()),
      environment: IS_VERCEL ? "vercel" : "node",
    },
  });
}

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  return (
    a === 0 || // 0.0.0.0/8 "this network"
    a === 10 || // 10.0.0.0/8 private
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT & cloud metadata
    a === 127 || // 127.0.0.0/8 loopback
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local / IMDS
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF / TEST-NET-1
    (a === 192 && b === 168) || // 192.168.0.0/16 private
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  );
}

function expandIpv6Hextets(ip) {
  const clean = ip.split("%")[0].toLowerCase();
  const v4DottedMatch = clean.match(/:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  let working = clean;
  if (v4DottedMatch) {
    const v4 = v4DottedMatch[1].split(".").map(Number);
    if (v4.some((n) => n < 0 || n > 255)) return null;
    const h1 = ((v4[0] << 8) | v4[1]).toString(16);
    const h2 = ((v4[2] << 8) | v4[3]).toString(16);
    working = clean.slice(0, clean.length - v4DottedMatch[1].length) + `${h1}:${h2}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [
    ...left,
    ...Array(Math.max(0, missing)).fill("0"),
    ...right,
  ];
  if (full.length !== 8) return null;
  return full.map((h) => Number.parseInt(h, 16));
}

function isPrivateIp(ipStr) {
  const ip = String(ipStr || "").trim().split("%")[0];
  const family = net.isIP(ip);
  if (family === 4) {
    return isPrivateIpv4(ip);
  }
  if (family === 6) {
    const hextets = expandIpv6Hextets(ip);
    if (!hextets) return true;

    const allZeroExceptLast = hextets.slice(0, 7).every((h) => h === 0);
    // Unspecified :: or loopback ::1
    if (allZeroExceptLast && (hextets[7] === 0 || hextets[7] === 1)) {
      return true;
    }

    // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
    const isV4Mapped =
      hextets.slice(0, 5).every((h) => h === 0) &&
      (hextets[5] === 0xffff || hextets[5] === 0x0000);
    if (isV4Mapped) {
      const a = (hextets[6] >> 8) & 0xff;
      const b = hextets[6] & 0xff;
      const c = (hextets[7] >> 8) & 0xff;
      const d = hextets[7] & 0xff;
      return isPrivateIpv4(`${a}.${b}.${c}.${d}`);
    }

    // NAT64 prefix 64:ff9b::/96 -> extract embedded IPv4
    if (
      hextets[0] === 0x0064 &&
      hextets[1] === 0xff9b &&
      hextets.slice(2, 6).every((h) => h === 0)
    ) {
      const a = (hextets[6] >> 8) & 0xff;
      const b = hextets[6] & 0xff;
      const c = (hextets[7] >> 8) & 0xff;
      const d = hextets[7] & 0xff;
      return isPrivateIpv4(`${a}.${b}.${c}.${d}`);
    }

    const first = hextets[0];
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && hextets[1] === 0x0db8) return true; // 2001:db8::/32 doc
    return false;
  }
  return true;
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  if (net.isIP(host.split("%")[0]) !== 0) {
    return isPrivateIp(host);
  }
  return false;
}

function validateExternalUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const err = new Error("Invalid image URL");
    err.statusCode = 400;
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error("Invalid image URL");
    err.statusCode = 400;
    throw err;
  }
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    const err = new Error("Disallowed image port");
    err.statusCode = 400;
    throw err;
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    const err = new Error("Disallowed image host");
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

function createSsrfSafeLookup() {
  return function safeLookup(hostname, options, callback) {
    let opts = options;
    let cb = callback;
    if (typeof opts === "function") {
      cb = opts;
      opts = {};
    }

    if (isPrivateOrLocalHost(hostname)) {
      const err = new Error("Disallowed image host");
      err.statusCode = 400;
      err.noRetry = true;
      return cb(err);
    }

    dns.lookup(hostname, { all: true }, (lookupErr, addresses) => {
      if (lookupErr) return cb(lookupErr);
      if (!Array.isArray(addresses) || addresses.length === 0) {
        return cb(new Error("Host resolution returned no addresses"));
      }
      for (const entry of addresses) {
        if (isPrivateIp(entry.address)) {
          const err = new Error("Disallowed image host");
          err.statusCode = 400;
          err.noRetry = true;
          return cb(err);
        }
      }

      const preferredFamily = opts && opts.family;
      const picked = preferredFamily
        ? addresses.find((a) => a.family === preferredFamily) || addresses[0]
        : addresses[0];
      if (opts && opts.all) {
        return cb(null, [picked]);
      }
      return cb(null, picked.address, picked.family);
    });
  };
}

async function proxyImage(req, res) {
  try {
    const rawParam = req.query.url;
    if (typeof rawParam !== "string") {
      return res.status(400).json({
        status: false,
        message: "Invalid url query parameter",
        data: null,
      });
    }

    const imageUrl = rawParam.trim();
    if (!imageUrl || imageUrl.length > 2048) {
      return res.status(400).json({
        status: false,
        message: "Missing or invalid url query parameter",
        data: null,
      });
    }

    let parsedUrl;
    try {
      parsedUrl = validateExternalUrl(imageUrl);
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        status: false,
        message: err.statusCode ? err.message : "Invalid image URL",
        data: null,
      });
    }

    const safeLookup = createSsrfSafeLookup();
    const httpAgent = new http.Agent({ lookup: safeLookup });
    const httpsAgent = new https.Agent({ lookup: safeLookup });

    const maxAttempts = IS_VERCEL ? 2 : RETRY_CONFIG.maxRetries;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await axios.get(parsedUrl.toString(), {
          responseType: "stream",
          timeout: TIMEOUT,
          maxRedirects: 3,
          maxContentLength: 10 * 1024 * 1024,
          httpAgent,
          httpsAgent,
          beforeRedirect: (options) => {
            const proto = String(options.protocol || "").toLowerCase();
            if (proto && proto !== "http:" && proto !== "https:") {
              const err = new Error("Invalid redirect protocol");
              err.statusCode = 400;
              err.noRetry = true;
              throw err;
            }
            const portStr = options.port ? String(options.port) : "";
            if (portStr && portStr !== "80" && portStr !== "443") {
              const err = new Error("Disallowed image port");
              err.statusCode = 400;
              err.noRetry = true;
              throw err;
            }
            if (isPrivateOrLocalHost(options.hostname || "")) {
              const err = new Error("Disallowed image host");
              err.statusCode = 400;
              err.noRetry = true;
              throw err;
            }
          },
          headers: {
            Referer: `${BASE_URL}/`,
            "User-Agent": USER_AGENT,
          },
          validateStatus: () => true,
        });

        const rawContentType = String(
          response.headers["content-type"] || ""
        ).toLowerCase();
        const baseMime = rawContentType.split(";")[0].trim();

        if (response.status === 200 && ALLOWED_IMAGE_MIMES.has(baseMime)) {
          res.set("Cache-Control", "public, max-age=604800, immutable");
          res.set("X-Content-Type-Options", "nosniff");
          res.set("Content-Security-Policy", "default-src 'none'; sandbox");
          res.set("Cross-Origin-Resource-Policy", "cross-origin");
          res.set("Content-Type", baseMime);
          response.data.on("error", (streamErr) => {
            console.error("[proxyImage] Stream error:", streamErr.message);
            if (!res.headersSent) {
              res.status(502).json({
                status: false,
                message: "Failed to stream image",
                data: null,
              });
            } else {
              res.end();
            }
          });
          return response.data.pipe(res);
        }

        if (response.data && typeof response.data.destroy === "function") {
          response.data.destroy();
        }

        if (response.status === 200 && !ALLOWED_IMAGE_MIMES.has(baseMime)) {
          return res.status(400).json({
            status: false,
            message: "Target URL does not point to a supported image",
            data: null,
          });
        }

        lastError = new Error(`Image host returned HTTP ${response.status}`);
      } catch (err) {
        lastError = err;
        if (err.noRetry) {
          return res.status(err.statusCode || 400).json({
            status: false,
            message: err.message,
            data: null,
          });
        }
      }

      if (attempt < maxAttempts) {
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_CONFIG.backoffMs * attempt)
        );
      }
    }

    console.error("[proxyImage]", lastError ? lastError.message : "Not found");
    if (!res.headersSent) {
      return res.status(404).json({
        status: false,
        message: "Image not found",
        data: null,
      });
    }
  } catch (error) {
    console.error("[proxyImage]", error.message);
    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: "Failed to proxy image",
        data: null,
      });
    }
  }
}

function isRefreshRequested(req) {
  return Boolean(
    req &&
      req.query &&
      (req.query.refresh === "1" || req.query.refresh === "true")
  );
}

let activeNotifyPromise = null;

function constantTimeSecretMatch(provided, expected) {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash("sha256").update(String(provided)).digest();
  const hashB = crypto.createHash("sha256").update(String(expected)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function triggerCronNotify(req, res) {
  res.set("Cache-Control", "no-store");
  try {
    const expectedSecret = String(process.env.CRON_SECRET || "").trim();
    if (!expectedSecret) {
      return res.status(503).json({
        status: false,
        message: "CRON_SECRET is not configured on this server",
        data: null,
      });
    }

    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const provided =
      bearer ||
      String(req.headers["x-cron-secret"] || "").trim() ||
      String((req.query && req.query.secret) || "").trim();

    if (!constantTimeSecretMatch(provided, expectedSecret)) {
      return res.status(401).json({
        status: false,
        message: "Unauthorized cron trigger",
        data: null,
      });
    }

    if (!String(process.env.FIREBASE_SERVICE_ACCOUNT || "").trim()) {
      return res.status(503).json({
        status: false,
        message: "FIREBASE_SERVICE_ACCOUNT is not configured on this server",
        data: null,
      });
    }

    const dryRun = Boolean(req.query && req.query.dry === "1");
    if (!activeNotifyPromise) {
      const { run } = require("../../scripts/notify");
      const { clearResponseCache } = require("../helper/cacheMiddleware");
      activeNotifyPromise = run({ dryRun, inProcess: true })
        .then((resData) => {
          if (!dryRun && resData && resData.sentCount > 0) {
            clearResponseCache();
          }
          return resData;
        })
        .finally(() => {
          activeNotifyPromise = null;
        });
    }
    const result = await activeNotifyPromise;
    return res.status(200).json({
      status: true,
      message: "success",
      data: result || { ok: true },
    });
  } catch (error) {
    console.error("[triggerCronNotify]", error.message);
    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: "Failed to run anime notifier",
        data: null,
      });
    }
  }
}

module.exports = {
  getApiInfo,
  getHealth,
  getOngoing: handleEndpoint(
    "getOngoing",
    (req) => scrapeOngoing({ forceRefresh: isRefreshRequested(req) }),
    "Failed to fetch ongoing anime"
  ),
  getCompleted: handlePaginatedEndpoint(
    "getCompleted",
    (req) => scrapeCompleted(req.query.page),
    "Failed to fetch completed anime"
  ),
  getRecentlyCompleted: handleEndpoint(
    "getRecentlyCompleted",
    (req) => scrapeRecentlyCompleted({ forceRefresh: isRefreshRequested(req) }),
    "Failed to fetch recently completed anime"
  ),
  getMovie: handleEndpoint(
    "getMovie",
    () => scrapeMovie(),
    "Failed to fetch movie anime"
  ),
  getLatest: handlePaginatedEndpoint(
    "getLatest",
    (req) => scrapeLatest(req.query.page, { forceRefresh: isRefreshRequested(req) }),
    "Failed to fetch latest anime"
  ),
  getPopular: handleEndpoint(
    "getPopular",
    (req) => scrapePopular(req.query.period),
    "Failed to fetch popular anime"
  ),
  getRecommendations: handleEndpoint(
    "getRecommendations",
    () => scrapeRecommendations(),
    "Failed to fetch recommended anime"
  ),
  getSchedule: handleEndpoint(
    "getSchedule",
    (req) => scrapeSchedule({ forceRefresh: isRefreshRequested(req) }),
    "Failed to fetch release schedule"
  ),
  getSearch: handleEndpoint(
    "getSearch",
    (req) => scrapeSearch(req.params.query),
    "Failed to search anime"
  ),
  getAnimeList: handleEndpoint(
    "getAnimeList",
    (req) => scrapeAnimeList(req.query.letter || req.query.l),
    "Failed to fetch anime list"
  ),
  getGenres: handleEndpoint(
    "getGenres",
    () => scrapeGenres(),
    "Failed to fetch genres"
  ),
  getAnimeByGenre: handlePaginatedEndpoint(
    "getAnimeByGenre",
    (req) => scrapeAnimeByGenre(req.params.genre, req.query.page),
    "Failed to fetch anime by genre"
  ),
  getDetail: handleEndpoint(
    "getDetail",
    (req) =>
      scrapeDetail(req.params.slug, { forceRefresh: isRefreshRequested(req) }),
    "Failed to fetch anime detail"
  ),
  getEpisode: handleEndpoint(
    "getEpisode",
    (req) =>
      scrapeEpisode(req.params.slug, req.params.episodeId, req.query.reso),
    "Failed to fetch episode detail"
  ),
  proxyImage,
  isPrivateOrLocalHost,
  triggerCronNotify,
};
