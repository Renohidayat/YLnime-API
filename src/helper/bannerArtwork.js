const axios = require("axios");

const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const KITSU_ENDPOINT = "https://kitsu.io/api/edge/anime";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 300;

const bannerCache = new Map();

const NOISE_TAG_RE =
  /\s*[\(\[]\s*(?:fix|hd|bd|reupload|remake|batch|uncensored|sub\s*indo|subtitle\s*indonesia|end|tamat)\s*[\)\]]/gi;
const TRAILING_SUB_RE =
  /\s*[-–|]?\s*(?:subtitle\s+indonesia|sub\s+indo)\b.*$/gi;
const ANILIST_ID_RE = /anilist-(\d+)/i;

/**
 * Cleans YLnime upload tags like `(Fix)`, `(HD)`, `Sub Indo` from anime titles
 * for accurate AniList / Kitsu metadata searches.
 * @param {string} title
 * @returns {string}
 */
function cleanAnimeSearchTitle(title = "") {
  const original = String(title).trim();
  if (!original) return "";
  const cleaned = original
    .replace(NOISE_TAG_RE, " ")
    .replace(TRAILING_SUB_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || original;
}

/**
 * Extracts embedded AniList ID from YLnime cover paths like `series-1581-anilist-918-*.png`.
 * @param {string} thumb
 * @returns {number|null}
 */
function extractAnilistIdFromThumb(thumb = "") {
  const match = String(thumb).match(ANILIST_ID_RE);
  if (!match) return null;
  const id = Number.parseInt(match[1], 10);
  return Number.isFinite(id) ? id : null;
}

function normalizeForCompare(str = "") {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreMediaTitle(queryNorm, media) {
  if (!queryNorm || !media || !media.title) return 0;
  let best = 0;
  for (const field of ["romaji", "english", "native"]) {
    const candNorm = normalizeForCompare(media.title[field] || "");
    if (!candNorm) continue;
    if (candNorm === queryNorm) {
      best = Math.max(best, 100);
    } else if (candNorm.startsWith(queryNorm) || queryNorm.startsWith(candNorm)) {
      const diff = Math.min(Math.abs(candNorm.length - queryNorm.length), 35);
      best = Math.max(best, 60 - diff);
    } else if (candNorm.includes(queryNorm) || queryNorm.includes(candNorm)) {
      const diff = Math.min(Math.abs(candNorm.length - queryNorm.length), 25);
      best = Math.max(best, 40 - diff);
    }
  }
  return best;
}

/**
 * Picks closest AniList media candidate by title similarity, breaking ties by bannerImage availability.
 * @param {Array} candidates
 * @param {string} cleanedTitle
 * @returns {{id: number, bannerImage: string, coverExtraLarge: string}|null}
 */
function pickBestAniListMedia(candidates, cleanedTitle) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const queryNorm = normalizeForCompare(cleanedTitle);
  let bestMedia = null;
  let bestScore = -1;

  for (const media of candidates) {
    if (!media || typeof media !== "object") continue;
    const titleScore = scoreMediaTitle(queryNorm, media);
    const hasBanner = Boolean(media.bannerImage && String(media.bannerImage).trim());
    const score = titleScore + (hasBanner ? 15 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestMedia = media;
    }
  }

  if (!bestMedia) return null;
  const cover = bestMedia.coverImage || {};
  return {
    id: Number(bestMedia.id) || 0,
    bannerImage: String(bestMedia.bannerImage || "").trim(),
    coverExtraLarge: String(cover.extraLarge || cover.large || "").trim(),
  };
}

function getCachedBanner(key) {
  const entry = bannerCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expireAt) {
    bannerCache.delete(key);
    return null;
  }
  return entry.url;
}

function setCachedBanner(key, url) {
  if (!key || !url) return;
  if (bannerCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = bannerCache.keys().next().value;
    if (oldestKey !== undefined) bannerCache.delete(oldestKey);
  }
  bannerCache.set(key, { url, expireAt: Date.now() + CACHE_TTL_MS });
}

async function fetchAniListBatch(inputs) {
  if (!inputs.length) return {};
  const varDefs = [];
  const variables = {};
  const fields = [];

  inputs.forEach((input, idx) => {
    if (input.anilistId) {
      fields.push(
        `m${idx}: Media(id: ${input.anilistId}, type: ANIME) { id title { romaji english native } bannerImage coverImage { extraLarge large } }`
      );
    } else {
      const varName = `q${idx}`;
      varDefs.push(`$${varName}: String`);
      variables[varName] = input.cleanedTitle;
      fields.push(
        `m${idx}: Page(page: 1, perPage: 4) { media(search: $${varName}, type: ANIME) { id title { romaji english native } bannerImage coverImage { extraLarge large } } }`
      );
    }
  });

  const varHeader = varDefs.length ? `(${varDefs.join(", ")})` : "";
  const query = `query ${varHeader} { ${fields.join("\n")} }`;

  const response = await axios.post(
    ANILIST_ENDPOINT,
    { query, variables },
    {
      timeout: 3500,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    }
  );

  const data = response?.data?.data;
  if (!data || typeof data !== "object") return {};

  const out = {};
  inputs.forEach((input, idx) => {
    const node = data[`m${idx}`];
    if (!node || typeof node !== "object") return;
    if (input.anilistId && node.id) {
      const cover = node.coverImage || {};
      out[input.key] = {
        id: Number(node.id) || 0,
        bannerImage: String(node.bannerImage || "").trim(),
        coverExtraLarge: String(cover.extraLarge || cover.large || "").trim(),
      };
    } else if (Array.isArray(node.media)) {
      const picked = pickBestAniListMedia(node.media, input.cleanedTitle);
      if (picked) out[input.key] = picked;
    }
  });
  return out;
}

async function fetchKitsuBanner(cleanedTitle) {
  try {
    const response = await axios.get(KITSU_ENDPOINT, {
      params: { "filter[text]": cleanedTitle, "page[limit]": 2 },
      timeout: 3000,
      headers: { Accept: "application/vnd.api+json" },
    });
    const list = response?.data?.data;
    if (!Array.isArray(list)) return "";
    for (const item of list) {
      const cover = item?.attributes?.coverImage;
      const url = String(cover?.original || cover?.large || "").trim();
      if (url) return url;
    }
  } catch {
    // Graceful fallback if Kitsu is unreachable
  }
  return "";
}

/**
 * Mutates items (up to maxItems) in-place to attach `bannerImage` URL from
 * AniList / Kitsu. Fails silently so scraping endpoints remain resilient.
 * @param {Array} items
 * @param {number} maxItems
 */
async function enrichPopularBanners(items, maxItems = 15) {
  if (!Array.isArray(items) || items.length === 0) return items;
  try {
    const pending = [];
    const seenKeys = new Set();
    const limit = Math.min(items.length, maxItems);

    for (let i = 0; i < limit; i++) {
      const item = items[i];
      if (!item || item.bannerImage) continue;
      const key = String(item.slug || item.title || "").trim().toLowerCase();
      if (!key) continue;

      const cached = getCachedBanner(key);
      if (cached) {
        item.bannerImage = cached;
        continue;
      }

      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const cleanedTitle = cleanAnimeSearchTitle(item.title);
      if (!cleanedTitle) continue;
      pending.push({
        key,
        cleanedTitle,
        anilistId: extractAnilistIdFromThumb(item.thumb),
      });
    }

    if (pending.length === 0) return items;

    const anilistMatches = await fetchAniListBatch(pending);
    const resolvedByKey = {};

    await Promise.all(
      pending.map(async (input) => {
        const match = anilistMatches[input.key];
        if (match?.bannerImage) {
          resolvedByKey[input.key] = match.bannerImage;
          setCachedBanner(input.key, match.bannerImage);
          return;
        }
        const kitsuUrl = await fetchKitsuBanner(input.cleanedTitle);
        const best = kitsuUrl || match?.coverExtraLarge || "";
        if (best) {
          resolvedByKey[input.key] = best;
          setCachedBanner(input.key, best);
        }
      })
    );

    for (let i = 0; i < limit; i++) {
      const item = items[i];
      if (!item || item.bannerImage) continue;
      const key = String(item.slug || item.title || "").trim().toLowerCase();
      if (resolvedByKey[key]) {
        item.bannerImage = resolvedByKey[key];
      }
    }
  } catch {
    // Non-fatal: keep original YLnime thumbnails intact if metadata lookup fails
  }
  return items;
}

function clearBannerCache() {
  bannerCache.clear();
}

module.exports = {
  cleanAnimeSearchTitle,
  extractAnilistIdFromThumb,
  pickBestAniListMedia,
  enrichPopularBanners,
  clearBannerCache,
};
