const { scrapeCompleted } = require("./completed");
const { scrapeOngoing } = require("./ongoing");
const { scrapeLatest } = require("./latest");
const { scrapeDetail } = require("./detail");

const MONTHS_ID = {
  januari: 0,
  februari: 1,
  maret: 2,
  april: 3,
  mei: 4,
  juni: 5,
  juli: 6,
  agustus: 7,
  september: 8,
  oktober: 9,
  november: 10,
  desember: 11,
};

function normalizeSlugKey(slug) {
  return String(slug || "")
    .replace(/\/+$/, "")
    .trim()
    .toLowerCase();
}

function parseBadgeEpisodeCount(dayText) {
  const match = String(dayText || "").match(/(\d+)\s*eps/i);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function parseIndonesianDateMs(dateText) {
  const clean = String(dateText || "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const match = clean.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/);
  if (!match) return 0;
  const day = Number.parseInt(match[1], 10);
  const month = MONTHS_ID[match[2]];
  const year = Number.parseInt(match[3], 10);
  if (month === undefined || !Number.isInteger(day) || !Number.isInteger(year)) {
    return 0;
  }
  return Date.UTC(year, month, day);
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await mapper(items[idx]);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Scrape recently completed TV/ONA series (ex-ongoing), excluding 1-episode movies
 * and currently airing ongoing titles, ordered by newest final release date / year.
 */
async function scrapeRecentlyCompleted({
  forceRefresh = false,
  scrapeLatestFn = scrapeLatest,
  scrapeOngoingFn = scrapeOngoing,
  scrapeCompletedFn = scrapeCompleted,
  scrapeDetailFn = scrapeDetail,
} = {}) {
  try {
    const [latestRes, ongoingList, completedPage1, completedPage2] =
      await Promise.all([
        scrapeLatestFn(1, { forceRefresh }).catch(() => ({ items: [] })),
        scrapeOngoingFn({ forceRefresh }).catch(() => []),
        scrapeCompletedFn(1).catch(() => ({ items: [] })),
        scrapeCompletedFn(2).catch(() => ({ items: [] })),
      ]);

    const ongoingSet = new Set(
      (Array.isArray(ongoingList) ? ongoingList : [])
        .map((a) => normalizeSlugKey(a?.slug))
        .filter(Boolean)
    );

    const candidateMap = new Map();
    const registerCandidate = (item, priority) => {
      const key = normalizeSlugKey(item?.slug);
      if (!key || ongoingSet.has(key)) return;
      const epsFromBadge = parseBadgeEpisodeCount(item?.day);
      if (epsFromBadge === 1) return; // Skip single-episode Movies/OVAs
      if (!candidateMap.has(key)) {
        candidateMap.set(key, { ...item, _priority: priority });
      }
    };

    for (const item of latestRes?.items || []) {
      registerCandidate(item, 1);
    }
    for (const item of [
      ...(completedPage1?.items || []),
      ...(completedPage2?.items || []),
    ]) {
      registerCandidate(item, 2);
    }

    const candidates = Array.from(candidateMap.values()).slice(0, 18);
    const details = await mapWithConcurrency(candidates, 6, async (item) => {
      try {
        return await scrapeDetailFn(item.slug, { forceRefresh });
      } catch {
        return null;
      }
    });

    const results = [];
    candidates.forEach((item, idx) => {
      const detail = details[idx];
      if (!detail) return;

      const statusLower = String(detail.status || "").trim().toLowerCase();
      const typeLower = String(detail.type || "").trim().toLowerCase();
      const episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
      const epCount = Number(detail.episode_count) || episodes.length;

      if (typeLower === "movie" || epCount <= 1) return;
      if (statusLower && statusLower !== "completed") return;

      const latestEp = episodes[0] || {};
      const lastDateStr = String(latestEp.date || "");
      const lastDateMs = parseIndonesianDateMs(lastDateStr);
      const yearNum = Number.parseInt(String(detail.year || "").match(/\d{4}/)?.[0] || "0", 10);
      const hasEndMarker = /\((end|tamat)\)|\btamat\b/i.test(
        String(latestEp.episode_title || "")
      );

      results.push({
        title: detail.title || item.title,
        slug: detail.slug || item.slug,
        thumb: detail.thumb || item.thumb || "",
        day: `Baru Tamat · ${epCount} Eps`,
        year: detail.year || "",
        type: detail.type || "TV",
        episode_count: epCount,
        last_episode_title: latestEp.episode_title || "",
        last_episode_date: lastDateStr,
        _sortDateMs: lastDateMs,
        _sortYear: yearNum,
        _hasEndMarker: hasEndMarker ? 1 : 0,
      });
    });

    results.sort((a, b) => {
      if (b._sortDateMs !== a._sortDateMs) return b._sortDateMs - a._sortDateMs;
      if (b._sortYear !== a._sortYear) return b._sortYear - a._sortYear;
      if (b._hasEndMarker !== a._hasEndMarker) {
        return b._hasEndMarker - a._hasEndMarker;
      }
      return b.episode_count - a.episode_count;
    });

    return results.map(({ _sortDateMs, _sortYear, _hasEndMarker, ...clean }) => clean);
  } catch (error) {
    console.error("[scrapeRecentlyCompleted]:", error.message);
    throw error;
  }
}

module.exports = {
  scrapeRecentlyCompleted,
  parseIndonesianDateMs,
  parseBadgeEpisodeCount,
};
