const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { parseAnimeCards } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

function parseDayHeader(headerText) {
  const normalized = headerText.replace(/\s+/g, " ").trim();
  const match = normalized.match(
    /^(Senin|Selasa|Rabu|Kamis|Jumat|Sabtu|Minggu)\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i
  );

  if (match) {
    return { day: match[1], date: match[2] };
  }

  const parts = normalized.split(" ");
  return {
    day: parts[0] || "",
    date: parts.slice(1, 4).join(" "),
  };
}

/**
 * Scrape weekly release schedule from /jadwals.php
 * @returns {Promise<Array>} Schedule grouped by day
 */
async function scrapeSchedule(options = {}) {
  const url = `${BASE_URL}/jadwals.php`;
  try {
    const html = await fetchPage(url, 3600, {
      forceRefresh: Boolean(options && options.forceRefresh),
    });
    const $ = cheerio.load(html);
    const results = [];

    $("div.day-header").each((_, el) => {
      const $header = $(el);
      const is_today = $header.hasClass("today");
      const { day, date } = parseDayHeader($header.text());

      // Schedule cards live in the sibling row immediately following div.day-header
      let $container = $header.next();
      if ($container.find(".card.h-100").length === 0) {
        $container = $header.parent();
      }

      const anime_list = parseAnimeCards($, $container, { includeDay: false });

      if (day) {
        results.push({
          day,
          date,
          is_today,
          anime_count: anime_list.length,
          anime_list,
        });
      }
    });

    return results;
  } catch (error) {
    console.error(`[scrapeSchedule] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeSchedule };
