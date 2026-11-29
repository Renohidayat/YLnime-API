const axios = require("axios");
const { BASE_URL, USER_AGENT, TIMEOUT, RETRY_CONFIG } = require("../constant/config");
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

function getApiInfo(req, res) {
  try {
    return res.status(200).json({
      status: true,
      message: "success",
      data: {
        name: "YLnime Anime REST API",
        version: "1.0.0",
        endpoints: {
          info: "/",
          ongoing: "/api/v1/ongoing",
          completed: "/api/v1/completed",
          movie: "/api/v1/movie",
          latest: "/api/v1/latest",
          schedule: "/api/v1/schedule",
          search: "/api/v1/search/:query",
          animeList: "/api/v1/anime-list",
          genres: "/api/v1/genres",
          genreAnime: "/api/v1/genres/:genre",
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
    parsedUrl = new URL(imageUrl);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("Invalid protocol");
    }
  } catch {
    return res.status(400).json({
      status: false,
      message: "Invalid image URL",
      data: null,
    });
  }

  if (isPrivateOrLocalHost(parsedUrl.hostname)) {
    return res.status(400).json({
      status: false,
      message: "Disallowed image host",
      data: null,
    });
  }

  try {
    let lastError = null;
    for (let attempt = 1; attempt <= RETRY_CONFIG.maxRetries; attempt++) {
      try {
        const response = await axios.get(parsedUrl.toString(), {
          responseType: "stream",
          timeout: TIMEOUT,
          maxRedirects: 3,
          maxContentLength: 10 * 1024 * 1024,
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
      }

      if (attempt < RETRY_CONFIG.maxRetries) {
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
  getOngoing: handleEndpoint(
    "getOngoing",
    () => scrapeOngoing(),
    "Failed to fetch ongoing anime"
  ),
  getCompleted: handleEndpoint(
    "getCompleted",
    (req) => scrapeCompleted(req.query.page),
    "Failed to fetch completed anime"
  ),
  getMovie: handleEndpoint(
    "getMovie",
    () => scrapeMovie(),
    "Failed to fetch movie anime"
  ),
  getLatest: handleEndpoint(
    "getLatest",
    (req) => scrapeLatest(req.query.page),
    "Failed to fetch latest anime"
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
    () => scrapeAnimeList(),
    "Failed to fetch anime list"
  ),
  getGenres: handleEndpoint(
    "getGenres",
    () => scrapeGenres(),
    "Failed to fetch genres"
  ),
  getAnimeByGenre: handleEndpoint(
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
};
