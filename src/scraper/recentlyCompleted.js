const { scrapeCompleted } = require("./completed");
const { scrapeOngoing } = require("./ongoing");
const { scrapeLatest } = require("./latest");
const { scrapeSearch } = require("./search");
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

function isFinalEpisodeTitle(title) {
  return /\((end|tamat)\)|\btamat\b/i.test(String(title || ""));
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
 * Scrape recently completed TV/ONA series from the current release year,
 * detecting both Completed status and ex-ongoing titles whose latest episode
 * carries an `(End)` marker even if YLnime has not moved them out of ongoing.
 */
async function scrapeRecentlyCompleted({
  forceRefresh = false,
  currentYear = new Date().getUTCFullYear(),
  scrapeLatestFn = scrapeLatest,
  scrapeOngoingFn = scrapeOngoing,
  scrapeCompletedFn = scrapeCompleted,
  scrapeSearchFn = scrapeSearch,
  scrapeDetailFn = scrapeDetail,
} = {}) {
  try {
    const [
      latestRes,
      ongoingList,
      searchYearList,
      completedPage1,
      completedPage2,
      completedPage3,
    ] = await Promise.all([
      scrapeLatestFn(1, { forceRefresh }).catch(() => ({ items: [] })),
      scrapeOngoingFn({ forceRefresh }).catch(() => []),
      scrapeSearchFn(String(currentYear)).catch(() => []),
      scrapeCompletedFn(1).catch(() => ({ items: [] })),
      scrapeCompletedFn(2).catch(() => ({ items: [] })),
      scrapeCompletedFn(3).catch(() => ({ items: [] })),
    ]);

    const candidateMap = new Map();
    const registerCandidate = (item, priority) => {
      const key = normalizeSlugKey(item?.slug);
      if (!key) return;
      const epsFromBadge = parseBadgeEpisodeCount(item?.day);
      if (epsFromBadge === 1) return; // Skip single-episode Movies/OVAs
      if (!candidateMap.has(key)) {
        candidateMap.set(key, { ...item, _priority: priority });
      }
    };

    for (const item of latestRes?.items || []) {
      registerCandidate(item, 1);
    }
    for (const item of Array.isArray(searchYearList) ? searchYearList : []) {
      registerCandidate(item, 2);
    }
    for (const item of [
      ...(completedPage1?.items || []),
      ...(completedPage2?.items || []),
      ...(completedPage3?.items || []),
    ]) {
      registerCandidate(item, 3);
    }
    for (const item of (Array.isArray(ongoingList) ? ongoingList : []).slice(0, 10)) {
      registerCandidate(item, 4);
    }

    const candidates = Array.from(candidateMap.values()).slice(0, 28);
    const details = await mapWithConcurrency(candidates, 8, async (item) => {
      try {
        return await scrapeDetailFn(item.slug, { forceRefresh });
      } catch {
        return null;
      }
    });

    const parsedEntries = [];
    candidates.forEach((item, idx) => {
      const detail = details[idx];
      if (!detail) return;

      const statusLower = String(detail.status || "").trim().toLowerCase();
      const typeLower = String(detail.type || "").trim().toLowerCase();
      const episodes = Array.isArray(detail.episodes) ? detail.episodes : [];
      const epCount = Number(detail.episode_count) || episodes.length;
      if (typeLower === "movie" || epCount <= 1) return;

      const latestEp = episodes[0] || {};
      const hasEndMarker = isFinalEpisodeTitle(latestEp.episode_title);
      const isFinished = statusLower === "completed" || hasEndMarker;
      if (!isFinished) return;

      const yearNum = Number.parseInt(
        String(detail.year || "").match(/\d{4}/)?.[0] || "0",
        10
      );
      if (!yearNum || yearNum < currentYear - 1) return;

      const lastDateStr = String(latestEp.date || "");
      const lastDateMs = parseIndonesianDateMs(lastDateStr);

      parsedEntries.push({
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

    const currentYearOnly = parsedEntries.filter(
      (e) => e._sortYear >= currentYear
    );
    const selected =
      currentYearOnly.length >= 4 ? currentYearOnly : parsedEntries;

    selected.sort((a, b) => {
      if (b._sortYear !== a._sortYear) return b._sortYear - a._sortYear;
      if (b._sortDateMs !== a._sortDateMs) return b._sortDateMs - a._sortDateMs;
      if (b._hasEndMarker !== a._hasEndMarker) {
        return b._hasEndMarker - a._hasEndMarker;
      }
      return b.episode_count - a.episode_count;
    });

    return selected.map(({ _sortDateMs, _sortYear, _hasEndMarker, ...clean }) => clean);
  } catch (error) {
    console.error("[scrapeRecentlyCompleted]:", error.message);
    throw error;
  }
}

module.exports = {
  scrapeRecentlyCompleted,
  parseIndonesianDateMs,
  parseBadgeEpisodeCount,
  isFinalEpisodeTitle,
};
