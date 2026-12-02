const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const {
  parsePageNumber,
  parseAnimeCards,
  parsePagination,
} = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape latest uploaded anime from /baru.php
 * @param {number|string} [page=1] Optional page number
 * @returns {Promise<{ items: Array, pagination: object }>} Latest anime list and pagination
 */
async function scrapeLatest(page = 1, options = {}) {
  const pageNum = parsePageNumber(page);
  const url =
    pageNum > 1
      ? `${BASE_URL}/baru.php?page=${pageNum}`
      : `${BASE_URL}/baru.php`;

  try {
    const html = await fetchPage(url, 600, {
      forceRefresh: Boolean(options && options.forceRefresh),
    });
    const $ = cheerio.load(html);
    return {
      items: parseAnimeCards($, null, { includeDay: true }),
      pagination: parsePagination($, pageNum),
    };
  } catch (error) {
    console.error(`[scrapeLatest] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeLatest };
