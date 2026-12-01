const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { extractQueryParam, toAbsoluteUrl } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

const PERIOD_SELECTORS = {
  today: [{ id: "#top-today", period: "today" }],
  yesterday: [{ id: "#top-yesterday", period: "yesterday" }],
  "7days": [{ id: "#top-sevendays", period: "7days" }],
  week: [{ id: "#top-sevendays", period: "7days" }],
  "30days": [{ id: "#top-thirtydays", period: "30days" }],
  month: [{ id: "#top-thirtydays", period: "30days" }],
  all: [
    { id: "#top-today", period: "today" },
    { id: "#top-yesterday", period: "yesterday" },
    { id: "#top-sevendays", period: "7days" },
    { id: "#top-thirtydays", period: "30days" },
  ],
};

/**
 * Scrape most-watched ("Top Anime (Berdasarkan Views)") cards from YLnime homepage.
 * @param {string} [period="all"] Period filter: all, today, yesterday, 7days, 30days
 * @returns {Promise<Array<object>>} Ordered popular anime list
 */
async function scrapePopular(period = "all") {
  const key = String(period || "all").trim().toLowerCase();
  const buckets = PERIOD_SELECTORS[key];
  if (!buckets) {
    const err = new Error(
      "Invalid period. Allowed values: all, today, yesterday, 7days, 30days"
    );
    err.statusCode = 400;
    throw err;
  }

  const url = `${BASE_URL}/index.php`;
  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    const seenSlugs = new Set();
    const results = [];

    for (const bucket of buckets) {
      $(`${bucket.id} .card.h-100`).each((idx, el) => {
        const $card = $(el);
        const $img = $card.find(".card-img-top").first();
        const altTitle = ($img.attr("alt") || "").trim();
        const cardTitle = $card.find(".card-title").first().text().trim();
        const title =
          cardTitle || (altTitle && altTitle.toLowerCase() !== "cover" ? altTitle : "");

        const rawThumb = ($img.attr("src") || "").trim();
        const thumb = rawThumb ? toAbsoluteUrl(rawThumb) : "";
        const href = ($card.find("a.stretched-link").attr("href") || "").trim();
        const slug = extractQueryParam(href, "series");
        const badgeText = $card.find(".badge").first().text().trim();
        const rank = Number.parseInt(badgeText, 10) || idx + 1;
        const views = $card.find("small.text-muted").first().text().trim();

        const normSlug = slug.replace(/\/+$/, "").toLowerCase();
        if (!title || !normSlug || seenSlugs.has(normSlug)) {
          return;
        }
        seenSlugs.add(normSlug);

        results.push({
          title,
          slug,
          thumb,
          rank,
          views,
          day: views || `#${rank} Terpopuler`,
          period: bucket.period,
        });
      });
    }

    const { enrichPopularBanners } = require("../helper/bannerArtwork");
    await enrichPopularBanners(results);

    return results;
  } catch (error) {
    console.error(`[scrapePopular] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapePopular };
