const cheerio = require("cheerio");
const { fetchPage, evictFetchCache } = require("../helper/fetcher");
const { extractQueryParam } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

function extractTvSeriesSchema($) {
  let found = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (found) return;
    try {
      const parsed = JSON.parse($(el).html() || "{}");
      if (parsed && parsed["@type"] === "TVSeries") {
        found = parsed;
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });
  return found;
}

function extractPoster($, schema) {
  const fluidSrc = ($("img.img-fluid").first().attr("src") || "").trim();
  if (fluidSrc) return fluidSrc;

  if (schema) {
    const schemaImg = (schema.image || schema.thumbnailUrl || "").trim();
    if (schemaImg) return schemaImg;
  }

  let matchedSrc = "";
  $("img").each((_, el) => {
    if (matchedSrc) return;
    const alt = ($(el).attr("alt") || "").trim();
    const cls = $(el).attr("class") || "";
    const src = ($(el).attr("src") || "").trim();
    if (
      alt !== "Advertisement" &&
      !cls.includes("card-img-top") &&
      (src.includes("myanimelist") || src.includes("anilist"))
    ) {
      matchedSrc = src;
    }
  });

  return matchedSrc;
}

/**
 * Scrape anime series details from /?series={slug}
 * @param {string} slug Series slug
 * @returns {Promise<object>} Series detail object
 */
async function scrapeDetail(slug, options = {}) {
  if (typeof slug !== "string") {
    const err = new Error("Series slug is required");
    err.statusCode = 400;
    throw err;
  }
  const cleanSlug = slug.trim();
  if (!cleanSlug || cleanSlug.length > 150 || /[\r\n\0]/.test(cleanSlug)) {
    const err = new Error("Series slug is required");
    err.statusCode = 400;
    throw err;
  }

  const url = `${BASE_URL}/?series=${encodeURIComponent(cleanSlug)}`;
  try {
    const parseDetailDom = (rawHtml) => {
      const $ = cheerio.load(rawHtml);
      const $h1 = $("h1").first();
      const title = $h1.text().trim();
      const $infoScope = $h1.closest(".col-md-9").length
        ? $h1.closest(".col-md-9")
        : $("body");

      const schema = extractTvSeriesSchema($);
      const thumb = extractPoster($, schema);
      const status = $infoScope.find("span.fw-bold.fs-6").first().text().trim();
      const type = $infoScope
        .find("span.border.border-secondary.px-2.py-1")
        .first()
        .text()
        .trim();

      let year = "";
      $infoScope.find("span.text-muted.small").each((_, el) => {
        if (year) return;
        const txt = $(el).text().trim();
        if (txt) year = txt;
      });

      const synopsis = $infoScope.find("p.text-light").first().text().trim();

      const genres = [];
      $infoScope.find('a[href*="search="]').each((_, el) => {
        const g = $(el).text().replace(/,\s*$/, "").trim();
        if (g && !genres.includes(g)) {
          genres.push(g);
        }
      });

      const episodes = [];
      $('a[href*="episode="]').each((_, el) => {
        const $ep = $(el);
        const href = ($ep.attr("href") || "").trim();
        const episode_id = extractQueryParam(href, "episode");
        const episode_title =
          $ep.find("span").first().text().trim() ||
          $ep.clone().children("small").remove().end().text().trim();
        const date = $ep.find("small.text-muted").first().text().trim();

        if (episode_id && episode_title) {
          episodes.push({ episode_title, episode_id, date });
        }
      });

      return {
        title,
        thumb,
        status,
        type,
        year,
        synopsis,
        genres,
        episodes,
      };
    };

    let resolvedSlug = cleanSlug;
    let html = await fetchPage(url, 3600, {
      forceRefresh: Boolean(options && options.forceRefresh),
    });
    let parsed = parseDetailDom(html);

    if (!parsed.title && parsed.episodes.length === 0) {
      evictFetchCache(url);
      html = await fetchPage(url, 3600, { forceRefresh: true });
      parsed = parseDetailDom(html);
      if (!parsed.title && parsed.episodes.length === 0) {
        const altSlug = cleanSlug.endsWith("/")
          ? cleanSlug.slice(0, -1)
          : `${cleanSlug}/`;
        if (altSlug) {
          const altUrl = `${BASE_URL}/?series=${encodeURIComponent(altSlug)}`;
          const altHtml = await fetchPage(altUrl, 3600, {
            forceRefresh: Boolean(options && options.forceRefresh),
          });
          const altParsed = parseDetailDom(altHtml);
          if (altParsed.title || altParsed.episodes.length > 0) {
            resolvedSlug = altSlug;
            parsed = altParsed;
          } else {
            evictFetchCache(altUrl);
          }
        }
      }
      if (!parsed.title && parsed.episodes.length === 0) {
        evictFetchCache(url);
        const err = new Error("Anime series not found");
        err.statusCode = 404;
        throw err;
      }
    }

    const { title, thumb, status, type, year, synopsis, genres, episodes } =
      parsed;

    return {
      title,
      slug: resolvedSlug,
      thumb,
      status,
      type,
      year,
      synopsis,
      genres,
      episode_count: episodes.length,
      episodes,
    };
  } catch (error) {
    console.error(`[scrapeDetail] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeDetail };
