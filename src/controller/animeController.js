const axios = require("axios");
const {
  BASE_URL,
  USER_AGENT,
  TIMEOUT,
  RETRY_CONFIG,
  IS_VERCEL,
} = require("../constant/config");
const { scrapeOngoing } = require("../scraper/ongoing");
const { scrapeCompleted } = require("../scraper/completed");
const { scrapeMovie } = require("../scraper/movie");
const { scrapeLatest } = require("../scraper/latest");
const { scrapeSchedule } = require("../scraper/schedule");
const { scrapeSearch } = require("../scraper/search");
const { scrapeAnimeList } = require("../scraper/animeList");
const { scrapeGenres, scrapeAnimeByGenre } = require("../scraper/genre");
const { scrapeDetail } = require("../scraper/detail");
const { scrapeEpisode } = require("../scraper/episode");
const { scrapeRecommendations } = require("../scraper/recommendation");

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
        return res.status(statusCode).json({
          status: false,
          message: error.message || fallbackMessage,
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
        return res.status(statusCode).json({
          status: false,
          message: error.message || fallbackMessage,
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
          movie: "/api/v1/movie",
          latest: "/api/v1/latest?page=1",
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
        message: error.message || "Internal server error",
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

function isPrivateOrLocalHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }

  if (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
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
  if (isPrivateOrLocalHost(parsed.hostname)) {
    const err = new Error("Disallowed image host");
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

async function proxyImage(req, res) {
  const imageUrl = (req.query.url || "").trim();
  if (!imageUrl) {
    return res.status(400).json({
      status: false,
      message: "Missing url query parameter",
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

  try {
    const maxAttempts = IS_VERCEL ? 2 : RETRY_CONFIG.maxRetries;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await axios.get(parsedUrl.toString(), {
          responseType: "stream",
          timeout: TIMEOUT,
          maxRedirects: 3,
          maxContentLength: 10 * 1024 * 1024,
          beforeRedirect: (options) => {
            const targetHost = options.hostname || "";
            if (isPrivateOrLocalHost(targetHost)) {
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

        const contentType = String(
          response.headers["content-type"] || ""
        ).toLowerCase();

        if (response.status === 200 && contentType.startsWith("image/")) {
          res.set("Cache-Control", "public, max-age=604800, immutable");
          res.set("X-Content-Type-Options", "nosniff");
          res.set("Content-Type", contentType);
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

        if (response.status === 200 && !contentType.startsWith("image/")) {
          return res.status(400).json({
            status: false,
            message: "Target URL does not point to an image",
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

module.exports = {
  getApiInfo,
  getHealth,
  getOngoing: handleEndpoint(
    "getOngoing",
    () => scrapeOngoing(),
    "Failed to fetch ongoing anime"
  ),
  getCompleted: handlePaginatedEndpoint(
    "getCompleted",
    (req) => scrapeCompleted(req.query.page),
    "Failed to fetch completed anime"
  ),
  getMovie: handleEndpoint(
    "getMovie",
    () => scrapeMovie(),
    "Failed to fetch movie anime"
  ),
  getLatest: handlePaginatedEndpoint(
    "getLatest",
    (req) => scrapeLatest(req.query.page),
    "Failed to fetch latest anime"
  ),
  getRecommendations: handleEndpoint(
    "getRecommendations",
    () => scrapeRecommendations(),
    "Failed to fetch recommended anime"
  ),
  getSchedule: handleEndpoint(
    "getSchedule",
    () => scrapeSchedule(),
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
    (req) => scrapeDetail(req.params.slug),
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
};
