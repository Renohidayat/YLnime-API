const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape A-Z anime list from /anime-list.php
 * @returns {Promise<Array>} Anime list
 */
async function scrapeAnimeList() {
  const url = `${BASE_URL}/anime-list.php`;
  try {
    const html = await fetchPage(url, 3600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: false });
  } catch (error) {
    console.error(`[scrapeAnimeList] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeAnimeList };
