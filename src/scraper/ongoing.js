const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape ongoing anime list from /ongoing.php
 * @returns {Promise<Array>} Ongoing anime list
 */
async function scrapeOngoing(options = {}) {
  const url = `${BASE_URL}/ongoing.php`;
  try {
    const html = await fetchPage(url, 600, {
      forceRefresh: Boolean(options && options.forceRefresh),
    });
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: true });
  } catch (error) {
    console.error(`[scrapeOngoing] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeOngoing };
