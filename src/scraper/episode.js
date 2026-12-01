const cheerio = require("cheerio");
const { fetchPage, evictFetchCache } = require("../helper/fetcher");
const { extractQueryParam, toAbsoluteUrl } = require("../helper/parser");
const { BASE_URL, IS_VERCEL } = require("../constant/config");

function extractQualityFromTextOrHref(text, href) {
  const combined = `${href || ""} ${text || ""}`;
  const match = combined.match(/\b(360p|480p|720p|1080p)\b/i);
  return match ? match[1].toLowerCase() : "default";
}

function decodeYlStreamLink(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  if (value.startsWith("~")) {
    try {
      const decoded = Buffer.from(value.slice(1), "base64").toString("utf8");
      return decoded.split("").reverse().join("").trim();
    } catch {
      return "";
    }
  }
  return value;
}

function classifyStreamType(url) {
  const clean = (url || "").toLowerCase().split("?")[0];
  if (clean.includes("pixeldrain.com")) return "pixeldrain";
  if (clean.endsWith(".m3u8") || clean.includes(".m3u8")) return "hls";
  if (
    clean.endsWith(".mp4") ||
    clean.includes(".mp4") ||
    (clean.includes("/ro/") &&
      (clean.includes("animekita.org") || clean.includes("animeverse.id")))
  ) {
    return "mp4";
  }
  return "iframe";
}

function inferServerName(url, index) {
  const lower = (url || "").toLowerCase();
  if (lower.includes("pixeldrain.com")) return "Pixeldrain";
  if (lower.includes("animeverse.id") || lower.includes("animekita.org")) {
    try {
      const hostPrefix = new URL(url).hostname.split(".")[0];
      return hostPrefix ? `Server Utama (${hostPrefix})` : "Server Utama";
    } catch {
      return "Server Utama";
    }
  }
  if (lower.includes("streamtape")) return "StreamTape";
  if (lower.includes("mp4upload")) return "MP4Upload";
  if (lower.includes("doodstream") || lower.includes("dood.")) return "DoodStream";
  if (lower.includes("filemoon")) return "FileMoon";
  if (lower.includes("streamwish")) return "StreamWish";
  if (lower.includes("vidhide")) return "VidHide";
  if (lower.includes("krakenfiles")) return "KrakenFiles";
  if (lower.includes("gofile.io")) return "GoFile";
  if (lower.includes("mega.nz")) return "MEGA";

  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const parts = host.split(".");
    if (parts.length >= 2) {
      const name = parts[parts.length - 2];
      return name.charAt(0).toUpperCase() + name.slice(1);
    }
  } catch {
    // Fallback below
  }
  return `Server ${index + 1}`;
}

function normalizePixeldrainUrl(url) {
  if (!url.toLowerCase().includes("pixeldrain.com")) return url;
  if (url.includes("/api/file/")) {
    const fileId = url.split("/api/file/")[1].split("?")[0].split("/")[0];
    return fileId ? `https://pixeldrain.com/u/${fileId}` : url;
  }
  return url;
}

function sortSourcesByPlayability(sources) {
  const rank = { mp4: 0, hls: 1, iframe: 2, pixeldrain: 3 };
  return [...sources].sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9));
}

function disambiguateServerNames(sources) {
  const counts = {};
  for (const s of sources) {
    counts[s.server] = (counts[s.server] || 0) + 1;
  }
  const seen = {};
  return sources.map((s) => {
    if (counts[s.server] <= 1) return s;
    seen[s.server] = (seen[s.server] || 0) + 1;
    return { ...s, server: `${s.server} #${seen[s.server]}` };
  });
}

function extractInlineStreams($, fallbackQuality, watchUrl) {
  const seenUrls = new Set();
  const sources = [];

  $("script").each((_, el) => {
    const scriptText = $(el).html() || "";
    if (!scriptText.includes("ylBuka(")) return;

    const match = scriptText.match(/ylBuka\s*\(\s*(\[[\s\S]*?\])\s*\)/);
    if (!match) return;

    try {
      const rawList = JSON.parse(match[1]);
      if (!Array.isArray(rawList)) return;

      rawList.forEach((item, idx) => {
        const decodedUrl = decodeYlStreamLink(item?.link);
        if (!/^https?:\/\//i.test(decodedUrl)) return;

        const type = classifyStreamType(decodedUrl);
        const normalizedUrl =
          type === "pixeldrain" ? normalizePixeldrainUrl(decodedUrl) : decodedUrl;

        if (seenUrls.has(normalizedUrl)) return;
        seenUrls.add(normalizedUrl);

        const quality = (item?.reso || fallbackQuality || "default")
          .toString()
          .trim()
          .toLowerCase();

        sources.push({
          server: inferServerName(normalizedUrl, idx),
          quality,
          type,
          direct: type === "mp4" || type === "hls",
          url: normalizedUrl,
          watch_url: watchUrl,
        });
      });
    } catch {
      // Ignore malformed inline script blocks
    }
  });

  return disambiguateServerNames(sortSourcesByPlayability(sources));
}

/**
 * Scrape episode info, resolution options, streaming/download links,
 * decoded video sources per resolution, and episode nav
 * from /?series={slug}&episode={episodeId}
 * @param {string} slug Series slug
 * @param {string} episodeId Episode identifier
 * @param {string} [reso] Optional resolution query parameter
 * @returns {Promise<object>} Episode details
 */
async function scrapeEpisode(slug, episodeId, reso = "") {
  if (
    typeof slug !== "string" ||
    typeof episodeId !== "string" ||
    (reso !== undefined && reso !== null && typeof reso !== "string")
  ) {
    const err = new Error("Series slug and episodeId are required");
    err.statusCode = 400;
    throw err;
  }
  const cleanSlug = slug.trim();
  const cleanEpisodeId = episodeId.trim();
  const cleanReso = (reso || "").trim().toLowerCase();

  if (
    !cleanSlug ||
    !cleanEpisodeId ||
    cleanSlug.length > 150 ||
    cleanEpisodeId.length > 150 ||
    /[\r\n\0]/.test(cleanSlug) ||
    /[\r\n\0]/.test(cleanEpisodeId)
  ) {
    const err = new Error("Series slug and episodeId are required");
    err.statusCode = 400;
    throw err;
  }

  if (cleanReso && !/^(360p|480p|720p|1080p)$/.test(cleanReso)) {
    const err = new Error("Resolution must be 360p, 480p, 720p, or 1080p");
    err.statusCode = 400;
    throw err;
  }

  const startedAt = Date.now();
  let url = `${BASE_URL}/?series=${encodeURIComponent(
    cleanSlug
  )}&episode=${encodeURIComponent(cleanEpisodeId)}`;
  if (cleanReso) {
    url += `&reso=${encodeURIComponent(cleanReso)}`;
  }

  try {
    const parseMeta = (rawHtml) => {
      const $doc = cheerio.load(rawHtml);
      const h1Title = $doc("h1").first().text().trim();
      const h3Title = $doc("#ylJudulEp")
        .text()
        .replace(/\s*-\s*YLnime$/i, "")
        .trim();
      const episode_label = $doc("#ylBcEp").text().trim();
      const tagTitle = $doc("title")
        .text()
        .replace(/^Nonton\s+/i, "")
        .replace(/\s+Sub Indo.*$/i, "")
        .trim();
      const isMissing = (!h1Title && !h3Title) || episode_label === "Episode";
      return {
        $: $doc,
        title: h1Title || h3Title || tagTitle,
        episode_label,
        isMissing,
      };
    };

    let html = await fetchPage(url, 3600);
    let parsed = parseMeta(html);

    // Retry fresh once if transient/fallback HTML came from cache or upstream burst,
    // and never leave missing/invalid HTML poisoned in the in-memory fetch cache.
    if (parsed.isMissing) {
      evictFetchCache(url);
      html = await fetchPage(url, 3600, { forceRefresh: true });
      parsed = parseMeta(html);
      if (parsed.isMissing) {
        evictFetchCache(url);
        const err = new Error("Episode not found");
        err.statusCode = 404;
        throw err;
      }
    }

    const { $, title, episode_label } = parsed;

    const series_title = $('ol.breadcrumb a[href*="series="]')
      .first()
      .text()
      .trim();
    const active_resolution = $("a.yl-reso-btn.active")
      .first()
      .text()
      .trim()
      .toLowerCase();

    const resolutions = [];
    const resolutionWatchUrls = {};
    $('a[href*="reso="]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const resoValue = (
        extractQueryParam(href, "reso") || $(el).text().trim()
      ).toLowerCase();
      if (resoValue && !resolutions.includes(resoValue)) {
        resolutions.push(resoValue);
        resolutionWatchUrls[resoValue] = toAbsoluteUrl(href);
      }
    });

    const streaming_links = {};
    $('a[href*="/streaming/"]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const text = $(el).text().trim();
      if (!href) return;
      const quality = extractQualityFromTextOrHref(text, href);
      if (!streaming_links[quality]) {
        streaming_links[quality] = toAbsoluteUrl(href);
      }
    });

    // Fall back to YLnime's per-resolution watch pages when static /streaming/ anchors are absent
    for (const [quality, watchPageUrl] of Object.entries(resolutionWatchUrls)) {
      if (!streaming_links[quality] && watchPageUrl) {
        streaming_links[quality] = watchPageUrl;
      }
    }

    const video_sources = {};
    const primaryQuality = cleanReso || active_resolution || "default";
    const primaryWatchUrl =
      resolutionWatchUrls[primaryQuality] || streaming_links[primaryQuality] || url;
    const primarySources = extractInlineStreams($, primaryQuality, primaryWatchUrl);
    for (const source of primarySources) {
      const qKey = source.quality || primaryQuality;
      if (!video_sources[qKey]) video_sources[qKey] = [];
      video_sources[qKey].push(source);
    }

    // When requesting the episode without pinning ?reso=, gather direct streams within a safe timeout budget
    const elapsedMs = Date.now() - startedAt;
    const maxTotalMs = IS_VERCEL ? 8500 : 18000;
    const softBudgetMs = Math.min(IS_VERCEL ? 4500 : 8000, maxTotalMs - elapsedMs);
    const unavailableResolutions = new Set();

    if (!cleanReso && resolutions.length > 0 && softBudgetMs > 300) {
      const remainingQualities = resolutions.filter(
        (q) => !video_sources[q] && resolutionWatchUrls[q]
      );
      if (remainingQualities.length > 0) {
        const collected = new Map();
        const tasks = remainingQualities.map(async (q) => {
          const watchUrl = resolutionWatchUrls[q];
          const resHtml = await fetchPage(watchUrl, 3600);
          const $q = cheerio.load(resHtml);
          if ($q("#ylBcEp").text().trim() === "Episode") {
            evictFetchCache(watchUrl);
            return;
          }
          const actualResolution = $q("a.yl-reso-btn.active")
            .first()
            .text()
            .trim()
            .toLowerCase();
          const sources = extractInlineStreams(
            $q,
            actualResolution || q,
            watchUrl
          );
          if (sources.length > 0) {
            collected.set(q, { actualResolution, sources });
          }
        });

        let budgetTimer = null;
        const deadlinePromise = new Promise((resolve) => {
          budgetTimer = setTimeout(resolve, softBudgetMs);
        });

        try {
          await Promise.race([Promise.allSettled(tasks), deadlinePromise]);
        } finally {
          if (budgetTimer) clearTimeout(budgetTimer);
        }

        for (const [requestedQ, entry] of collected.entries()) {
          const resolvedQ =
            entry.actualResolution ||
            entry.sources[0]?.quality ||
            requestedQ;
          if (resolvedQ && resolvedQ !== requestedQ && resolutions.includes(resolvedQ)) {
            // Upstream served an existing fallback resolution (e.g. 1080p -> 720p)
            unavailableResolutions.add(requestedQ);
            if (!video_sources[resolvedQ]) {
              video_sources[resolvedQ] = entry.sources;
            }
          } else {
            video_sources[requestedQ] = entry.sources;
          }
        }
      }
    }

    if (unavailableResolutions.size > 0) {
      for (let i = resolutions.length - 1; i >= 0; i--) {
        if (unavailableResolutions.has(resolutions[i])) {
          const removed = resolutions.splice(i, 1)[0];
          delete streaming_links[removed];
        }
      }
    }

    let preferred_stream = null;
    for (const q of [cleanReso, "720p", "480p", "360p", "1080p", active_resolution, "default"]) {
      if (!q || !Array.isArray(video_sources[q])) continue;
      const direct = video_sources[q].find((s) => s.direct);
      if (direct) {
        preferred_stream = direct;
        break;
      }
    }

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
        url: toAbsoluteUrl(href),
      });
    });

    const seenEpIds = new Set();
    const episode_list = [];
    let prev_episode_id = null;
    let next_episode_id = null;

    $('a[href*="episode="]').each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      if (!href || href.includes("reso=")) return;

      const epId = extractQueryParam(href, "episode");
      const label = $(el).text().replace(/\s+/g, " ").trim();
      if (!epId || !label) return;

      const lowerLabel = label.toLowerCase();
      if (lowerLabel.includes("prev")) {
        prev_episode_id = epId;
      } else if (lowerLabel.includes("next")) {
        next_episode_id = epId;
      }

      if (!seenEpIds.has(epId)) {
        seenEpIds.add(epId);
        episode_list.push({ label, episode_id: epId });
      }
    });

    return {
      title,
      series_title,
      series_slug: cleanSlug,
      episode_id: cleanEpisodeId,
      episode_label,
      watch_url: url,
      active_resolution,
      resolutions,
      has_direct_stream: Boolean(preferred_stream),
      preferred_stream,
      video_sources,
      streaming_links,
      download_links,
      navigation: {
        prev_episode_id,
        next_episode_id,
      },
      episode_list,
    };
  } catch (error) {
    console.error(`[scrapeEpisode] ${url}:`, error.message);
    throw error;
  }
}

module.exports = {
  scrapeEpisode,
  decodeYlStreamLink,
  classifyStreamType,
  extractInlineStreams,
};
