const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const {
  parsePageNumber,
  parseAnimeCards,
  parsePagination,
} = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape completed anime list from /completed.php
 * @param {number|string} [page=1] Optional page number
 * @returns {Promise<{ items: Array, pagination: object }>} Completed anime list and pagination
 */
async function scrapeCompleted(page = 1) {
  const pageNum = parsePageNumber(page);
  const url =
    pageNum > 1
      ? `${BASE_URL}/completed.php?page=${pageNum}`
      : `${BASE_URL}/completed.php`;

  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    return {
      items: parseAnimeCards($, null, { includeDay: true }),
      pagination: parsePagination($, pageNum),
    };
  } catch (error) {
    console.error(`[scrapeCompleted] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeCompleted };
