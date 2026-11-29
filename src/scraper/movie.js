const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape anime movies from /movies.php
 * @returns {Promise<Array>} Anime movie list
 */
async function scrapeMovie() {
  const url = `${BASE_URL}/movies.php`;
  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: true });
  } catch (error) {
    console.error(`[scrapeMovie] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeMovie };
