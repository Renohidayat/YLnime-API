const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape latest uploaded anime from /baru.php
 * @param {number|string} [page=1] Optional page number
 * @returns {Promise<Array>} Latest anime list
 */
async function scrapeLatest(page = 1) {
  const pageNum = Number(page);
  const url =
    pageNum > 1
      ? `${BASE_URL}/baru.php?page=${pageNum}`
      : `${BASE_URL}/baru.php`;

  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: true });
  } catch (error) {
    console.error(`[scrapeLatest] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeLatest };
