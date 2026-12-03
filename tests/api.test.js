const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const axios = require("axios");
const cheerio = require("cheerio");

const {
  extractQueryParam,
  toAbsoluteUrl,
  parsePageNumber,
  parseAnimeCards,
  parsePagination,
} = require("../src/helper/parser");
const {
  fetchPage,
  clearFetchCache,
  isCloudflareChallenge,
} = require("../src/helper/fetcher");
const cacheMiddleware = require("../src/helper/cacheMiddleware");
const { clearResponseCache } = require("../src/helper/cacheMiddleware");
const {
  scrapeEpisode,
  decodeYlStreamLink,
  classifyStreamType,
} = require("../src/scraper/episode");
const { scrapeDetail } = require("../src/scraper/detail");
const {
  scrapeRecentlyCompleted,
  parseIndonesianDateMs,
} = require("../src/scraper/recentlyCompleted");
const { scrapePopular } = require("../src/scraper/popular");
const {
  cleanAnimeSearchTitle,
  extractAnilistIdFromThumb,
  pickBestAniListMedia,
  enrichPopularBanners,
  clearBannerCache,
} = require("../src/helper/bannerArtwork");
const { isPrivateOrLocalHost } = require("../src/controller/animeController");
const { createRateLimiter } = require("../src/helper/rateLimiter");
const { BASE_URL } = require("../src/constant/config");
const app = require("../index");

test("parser helpers handle query params, absolute URLs, Cover alt fallback, and pagination", () => {
  assert.equal(
    extractQueryParam("index.php?series=1piece-sub-indo", "series"),
    "1piece-sub-indo"
  );
  assert.equal(extractQueryParam("invalid-no-query", "series"), "");
  assert.equal(
    toAbsoluteUrl("?series=one&reso=720p"),
    `${BASE_URL}/?series=one&reso=720p`
  );
  assert.equal(parsePageNumber(undefined), 1);
  assert.equal(parsePageNumber("2"), 2);
  assert.throws(() => parsePageNumber("0"), { statusCode: 400 });
  assert.throws(() => parsePageNumber("abc"), { statusCode: 400 });

  const html = `
    <div class="card h-100">
      <div class="card-img-wrapper">
        <img src="https://img.test/a.jpg" class="card-img-top" alt="Cover">
        <a href="?series=naruto-fixed" class="stretched-link"></a>
      </div>
      <div class="card-body"><h6 class="card-title">Naruto</h6></div>
    </div>
    <a href="completed.php?page=1">Sebelumnya</a>
    <a href="completed.php?page=3">Berikutnya</a>
  `;
  const $ = cheerio.load(html);
  const cards = parseAnimeCards($, null, { includeDay: false });
  assert.deepEqual(cards, [
    { title: "Naruto", slug: "naruto-fixed", thumb: "https://img.test/a.jpg" },
  ]);
  assert.deepEqual(parsePagination($, 2), {
    current_page: 2,
    has_prev: true,
    has_next: true,
    prev_page: 1,
    next_page: 3,
  });
});

test("fetcher deduplicates concurrent requests, detects Cloudflare, and serves stale cache on outage", async () => {
  clearFetchCache();
  const originalGet = axios.get;
  const padding = "x".repeat(120);
  let callCount = 0;

  try {
    // 1. Concurrent deduplication
    axios.get = async () => {
      callCount++;
      await new Promise((r) => setTimeout(r, 20));
      return { status: 200, data: `<html><body>${padding}</body></html>` };
    };

    const [a, b] = await Promise.all([
      fetchPage("https://example.test/dedup", 1),
      fetchPage("https://example.test/dedup", 1),
    ]);
    assert.equal(callCount, 1);
    assert.equal(a, b);

    // 2. Stale cache fallback after TTL expires and upstream returns 500
    await new Promise((r) => setTimeout(r, 1100));
    axios.get = async () => ({ status: 500, data: "Server Error" });
    const stale = await fetchPage("https://example.test/dedup", 1);
    assert.match(stale, /<html>/);

    // 3. Cloudflare challenge detection
    assert.equal(isCloudflareChallenge("<title>Just a moment...</title>"), true);
    axios.get = async () => ({
      status: 200,
      data: "<html><title>Just a moment...</title>cf-browser-verification</html>",
    });
    await assert.rejects(() => fetchPage("https://example.test/cf", 60), {
      message: "Source is temporarily unavailable (anti-bot)",
      statusCode: 503,
    });
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});

test("scrapeDetail and scrapeEpisode parse rich metadata and return 404 on missing pages", async () => {
  clearFetchCache();
  const originalGet = axios.get;

  try {
    axios.get = async (url) => {
      if (url.includes("episode=missing")) {
        return {
          status: 200,
          data: `<html><head><title>One Piece | YLnime</title></head><body><ol class="breadcrumb"><li id="ylBcEp">Episode</li></ol><h3 id="ylJudulEp">One Piece - YLnime</h3>${" ".repeat(120)}</body></html>`,
        };
      }
      if (url.includes("episode=ep-8")) {
        return {
          status: 200,
          data: `
            <html><head><title>Nonton Demo Episode 8 Sub Indo</title></head><body>
              <ol class="breadcrumb"><li><a href="index.php?series=demo">Demo Anime</a></li><li id="ylBcEp">Episode 8</li></ol>
              <h3 id="ylJudulEp">Demo Anime Episode 8 - YLnime</h3>
              <a href="?series=demo&episode=ep-7">Prev Ep</a>
              <a href="?series=demo&episode=ep-9">Next Ep</a>
              <a class="yl-reso-btn" href="?series=demo&episode=ep-8&reso=360p">360p</a>
              <a class="yl-reso-btn active" href="?series=demo&episode=ep-8&reso=720p">720p</a>
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }
      if (url.includes("series=demo")) {
        return {
          status: 200,
          data: `
            <html><body>
              <div class="col-md-9">
                <h1>Demo Anime</h1>
                <span class="text-success fw-bold fs-6">Ongoing</span>
                <span class="border border-secondary px-2 py-1">TV</span>
                <span class="text-muted small">2026</span>
                <p class="text-light">Sinopsis demo.</p>
                <a href="index.php?search=Action">Action,</a>
                <a href="?series=demo&episode=ep-8"><span>Episode 8</span><small class="text-muted">29 November, 2026</small></a>
              </div>
              <img class="img-fluid" src="https://cdn.myanimelist.net/images/anime/1.jpg">
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        data: `<html><body><div>Homepage</div>${" ".repeat(120)}</body></html>`,
      };
    };

    const detail = await scrapeDetail("demo");
    assert.equal(detail.title, "Demo Anime");
    assert.equal(detail.status, "Ongoing");
    assert.equal(detail.type, "TV");
    assert.deepEqual(detail.genres, ["Action"]);
    assert.equal(detail.episode_count, 1);

    await assert.rejects(() => scrapeDetail("missing-series"), {
      statusCode: 404,
    });

    const ep = await scrapeEpisode("demo", "ep-8");
    assert.equal(ep.title, "Demo Anime Episode 8");
    assert.equal(ep.series_title, "Demo Anime");
    assert.equal(ep.episode_label, "Episode 8");
    assert.equal(ep.active_resolution, "720p");
    assert.equal(
      ep.streaming_links["720p"],
      `${BASE_URL}/?series=demo&episode=ep-8&reso=720p`
    );
    assert.deepEqual(ep.navigation, {
      prev_episode_id: "ep-7",
      next_episode_id: "ep-9",
    });

    await assert.rejects(() => scrapeEpisode("demo", "missing"), {
      statusCode: 404,
    });
    await assert.rejects(() => scrapeEpisode("demo", "ep-8", "4k"), {
      statusCode: 400,
    });
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});

test("SSRF host checks, health endpoint, and cacheMiddleware work as expected", async () => {
  assert.equal(isPrivateOrLocalHost("127.0.0.1"), true);
  assert.equal(isPrivateOrLocalHost("169.254.169.254"), true);
  assert.equal(isPrivateOrLocalHost("192.168.1.1"), true);
  assert.equal(isPrivateOrLocalHost("100.100.100.200"), true);
  assert.equal(isPrivateOrLocalHost("localhost"), true);
  assert.equal(isPrivateOrLocalHost("foo.localhost."), true);
  assert.equal(isPrivateOrLocalHost("::"), true);
  assert.equal(isPrivateOrLocalHost("::ffff:7f00:1"), true);
  assert.equal(isPrivateOrLocalHost("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrLocalHost("fe90::1"), true);
  assert.equal(isPrivateOrLocalHost("ff02::1"), true);
  assert.equal(isPrivateOrLocalHost("cdn.myanimelist.net"), false);

  clearResponseCache();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal(health.headers.get("x-frame-options"), "DENY");
    assert.equal(health.headers.get("x-powered-by"), null);
    const healthJson = await health.json();
    assert.equal(healthJson.status, true);

    const badProxy = await fetch(
      `${base}/api/v1/proxy-image?url=${encodeURIComponent(
        "http://169.254.169.254/latest"
      )}`
    );
    assert.equal(badProxy.status, 400);
    const badProxyJson = await badProxy.json();
    assert.equal(badProxyJson.message, "Disallowed image host");

    const badMappedV6 = await fetch(
      `${base}/api/v1/proxy-image?url=${encodeURIComponent(
        "http://[::ffff:127.0.0.1]/secret"
      )}`
    );
    assert.equal(badMappedV6.status, 400);

    const badPort = await fetch(
      `${base}/api/v1/proxy-image?url=${encodeURIComponent(
        "https://cdn.myanimelist.net:8443/a.jpg"
      )}`
    );
    assert.equal(badPort.status, 400);

    const badCreds = await fetch(
      `${base}/api/v1/proxy-image?url=${encodeURIComponent(
        "https://user:pass@cdn.myanimelist.net/a.jpg"
      )}`
    );
    assert.equal(badCreds.status, 400);

    const badPage = await fetch(`${base}/api/v1/completed?page=abc`);
    assert.equal(badPage.status, 400);

    const badLetter = await fetch(`${base}/api/v1/anime-list?letter=12`);
    assert.equal(badLetter.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("cacheMiddleware skips empty arrays and caches non-empty 200 responses", () => {
  clearResponseCache();
  const mw = cacheMiddleware(60);

  let sent = [];
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    set(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(body) {
      sent.push(body);
      return body;
    },
  });

  // 1. Empty array should not be cached
  const res1 = makeRes();
  let nextCount = 0;
  mw({ method: "GET", originalUrl: "/empty" }, res1, () => {
    nextCount++;
  });
  res1.json({ status: true, message: "success", data: [] });
  mw({ method: "GET", originalUrl: "/empty" }, makeRes(), () => {
    nextCount++;
  });
  assert.equal(nextCount, 2);

  // 2. Non-empty array should be cached
  const res2 = makeRes();
  mw({ method: "GET", originalUrl: "/ok" }, res2, () => {
    nextCount++;
  });
  res2.json({ status: true, message: "success", data: [{ title: "X" }] });
  mw({ method: "GET", originalUrl: "/ok" }, makeRes(), () => {
    nextCount++;
  });
  assert.equal(nextCount, 3);
  clearResponseCache();
});

test("scrapeEpisode decodes ylBuka direct streams per resolution cleanly", async () => {
  clearFetchCache();
  const originalGet = axios.get;
  const encodeYl = (raw) =>
    "~" + Buffer.from(raw.split("").reverse().join(""), "utf8").toString("base64");

  try {
    const mp4720a = encodeYl("https://s3.animeverse.id/ep1-720a.mp4");
    const mp4720b = encodeYl("https://s3.animeverse.id/ep1-720b.mp4");
    const mp4360 = encodeYl("https://sjkt.animekita.org/ro/ep1-360");
    const pd360 = encodeYl("https://pixeldrain.com/api/file/abc123?download");

    axios.get = async (url) => {
      if (url.includes("reso=360p")) {
        return {
          status: 200,
          data: `
            <html><head><title>Nonton Demo Episode 1</title></head><body>
              <ol class="breadcrumb"><li><a href="index.php?series=demo">Demo</a></li><li id="ylBcEp">Episode 1</li></ol>
              <h3 id="ylJudulEp">Demo Episode 1 - YLnime</h3>
              <a class="yl-reso-btn active" href="?series=demo&episode=ep-1&reso=360p">360p</a>
              <a class="yl-reso-btn" href="?series=demo&episode=ep-1&reso=720p">720p</a>
              <script>const streams = ylBuka([{"reso":"360p","link":"${pd360}"},{"reso":"360p","link":"${mp4360}"}]);</script>
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        data: `
          <html><head><title>Nonton Demo Episode 1</title></head><body>
            <ol class="breadcrumb"><li><a href="index.php?series=demo">Demo</a></li><li id="ylBcEp">Episode 1</li></ol>
            <h3 id="ylJudulEp">Demo Episode 1 - YLnime</h3>
            <a class="yl-reso-btn" href="?series=demo&episode=ep-1&reso=360p">360p</a>
            <a class="yl-reso-btn active" href="?series=demo&episode=ep-1&reso=720p">720p</a>
            <script>const streams = ylBuka([{"reso":"720p","link":"${mp4720a}"},{"reso":"720p","link":"${mp4720b}"}]);</script>
            ${" ".repeat(120)}
          </body></html>
        `,
      };
    };

    assert.equal(decodeYlStreamLink(mp4720a), "https://s3.animeverse.id/ep1-720a.mp4");
    assert.equal(classifyStreamType("https://sjkt.animekita.org/ro/123"), "mp4");
    assert.equal(classifyStreamType("https://cdn.test/video.m3u8?token=x"), "hls");

    const ep = await scrapeEpisode("demo", "ep-1");
    assert.equal(ep.has_direct_stream, true);
    assert.equal(ep.preferred_stream.quality, "720p");
    assert.equal(ep.preferred_stream.type, "mp4");
    assert.equal(ep.video_sources["720p"].length, 2);
    assert.equal(ep.video_sources["720p"][0].server, "Server Utama (s3) #1");
    assert.equal(ep.video_sources["720p"][1].server, "Server Utama (s3) #2");
    assert.equal(ep.video_sources["360p"][0].type, "mp4");
    assert.equal(ep.video_sources["360p"][0].direct, true);
    assert.equal(ep.video_sources["360p"][1].type, "pixeldrain");
    assert.equal(ep.video_sources["360p"][1].url, "https://pixeldrain.com/u/abc123");
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});

test("scrapeEpisode and scrapeDetail evict transient fallback HTML instead of poisoning 404 cache", async () => {
  clearFetchCache();
  const originalGet = axios.get;
  const encodeYl = (raw) =>
    "~" + Buffer.from(raw.split("").reverse().join(""), "utf8").toString("base64");

  try {
    let epCalls = 0;
    let detailCalls = 0;
    const mp4Url = encodeYl("https://s3.animeverse.id/recovered-480.mp4");

    axios.get = async (url) => {
      if (url.includes("episode=given-ep9")) {
        epCalls++;
        if (epCalls === 1) {
          return {
            status: 200,
            data: `<html><body><ol class="breadcrumb"><li id="ylBcEp">Episode</li></ol>${" ".repeat(
              120
            )}</body></html>`,
          };
        }
        return {
          status: 200,
          data: `
            <html><head><title>Nonton Given Episode 9</title></head><body>
              <ol class="breadcrumb"><li><a href="index.php?series=given">Given</a></li><li id="ylBcEp">Episode 9</li></ol>
              <h3 id="ylJudulEp">Given Episode 9 - YLnime</h3>
              <a class="yl-reso-btn active" href="?series=given&episode=given-ep9&reso=480p">480p</a>
              <script>const streams = ylBuka([{"reso":"480p","link":"${mp4Url}"}]);</script>
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }

      if (url.includes("episode=missing-ep")) {
        return {
          status: 200,
          data: `<html><body><ol class="breadcrumb"><li id="ylBcEp">Episode</li></ol>${" ".repeat(
            120
          )}</body></html>`,
        };
      }

      if (url.includes("series=given-detail")) {
        detailCalls++;
        if (detailCalls === 1) {
          return {
            status: 200,
            data: `<html><body><div>Empty shell</div>${" ".repeat(120)}</body></html>`,
          };
        }
        return {
          status: 200,
          data: `
            <html><body>
              <div class="col-md-9"><h1>Given</h1></div>
              <a href="?series=given-detail&episode=ep-1"><span>Episode 1</span><small class="text-muted">Today</small></a>
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const recoveredEp = await scrapeEpisode("given", "given-ep9", "480p");
    assert.equal(epCalls, 2);
    assert.equal(recoveredEp.title, "Given Episode 9");
    assert.equal(recoveredEp.video_sources["480p"][0].direct, true);

    await assert.rejects(
      () => scrapeEpisode("given", "missing-ep", "480p"),
      (err) => err.statusCode === 404
    );
    // Ensure a second call hits upstream again rather than returning a poisoned cache entry
    let secondMissingHit = 0;
    const prevMock = axios.get;
    axios.get = async (url) => {
      if (url.includes("episode=missing-ep")) secondMissingHit++;
      return prevMock(url);
    };
    await assert.rejects(
      () => scrapeEpisode("given", "missing-ep", "480p"),
      (err) => err.statusCode === 404
    );
    assert.equal(secondMissingHit, 2);

    const recoveredDetail = await scrapeDetail("given-detail");
    assert.equal(detailCalls, 2);
    assert.equal(recoveredDetail.title, "Given");
    assert.equal(recoveredDetail.episode_count, 1);
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});

test("createRateLimiter throttles burst IP requests with 429 and cacheMiddleware sets edge s-maxage", () => {
  const limiter = createRateLimiter({ windowMs: 60000, maxRequests: 2 });
  const makeReq = (ip, path = "/api/v1/ongoing", spoofHeader) => ({
    path,
    ip,
    headers: spoofHeader ? { "x-forwarded-for": spoofHeader } : {},
  });
  const makeRes = () => {
    const out = { statusCode: 200, headers: {}, body: null };
    out.setHeader = (k, v) => {
      out.headers[k] = v;
    };
    out.set = out.setHeader;
    out.status = (c) => {
      out.statusCode = c;
      return out;
    };
    out.json = (b) => {
      out.body = b;
      return out;
    };
    return out;
  };

  let passed = 0;
  limiter(makeReq("203.0.113.10", "/api/v1/ongoing", "1.1.1.1"), makeRes(), () => passed++);
  limiter(makeReq("203.0.113.10", "/api/v1/ongoing", "2.2.2.2"), makeRes(), () => passed++);
  const blockedRes = makeRes();
  limiter(makeReq("203.0.113.10", "/api/v1/ongoing", "3.3.3.3"), blockedRes, () => passed++);
  assert.equal(passed, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.ok(blockedRes.headers["Retry-After"]);

  // /health bypasses rate limit
  limiter(makeReq("203.0.113.10", "/health"), makeRes(), () => passed++);
  assert.equal(passed, 3);

  clearResponseCache();
  const mw = cacheMiddleware(600);
  const res = makeRes();
  mw({ method: "GET", originalUrl: "/edge-check" }, res, () => {});
  res.json({ status: true, message: "success", data: [{ title: "Test" }] });
  assert.ok(String(res.headers["Cache-Control"]).includes("s-maxage=600"));
  assert.ok(String(res.headers["Cache-Control"]).includes("stale-while-revalidate=1200"));
  clearResponseCache();
});

test("scrapeEpisode filters fake fallback resolutions like 1080p -> 720p", async () => {
  clearFetchCache();
  const originalGet = axios.get;
  const encodeYl = (raw) =>
    "~" + Buffer.from(raw.split("").reverse().join(""), "utf8").toString("base64");

  try {
    const mp4720 = encodeYl("https://s3.animeverse.id/ro/ep-720.mp4");
    const mp4480 = encodeYl("https://s3.animeverse.id/ro/ep-480.mp4");

    axios.get = async (url) => {
      if (url.includes("reso=480p")) {
        return {
          status: 200,
          data: `
            <html><head><title>Nonton Fallback Demo Episode 1</title></head><body>
              <ol class="breadcrumb"><li><a href="index.php?series=fb-demo">FB Demo</a></li><li id="ylBcEp">Episode 1</li></ol>
              <h3 id="ylJudulEp">FB Demo Episode 1 - YLnime</h3>
              <a class="yl-reso-btn active" href="?series=fb-demo&episode=ep-1&reso=480p">480p</a>
              <a class="yl-reso-btn" href="?series=fb-demo&episode=ep-1&reso=720p">720p</a>
              <a class="yl-reso-btn" href="?series=fb-demo&episode=ep-1&reso=1080p">1080p</a>
              <script>const streams = ylBuka([{"reso":"480p","link":"${mp4480}"}]);</script>
              ${" ".repeat(120)}
            </body></html>
          `,
        };
      }
      // Both default and ?reso=1080p serve 720p when 1080p is unavailable
      return {
        status: 200,
        data: `
          <html><head><title>Nonton Fallback Demo Episode 1</title></head><body>
            <ol class="breadcrumb"><li><a href="index.php?series=fb-demo">FB Demo</a></li><li id="ylBcEp">Episode 1</li></ol>
            <h3 id="ylJudulEp">FB Demo Episode 1 - YLnime</h3>
            <a class="yl-reso-btn" href="?series=fb-demo&episode=ep-1&reso=480p">480p</a>
            <a class="yl-reso-btn active" href="?series=fb-demo&episode=ep-1&reso=720p">720p</a>
            <a class="yl-reso-btn" href="?series=fb-demo&episode=ep-1&reso=1080p">1080p</a>
            <script>const streams = ylBuka([{"reso":"720p","link":"${mp4720}"}]);</script>
            ${" ".repeat(120)}
          </body></html>
        `,
      };
    };

    const ep = await scrapeEpisode("fb-demo", "ep-1");
    assert.deepEqual(ep.resolutions, ["480p", "720p"]);
    assert.equal(ep.video_sources["1080p"], undefined);
    assert.equal(ep.video_sources["720p"].length, 1);
    assert.equal(ep.video_sources["480p"].length, 1);
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});

test("scrapePopular extracts Top Anime Berdasarkan Views across tabs and rejects invalid period", async () => {
  clearFetchCache();
  clearBannerCache();
  const originalGet = axios.get;
  const originalPost = axios.post;

  try {
    axios.post = async () => ({ status: 200, data: { data: {} } });
    axios.get = async (url) => {
      if (String(url).includes("kitsu.io")) {
        return { status: 200, data: { data: [] } };
      }
      return {
        status: 200,
        data: `
        <html><body>
          <div class="tab-content" id="topAnimeTabsContent">
            <div class="tab-pane fade show active" id="top-today">
              <div class="card h-100">
                <div class="card-img-wrapper">
                  <img src="https://img.test/onepiece.jpg" class="card-img-top" alt="Cover">
                  <a href="?series=1piece-sub-indo" class="stretched-link"></a>
                </div>
                <span class="badge">1</span>
                <div class="card-body">
                  <h6 class="card-title">One Piece</h6>
                  <small class="text-muted">3,083 Views</small>
                </div>
              </div>
              <div class="card h-100">
                <div class="card-img-wrapper">
                  <img src="https://img.test/bleach.jpg" class="card-img-top" alt="Cover">
                  <a href="?series=bleach" class="stretched-link"></a>
                </div>
                <span class="badge">2</span>
                <div class="card-body">
                  <h6 class="card-title">Bleach</h6>
                  <small class="text-muted">1,333 Views</small>
                </div>
              </div>
            </div>
            <div class="tab-pane fade" id="top-sevendays">
              <div class="card h-100">
                <div class="card-img-wrapper">
                  <img src="https://img.test/onepiece.jpg" class="card-img-top" alt="Cover">
                  <a href="?series=1piece-sub-indo" class="stretched-link"></a>
                </div>
                <span class="badge">1</span>
                <div class="card-body">
                  <h6 class="card-title">One Piece</h6>
                  <small class="text-muted">26,396 Views</small>
                </div>
              </div>
              <div class="card h-100">
                <div class="card-img-wrapper">
                  <img src="https://img.test/bc2.jpg" class="card-img-top" alt="Cover">
                  <a href="?series=black-clover-s2" class="stretched-link"></a>
                </div>
                <span class="badge">5</span>
                <div class="card-body">
                  <h6 class="card-title">Black Clover Season 2</h6>
                  <small class="text-muted">6,729 Views</small>
                </div>
              </div>
            </div>
          </div>
          ${" ".repeat(120)}
        </body></html>
      `,
      };
    };

    const today = await scrapePopular("today");
    assert.equal(today.length, 2);
    assert.deepEqual(today[0], {
      title: "One Piece",
      slug: "1piece-sub-indo",
      thumb: "https://img.test/onepiece.jpg",
      rank: 1,
      views: "3,083 Views",
      day: "3,083 Views",
      period: "today",
    });

    const all = await scrapePopular("all");
    assert.equal(all.length, 3);
    assert.equal(all[2].slug, "black-clover-s2");
    assert.equal(all[2].period, "7days");

    await assert.rejects(() => scrapePopular("invalid_period"), {
      statusCode: 400,
    });
  } finally {
    axios.get = originalGet;
    axios.post = originalPost;
    clearFetchCache();
    clearBannerCache();
  }
});

test("bannerArtwork cleans titles, extracts embedded AniList IDs, and falls back to Kitsu safely", async () => {
  clearBannerCache();
  const originalGet = axios.get;
  const originalPost = axios.post;

  try {
    assert.equal(cleanAnimeSearchTitle("Gintama (Fix)"), "Gintama");
    assert.equal(
      cleanAnimeSearchTitle("Naruto Shippuden (HD) Sub Indo"),
      "Naruto Shippuden"
    );
    assert.equal(
      extractAnilistIdFromThumb(
        "https://ylnime.com/cover/series-1581-anilist-918-abc.png"
      ),
      918
    );

    const bestDb = pickBestAniListMedia(
      [
        {
          id: 813,
          title: { romaji: "Dragon Ball Z", english: "Dragon Ball Z" },
          bannerImage: "https://s4.anilist.co/banner/dbz.jpg",
        },
        {
          id: 223,
          title: { romaji: "Dragon Ball", english: "Dragon Ball" },
          bannerImage: "https://s4.anilist.co/banner/db.jpg",
        },
      ],
      "Dragon Ball"
    );
    assert.equal(bestDb.id, 223);
    assert.equal(bestDb.bannerImage, "https://s4.anilist.co/banner/db.jpg");

    axios.post = async () => ({
      status: 200,
      data: {
        data: {
          m0: {
            id: 918,
            title: { romaji: "Gintama" },
            bannerImage: "https://s4.anilist.co/banner/918.jpg",
            coverImage: { extraLarge: "https://s4.anilist.co/cover/918.jpg" },
          },
          m1: {
            media: [
              {
                id: 999,
                title: { romaji: "Rare OVA" },
                bannerImage: null,
                coverImage: { extraLarge: "https://s4.anilist.co/cover/999.jpg" },
              },
            ],
          },
        },
      },
    });
    axios.get = async () => ({
      status: 200,
      data: {
        data: [
          {
            attributes: {
              coverImage: { original: "https://media.kitsu.app/cover/999.jpg" },
            },
          },
        ],
      },
    });

    const sample = [
      {
        title: "Gintama (Fix)",
        slug: "gintama-fix",
        thumb: "https://ylnime.com/cover/series-1581-anilist-918-x.png",
      },
      {
        title: "Rare OVA",
        slug: "rare-ova",
        thumb: "https://ylnime.com/cover/rare.png",
      },
    ];
    await enrichPopularBanners(sample);
    assert.equal(sample[0].bannerImage, "https://s4.anilist.co/banner/918.jpg");
    assert.equal(sample[1].bannerImage, "https://media.kitsu.app/cover/999.jpg");

    // Ensure failure never throws
    clearBannerCache();
    axios.post = async () => {
      throw new Error("Network down");
    };
    const offlineItem = [{ title: "Bleach", slug: "bleach", thumb: "t.jpg" }];
    await enrichPopularBanners(offlineItem);
    assert.equal(offlineItem[0].bannerImage, undefined);
  } finally {
    axios.get = originalGet;
    axios.post = originalPost;
    clearBannerCache();
  }
});

test("cacheMiddleware bypasses memory cache and sets no-store when refresh=1 is requested", () => {
  clearResponseCache();
  const mw = cacheMiddleware(600);
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    set(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(body) {
      return body;
    },
  });

  let hits = 0;
  const r1 = makeRes();
  mw({ method: "GET", originalUrl: "/api/v1/latest", query: {} }, r1, () => {
    hits++;
  });
  r1.json({ status: true, message: "success", data: [{ slug: "a" }] });

  // Second normal request hits cache
  mw({ method: "GET", originalUrl: "/api/v1/latest", query: {} }, makeRes(), () => {
    hits++;
  });
  assert.equal(hits, 1);

  // Request with ?refresh=1 bypasses cache, enforces no-store, and warms canonical cache
  const r3 = makeRes();
  mw(
    { method: "GET", originalUrl: "/api/v1/latest?refresh=1&_t=999", query: { refresh: "1", _t: "999" } },
    r3,
    () => {
      hits++;
    }
  );
  r3.json({ status: true, message: "success", data: [{ slug: "b" }] });
  assert.equal(hits, 2);
  assert.match(r3.headers["Cache-Control"], /no-store/);

  // Subsequent normal request immediately serves the warmed "b" payload from canonical cache
  let served = null;
  const r4 = {
    ...makeRes(),
    json(body) {
      served = body;
      return body;
    },
  };
  mw({ method: "GET", originalUrl: "/api/v1/latest", query: {} }, r4, () => {
    hits++;
  });
  assert.equal(hits, 2);
  assert.equal(served.data[0].slug, "b");
  clearResponseCache();
});

test("scrapeRecentlyCompleted filters out ongoing/archives and sorts current-year (End) series first", async () => {
  assert.equal(parseIndonesianDateMs("30 November, 2026") > parseIndonesianDateMs("12 Mei, 2026"), true);

  const items = await scrapeRecentlyCompleted({
    currentYear: 2026,
    scrapeLatestFn: async () => ({
      items: [
        { title: "Still Ongoing", slug: "still-ongoing", day: "", thumb: "o.jpg" },
        { title: "Ex Ongoing End", slug: "ex-ongoing-end", day: "", thumb: "e.jpg" },
      ],
    }),
    scrapeOngoingFn: async () => [{ title: "Still Ongoing", slug: "still-ongoing/" }],
    scrapeSearchFn: async () => [
      { title: "Current Year Finished", slug: "fresh-fin", thumb: "f.jpg" },
    ],
    scrapeCompletedFn: async (page) =>
      page === 1
        ? {
            items: [
              { title: "Anime Movie", slug: "anime-movie", day: "Tamat · 1 Eps", thumb: "m.jpg" },
              { title: "Old 2021 Archive", slug: "horimiya-2021", day: "Tamat · 13 Eps", thumb: "h.jpg" },
              { title: "2004 Classic", slug: "nanoha-2004", day: "Tamat · 13 Eps", thumb: "n.jpg" },
            ],
          }
        : { items: [] },
    scrapeDetailFn: async (slug) => {
      if (slug === "ex-ongoing-end") {
        return {
          title: "Ex Ongoing End",
          slug: "ex-ongoing-end",
          status: "Ongoing",
          type: "TV",
          year: "2026",
          episode_count: 13,
          episodes: [{ episode_title: "Episode 13 (End)", episode_id: "ex-13", date: "1 Desember, 2026" }],
        };
      }
      if (slug === "fresh-fin") {
        return {
          title: "Current Year Finished",
          slug: "fresh-fin",
          status: "Completed",
          type: "TV",
          year: "2026",
          episode_count: 12,
          episodes: [{ episode_title: "Episode 12 (End)", episode_id: "ff-12", date: "2 Desember, 2026" }],
        };
      }
      if (slug === "still-ongoing") {
        return {
          title: "Still Ongoing",
          slug: "still-ongoing",
          status: "Ongoing",
          type: "TV",
          year: "2026",
          episode_count: 9,
          episodes: [{ episode_title: "Episode 9", episode_id: "so-9", date: "2 Desember, 2026" }],
        };
      }
      if (slug === "horimiya-2021") {
        return {
          title: "Old 2021 Archive",
          slug: "horimiya-2021",
          status: "Completed",
          type: "TV",
          year: "2021",
          episode_count: 13,
          episodes: [{ episode_title: "Episode 13", episode_id: "h-13", date: "3 Desember, 2026" }],
        };
      }
      if (slug === "nanoha-2004") {
        return {
          title: "2004 Classic",
          slug: "nanoha-2004",
          status: "Completed",
          type: "TV",
          year: "2004",
          episode_count: 13,
          episodes: [{ episode_title: "Episode 13", episode_id: "n-13", date: "3 Desember, 2026" }],
        };
      }
      return null;
    },
  });

  assert.deepEqual(
    items.map((x) => x.slug),
    ["fresh-fin", "ex-ongoing-end"]
  );
  assert.equal(items[0].day, "Baru Tamat · 12 Eps");
});

test("scrapeDetail falls back to trailing-slash slug variant when unsuffixed 404s", async () => {
  clearFetchCache();
  const originalGet = axios.get;
  try {
    axios.get = async (url) => {
      if (url.includes("hiroya-sub-indo%2F")) {
        return {
          status: 200,
          data: '<html><body><div class="col-md-9"><h1>Horimiya</h1><span class="fw-bold fs-6">Completed</span><span class="border border-secondary px-2 py-1">TV</span></div><a href="?series=hiroya-sub-indo/&episode=1"><span>Episode 1</span></a></body></html>',
        };
      }
      return {
        status: 200,
        data: `<html><body><div>Empty</div>${" ".repeat(120)}</body></html>`,
      };
    };
    const detail = await scrapeDetail("hiroya-sub-indo");
    assert.equal(detail.title, "Horimiya");
    assert.equal(detail.slug, "hiroya-sub-indo/");
  } finally {
    axios.get = originalGet;
    clearFetchCache();
  }
});
