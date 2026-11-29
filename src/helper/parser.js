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

module.exports = { extractQueryParam, parseAnimeCards };
