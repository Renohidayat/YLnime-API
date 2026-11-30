const BASE_URL = "https://ylnime.com";

const IS_VERCEL = Boolean(process.env.VERCEL);

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// Keep Vercel serverless execution safely inside the 10s Hobby timeout budget
const TIMEOUT = IS_VERCEL ? 4000 : 10000;

const DEFAULT_HEADERS = {
  "User-Agent": USER_AGENT,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
  "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
  Referer: "https://www.google.com/",
};

const RETRY_CONFIG = {
  maxRetries: IS_VERCEL ? 1 : 3,
  backoffMs: 200,
};

const CACHE_MAX_SIZE = 500;

module.exports = {
  BASE_URL,
  baseUrl: BASE_URL,
  IS_VERCEL,
  USER_AGENT,
  TIMEOUT,
  DEFAULT_HEADERS,
  RETRY_CONFIG,
  CACHE_MAX_SIZE,
};
