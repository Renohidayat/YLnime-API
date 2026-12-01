const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const {
  extractQueryParam,
  parsePageNumber,
  parseAnimeCards,
  parsePagination,
} = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape all genres from /genre.php
 * @returns {Promise<Array<{ genre: string, slug: string }>>} Genre list
 */
async function scrapeGenres() {
  const url = `${BASE_URL}/genre.php`;
  try {
    const html = await fetchPage(url, 3600);
    const $ = cheerio.load(html);
    const seen = new Set();
    const results = [];

    $('a[href*="genre.php?g="]').each((_, el) => {
      const href = $(el).attr("href") || "";
      const slug = extractQueryParam(href, "g");
      const genre = $(el).text().trim();

      if (genre && slug && !seen.has(slug)) {
        seen.add(slug);
        results.push({ genre, slug });
      }
    });

    return results;
  } catch (error) {
    console.error(`[scrapeGenres] ${url}:`, error.message);
    throw error;
  }
}

/**
 * Scrape anime list by genre slug from /genre.php?g={genre}
 * @param {string} genre Genre slug
 * @param {number|string} [page=1] Optional page number
 * @returns {Promise<{ items: Array, pagination: object }>} Anime list and pagination
 */
async function scrapeAnimeByGenre(genre, page = 1) {
  if (typeof genre !== "string") {
    const err = new Error("Genre slug is required");
    err.statusCode = 400;
    throw err;
  }
  const cleanGenre = genre.trim();
  if (!cleanGenre || cleanGenre.length > 150 || /[\r\n\0]/.test(cleanGenre)) {
    const err = new Error("Genre slug is required");
    err.statusCode = 400;
    throw err;
  }

  const pageNum = parsePageNumber(page);
  const url =
    pageNum > 1
      ? `${BASE_URL}/genre.php?g=${encodeURIComponent(cleanGenre)}&page=${pageNum}`
      : `${BASE_URL}/genre.php?g=${encodeURIComponent(cleanGenre)}`;

  try {
    const html = await fetchPage(url, 3600);
    const $ = cheerio.load(html);
    return {
      items: parseAnimeCards($, null, { includeDay: true }),
      pagination: parsePagination($, pageNum),
    };
  } catch (error) {
    console.error(`[scrapeAnimeByGenre] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeGenres, scrapeAnimeByGenre };
