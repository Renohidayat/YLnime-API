const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape A-Z anime list from /anime-list.php (optionally filtered by letter A-Z or #)
 * @param {string} [letter=""] Optional letter filter (A-Z or #)
 * @returns {Promise<Array>} Anime list
 */
async function scrapeAnimeList(letter = "") {
  if (letter !== undefined && letter !== null && typeof letter !== "string") {
    const err = new Error("Letter filter must be A-Z or #");
    err.statusCode = 400;
    throw err;
  }
  const cleanLetter = (letter || "").trim().toUpperCase();
  if (cleanLetter && !/^([A-Z]|#)$/.test(cleanLetter)) {
    const err = new Error("Letter filter must be A-Z or #");
    err.statusCode = 400;
    throw err;
  }

  const url = cleanLetter
    ? `${BASE_URL}/anime-list.php?l=${encodeURIComponent(cleanLetter)}`
    : `${BASE_URL}/anime-list.php`;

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
