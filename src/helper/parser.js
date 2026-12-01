const { BASE_URL } = require("../constant/config");

/**
 * Extract a query parameter value from a relative or absolute href string.
 * @param {string} href Link href
 * @param {string} param Query parameter name
 * @returns {string} Extracted value or empty string
 */
function extractQueryParam(href, param) {
  if (!href || typeof href !== "string") return "";
  const queryIndex = href.indexOf("?");
  if (queryIndex === -1) return "";
  try {
    const params = new URLSearchParams(href.slice(queryIndex + 1));
    return (params.get(param) || "").trim();
  } catch {
    return "";
  }
}

/**
 * Convert a relative or root-relative YLnime href into an absolute URL.
 * @param {string} href Relative or absolute href
 * @returns {string} Absolute URL or empty string
 */
function toAbsoluteUrl(href) {
  const clean = (href || "").trim();
  if (!clean) return "";
  if (clean.startsWith("http://") || clean.startsWith("https://")) {
    return clean;
  }
  if (clean.startsWith("?")) {
    return `${BASE_URL}/${clean}`;
  }
  return `${BASE_URL}/${clean.replace(/^\//, "")}`;
}

/**
 * Parse and validate optional page query parameter.
 * @param {string|number|undefined} rawPage Raw page input
 * @returns {number} Validated positive integer page (defaults to 1)
 */
function parsePageNumber(rawPage) {
  if (rawPage === undefined || rawPage === null || rawPage === "") {
    return 1;
  }
  if (typeof rawPage !== "string" && typeof rawPage !== "number") {
    const err = new Error("Invalid page number");
    err.statusCode = 400;
    throw err;
  }
  const pageNum = Number(rawPage);
  if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 1000) {
    const err = new Error("Invalid page number");
    err.statusCode = 400;
    throw err;
  }
  return pageNum;
}

/**
 * Parse standard `.card.h-100` anime card elements from a Cheerio root or container.
 * @param {import("cheerio").CheerioAPI} $ Cheerio instance
 * @param {import("cheerio").Cheerio<any>|null} container Optional scope container
 * @param {{ includeDay?: boolean }} options Output options
 * @returns {Array<object>} Parsed anime card list
 */
function parseAnimeCards($, container = null, { includeDay = true } = {}) {
  const results = [];
  const cards = container ? container.find(".card.h-100") : $(".card.h-100");

  cards.each((_, el) => {
    const $card = $(el);
    const $img = $card.find(".card-img-top").first();
    const altTitle = ($img.attr("alt") || "").trim();
    const cardTitle = $card.find(".card-title").first().text().trim();
    const title =
      altTitle && altTitle.toLowerCase() !== "cover" ? altTitle : cardTitle;

    const thumb = ($img.attr("src") || "").trim();
    const href = ($card.find("a.stretched-link").attr("href") || "").trim();
    const slug = extractQueryParam(href, "series");
    const day = $card.find(".badge-corner").first().text().trim();

    if (title && slug) {
      results.push(
        includeDay ? { title, slug, thumb, day } : { title, slug, thumb }
      );
    }
  });

  return results;
}

/**
 * Parse pagination links (`a[href*="page="]`) on list pages.
 * @param {import("cheerio").CheerioAPI} $ Cheerio instance
 * @param {number} currentPage Active page number
 * @returns {{ current_page: number, has_prev: boolean, has_next: boolean, prev_page: number|null, next_page: number|null }}
 */
function parsePagination($, currentPage = 1) {
  let hasPrev = currentPage > 1;
  let hasNext = false;
  let prevPage = currentPage > 1 ? currentPage - 1 : null;
  let nextPage = null;

  $('a[href*="page="]').each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const text = $(el).text().trim().toLowerCase();
    const targetPage = Number(extractQueryParam(href, "page"));
    if (!Number.isInteger(targetPage) || targetPage < 1) return;

    if (text.includes("berikut") || targetPage > currentPage) {
      hasNext = true;
      nextPage = targetPage;
    } else if (text.includes("sebelum") || targetPage < currentPage) {
      hasPrev = true;
      prevPage = targetPage;
    }
  });

  return {
    current_page: currentPage,
    has_prev: hasPrev,
    has_next: hasNext,
    prev_page: prevPage,
    next_page: nextPage,
  };
}

module.exports = {
  extractQueryParam,
  toAbsoluteUrl,
  parsePageNumber,
  parseAnimeCards,
  parsePagination,
};
