const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape recommended anime list from /rekomendasi.php
 * @returns {Promise<Array>} Recommended anime list
 */
async function scrapeRecommendations() {
  const url = `${BASE_URL}/rekomendasi.php`;
  try {
    const html = await fetchPage(url, 3600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: true });
  } catch (error) {
    console.error(`[scrapeRecommendations] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeRecommendations };
