const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape completed anime list from /completed.php
 * @param {number|string} [page=1] Optional page number
 * @returns {Promise<Array>} Completed anime list
 */
async function scrapeCompleted(page = 1) {
  const pageNum = Number(page);
  const url =
    pageNum > 1
      ? `${BASE_URL}/completed.php?page=${pageNum}`
      : `${BASE_URL}/completed.php`;

  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: true });
  } catch (error) {
    console.error(`[scrapeCompleted] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeCompleted };
