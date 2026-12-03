const express = require("express");
const cacheMiddleware = require("../helper/cacheMiddleware");
const controller = require("../controller/animeController");

const router = express.Router();

// Info and health endpoints
router.get("/", controller.getApiInfo);
router.get("/health", controller.getHealth);

// Dynamic endpoints (10 minutes cache)
router.get("/api/v1/ongoing", cacheMiddleware(600), controller.getOngoing);
router.get("/api/v1/completed", cacheMiddleware(600), controller.getCompleted);
router.get(
  "/api/v1/recently-completed",
  cacheMiddleware(1800),
  controller.getRecentlyCompleted
);
router.get("/api/v1/movie", cacheMiddleware(600), controller.getMovie);
router.get("/api/v1/latest", cacheMiddleware(600), controller.getLatest);
router.get("/api/v1/popular", cacheMiddleware(600), controller.getPopular);
router.get("/api/v1/top-views", cacheMiddleware(600), controller.getPopular);
router.get("/api/v1/search/:query", cacheMiddleware(600), controller.getSearch);

// Static / slower-changing endpoints (1 hour cache)
router.get(
  "/api/v1/recommendations",
  cacheMiddleware(3600),
  controller.getRecommendations
);
router.get("/api/v1/schedule", cacheMiddleware(3600), controller.getSchedule);
router.get("/api/v1/anime-list", cacheMiddleware(3600), controller.getAnimeList);
router.get("/api/v1/genres", cacheMiddleware(3600), controller.getGenres);
router.get(
  "/api/v1/genres/:genre",
  cacheMiddleware(3600),
  controller.getAnimeByGenre
);
router.get("/api/v1/detail/:slug", cacheMiddleware(3600), controller.getDetail);
router.get(
  "/api/v1/episode/:slug/:episodeId",
  cacheMiddleware(3600),
  controller.getEpisode
);

// Image proxy endpoint (sets 7-day Cache-Control header in handler)
router.get("/api/v1/proxy-image", controller.proxyImage);

// Authenticated notifier endpoint for external / Vercel HTTP cron schedulers
router.get("/api/v1/cron/notify", controller.triggerCronNotify);
router.post("/api/v1/cron/notify", controller.triggerCronNotify);

module.exports = router;
