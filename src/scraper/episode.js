const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { extractQueryParam } = require("../helper/parser");
const { BASE_URL } = require("../constant/config");

function extractQualityFromTextOrHref(text, href) {
  const combined = `${href || ""} ${text || ""}`;
  const match = combined.match(/\b(360p|480p|720p|1080p)\b/i);
  return match ? match[1].toLowerCase() : "default";
}

/**
 * Scrape episode info, resolution options, streaming/download links, and episode nav
 * from /?series={slug}&episode={episodeId}
 * @param {string} slug Series slug
 * @param {string} episodeId Episode identifier
 * @param {string} [reso] Optional resolution query parameter
 * @returns {Promise<object>} Episode details
 */
async function scrapeEpisode(slug, episodeId, reso = "") {
  const cleanSlug = (slug || "").trim();
  const cleanEpisodeId = (episodeId || "").trim();

  if (!cleanSlug || !cleanEpisodeId) {
    const err = new Error("Series slug and episodeId are required");
    err.statusCode = 400;
    throw err;
  }

  let url = `${BASE_URL}/?series=${encodeURIComponent(
    cleanSlug
  )}&episode=${encodeURIComponent(cleanEpisodeId)}`;
  if (reso && /^(360p|480p|720p|1080p)$/i.test(reso.trim())) {
    url += `&reso=${encodeURIComponent(reso.trim().toLowerCase())}`;
  }

  try {
    const html = await fetchPage(url, 3600);
    const $ = cheerio.load(html);

    const h1Title = $("h1").first().text().trim();
    const h3Title = $("#ylJudulEp")
      .text()
      .replace(/\s*-\s*YLnime$/i, "")
      .trim();
    const bcText = $("#ylBcEp").text().trim();
    const tagTitle = $("title")
      .text()
      .replace(/^Nonton\s+/i, "")
      .replace(/\s+Sub Indo.*$/i, "")
      .trim();

    const title = h1Title || h3Title || tagTitle;

    // Missing episodes on ylnime.com still render the series template with bare "Episode" breadcrumb
    if ((!h1Title && !h3Title) || bcText === "Episode") {
      const err = new Error("Episode not found");
      err.statusCode = 404;
      throw err;
    }

    const resolutions = [];
    $('a[href*="reso="]').each((_, el) => {
      const href = $(el).attr("href") || "";
      const resoValue = (
        extractQueryParam(href, "reso") || $(el).text().trim()
      ).toLowerCase();
      if (resoValue && !resolutions.includes(resoValue)) {
        resolutions.push(resoValue);
      }
    });

    const streaming_links = {};
    $('a[href*="/streaming/"]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const text = $(el).text().trim();
      if (!href) return;
      const quality = extractQualityFromTextOrHref(text, href);
      if (!streaming_links[quality]) {
        streaming_links[quality] = href;
      }
    });

    const download_links = {};
    $('a[href*="/download/"]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const host = $(el).text().trim();
      if (!href) return;
      const quality = extractQualityFromTextOrHref(host, href);
      if (!download_links[quality]) {
        download_links[quality] = [];
      }
      download_links[quality].push({
        host: host || "Download",
        url: href,
      });
    });

    const seenEpIds = new Set();
    const episode_list = [];
    $('a[href*="episode="]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      if (!href || href.includes("reso=")) return;

      const epId = extractQueryParam(href, "episode");
      const label = $(el).text().replace(/\s+/g, " ").trim();

      if (epId && label && !seenEpIds.has(epId)) {
        seenEpIds.add(epId);
        episode_list.push({ label, episode_id: epId });
      }
    });

    return {
      title,
      series_slug: cleanSlug,
      episode_id: cleanEpisodeId,
      resolutions,
      streaming_links,
      download_links,
      episode_list,
    };
  } catch (error) {
    console.error(`[scrapeEpisode] ${url}:`, error.message);
    throw error;
  }
}

module.exports = { scrapeEpisode };
