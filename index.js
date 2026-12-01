const express = require("express");
const cors = require("cors");
const compression = require("compression");
const route = require("./src/router/route");
const { createRateLimiter } = require("./src/helper/rateLimiter");

const app = express();

app.set("trust proxy", 1);
app.set("query parser", "simple");
app.disable("x-powered-by");

const allowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors(
    allowedOrigins.length > 0
      ? { origin: allowedOrigins }
      : undefined
  )
);
app.use(compression());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  next();
});
app.use(createRateLimiter());
app.use(
  "/api/v1/proxy-image",
  createRateLimiter({
    maxRequests: Number(process.env.PROXY_RATE_LIMIT_MAX || 90),
  })
);
app.use(route);

// Global error handler
app.use((err, req, res, next) => {
  console.error("[GlobalError]", err.stack || err.message);
  if (!res.headersSent) {
    res.status(500).json({
      status: false,
      message: "Internal server error",
      data: null,
    });
  }
});

// 404 fallback
app.all("*", (req, res) => {
  res.status(404).json({
    status: false,
    message: "Not Found",
    data: null,
  });
});

const port = process.env.SERVER_PORT || process.env.PORT || 8000;

if (require.main === module) {
  app.listen(port, "0.0.0.0", () => {
    console.log(`YLnime API running on port ${port}`);
  });
}

module.exports = app;
