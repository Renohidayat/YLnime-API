const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Search anime via /index.php?search={query}
 * @param {string} query Search keyword
 * @returns {Promise<Array>} Matching anime list
 */
async function scrapeSearch(query) {
  if (typeof query !== "string") {
    const err = new Error("Search query is required");
    err.statusCode = 400;
    throw err;
  }
  const cleanQuery = query.trim();
  if (!cleanQuery || cleanQuery.length > 100) {
    const err = new Error("Invalid search query");
    err.statusCode = 400;
    throw err;
  }

  const url = `${BASE_URL}/index.php?search=${encodeURIComponent(cleanQuery)}`;
  try {
    const html = await fetchPage(url, 600);
    const $ = cheerio.load(html);
    return parseAnimeCards($, null, { includeDay: false });
  } catch (error) {
    console.error(`[scrapeSearch] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeSearch };
