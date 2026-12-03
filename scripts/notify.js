const axios = require("axios");
const { BASE_URL, IS_VERCEL } = require("../src/constant/config");

const DEFAULT_API_BASE_URL = "https://ylnime-api.vercel.app";
const STATE_DOC_PATH = "system/anime_notifier_state";
const GLOBAL_TOPIC = "anime_updates";
const GLOBAL_NOTIF_COLLECTION = "anime_notifications";
const RECENTLY_COMPLETED_COLLECTION = "recently_completed_anime";
const ANDROID_CHANNEL_ID = "nimexx_channel_premium_v1";
const MAX_NOTIFS_PER_RUN = 5;
const MAX_STORED_SLUGS = 100;
const MAX_LATEST_EPISODE_CHECKS = 15;
const MAX_ONGOING_EPISODE_CHECKS = 30;
const DETAIL_CONCURRENCY = IS_VERCEL ? 6 : 5;
const VERCEL_CRON_SOFT_BUDGET_MS = 6500;
const VERCEL_MAX_EPISODE_CHECKS = 18;

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_NAMES_ID = [
  "Minggu",
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
];
const MONTH_NAMES_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/**
 * Convert an anime slug into an FCM-safe topic suffix matching Flutter FavoriteService.
 * @param {string} slug Raw anime slug
 * @returns {string} Sanitized suffix (max 490 chars)
 */
function topicSafe(slug) {
  return String(slug || "")
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .slice(0, 490);
}

/**
 * Return the per-anime FCM topic name matching Flutter FavoriteService.topicForAnime.
 * @param {string} slug Raw anime slug
 * @returns {string} FCM topic name
 */
function topicForAnime(slug) {
  return `anime_${topicSafe(slug)}`;
}

/**
 * Get current and previous Indonesian weekday names in WIB (UTC+7).
 * @param {Date} [now=new Date()] Reference timestamp
 * @returns {{ todayDay: string, yesterdayDay: string, todayDateStr: string }}
 */
function getWibContext(now = new Date()) {
  const wib = new Date(now.getTime() + WIB_OFFSET_MS);
  const yesterdayWib = new Date(wib.getTime() - 24 * 60 * 60 * 1000);
  const todayIdx = wib.getUTCDay();
  const yesterdayIdx = (todayIdx + 6) % 7;
  const dayOfMonth = wib.getUTCDate();
  const monthName = MONTH_NAMES_ID[wib.getUTCMonth()];
  const year = wib.getUTCFullYear();
  const yDay = yesterdayWib.getUTCDate();
  const yMonth = MONTH_NAMES_ID[yesterdayWib.getUTCMonth()];
  const yYear = yesterdayWib.getUTCFullYear();

  return {
    todayDay: DAY_NAMES_ID[todayIdx],
    yesterdayDay: DAY_NAMES_ID[yesterdayIdx],
    todayDateStr: `${dayOfMonth} ${monthName} ${year}`.toLowerCase(),
    yesterdayDateStr: `${yDay} ${yMonth} ${yYear}`.toLowerCase(),
  };
}

/**
 * Normalize an episode date string such as "30 November, 2026" for equality checks.
 * @param {string} rawDate Raw date text from YLnime
 * @returns {string} Normalized lowercase date string
 */
function normalizeDateText(rawDate) {
  return String(rawDate || "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Run async mapper over items with bounded concurrency.
 * @template T, R
 * @param {Array<T>} items Input items
 * @param {number} concurrency Max concurrent workers
 * @param {(item: T) => Promise<R>} mapper Async worker
 * @returns {Promise<Array<R>>}
 */
async function mapWithConcurrency(items, concurrency, mapper, deadlineAt = Infinity) {
  const results = new Array(items.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      if (Date.now() >= deadlineAt) {
        return;
      }
      const idx = cursor++;
      results[idx] = await mapper(items[idx]);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Extract 4-digit release year integer from metadata string (0 when unknown).
 * @param {string|number} rawYear Raw year string
 * @returns {number}
 */
function extractReleaseYear(rawYear) {
  const match = String(rawYear || "").match(/(?:19|20)\d{2}/);
  return match ? Number.parseInt(match[0], 10) : 0;
}

/**
 * Perform HTTP GET with bounded retry on transient 429/5xx or network timeout.
 */
async function httpGetWithRetry(httpClient, path, params, maxRetries = 2) {
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await httpClient.get(path, { params });
    } catch (err) {
      lastError = err;
      const status = err?.response?.status || 0;
      const retryable =
        !status || status === 408 || status === 429 || status >= 500;
      if (!retryable || attempt >= maxRetries) {
        throw err;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, 400 * (attempt + 1))
      );
    }
  }
  throw lastError;
}

/**
 * Normalize a thumbnail/poster URL into an absolute https/http URL suitable for FCM & Android.
 * Resolves root-relative paths against centralized BASE_URL and rejects non-HTTP values.
 * @param {string} rawThumb Raw thumbnail URL
 * @returns {string} Absolute HTTP(S) URL or empty string
 */
function resolveThumbUrl(rawThumb) {
  const trimmed = String(rawThumb || "").trim();
  if (!trimmed) return "";
  try {
    const resolved = trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? new URL(trimmed)
      : new URL(trimmed, BASE_URL);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return "";
    }
    return resolved.toString();
  } catch {
    return "";
  }
}

/**
 * Detect new anime series (/latest) and newly released ongoing episodes (/schedule + /latest + /ongoing).
 * On first run (no stored state yet), seeds baseline without blasting notifications.
 * @returns {Promise<{ updates: Array<object>, nextSlugs: Array<string>, nextEpisodeBySlug: Record<string, string> }>}
 */
async function detectUpdates({
  latestItems = [],
  ongoingItems = [],
  scheduleGroups = [],
  existingSlugs = [],
  existingEpisodeBySlug = {},
  existingCompletedSlugs = [],
  wibContext = getWibContext(),
  fetchDetailFn,
  isFirstRun = false,
  currentYear = new Date().getFullYear(),
  maxEpisodeChecks = Infinity,
  deadlineAt = Infinity,
}) {
  const seenSlugSet = new Set(existingSlugs.filter(Boolean));
  const seenCompletedSet = new Set(existingCompletedSlugs.filter(Boolean));
  const nextEpisodeBySlug = { ...existingEpisodeBySlug };
  const updates = [];
  const completedUpdates = [];
  const committedCompletedSlugs = [];
  const notifiedInRun = new Set();
  const committedNewSlugs = [];

  // 1. Check newly added series from /api/v1/latest
  const newSeries = latestItems.filter(
    (item) => item && item.slug && !seenSlugSet.has(item.slug)
  );

  if (!isFirstRun && newSeries.length > 0) {
    const candidates = newSeries.slice(0, MAX_NOTIFS_PER_RUN);
    const details = await mapWithConcurrency(
      candidates,
      DETAIL_CONCURRENCY,
      async (item) => {
        try {
          return await fetchDetailFn(item.slug);
        } catch {
          return null;
        }
      }
    );

    candidates.forEach((item, idx) => {
      const detail = details[idx];
      const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
      const latestEp = episodes[0] || null;
      const isOngoingEpisodeBump =
        episodes.length > 1 ||
        /episode\s*([2-9]|\d{2,})/i.test(String(latestEp?.episode_title || ""));
      if (latestEp?.episode_id) {
        nextEpisodeBySlug[item.slug] = latestEp.episode_id;
      }
      notifiedInRun.add(item.slug);
      committedNewSlugs.push(item.slug);
      updates.push({
        kind: isOngoingEpisodeBump ? "new_episode" : "new_series",
        slug: item.slug,
        title: item.title || detail?.title || item.slug,
        thumb: resolveThumbUrl(item.thumb || detail?.thumb || ""),
        episodeId: latestEp?.episode_id || "",
        episodeTitle: latestEp?.episode_title || "",
      });
    });
  }

  // On first run, seed all latest slugs silently; otherwise only persist previously seen + actually notified slugs
  const seededSlugs = isFirstRun
    ? latestItems.map((item) => item?.slug).filter(Boolean)
    : committedNewSlugs;
  const nextSlugs = Array.from(
    new Set([...seededSlugs, ...existingSlugs.filter(Boolean)])
  ).slice(0, MAX_STORED_SLUGS);

  // 2. Check ongoing / recently-bumped anime releasing new episodes:
  //    schedule (today/yesterday WIB) + top latest items + ongoing list
  const targetDays = new Set([wibContext.todayDay, wibContext.yesterdayDay]);
  const activeCandidateMap = new Map();
  for (const group of scheduleGroups) {
    if (!group || !targetDays.has(group.day)) continue;
    for (const anime of group.anime_list || []) {
      if (anime?.slug && !notifiedInRun.has(anime.slug) && !activeCandidateMap.has(anime.slug)) {
        activeCandidateMap.set(anime.slug, anime);
      }
    }
  }

  for (const item of latestItems.slice(0, MAX_LATEST_EPISODE_CHECKS)) {
    if (
      item?.slug &&
      !notifiedInRun.has(item.slug) &&
      !activeCandidateMap.has(item.slug)
    ) {
      activeCandidateMap.set(item.slug, item);
    }
  }

  for (const item of ongoingItems.slice(0, MAX_ONGOING_EPISODE_CHECKS)) {
    if (
      item?.slug &&
      !notifiedInRun.has(item.slug) &&
      !activeCandidateMap.has(item.slug)
    ) {
      activeCandidateMap.set(item.slug, item);
    }
  }

  const episodeCandidates = Array.from(activeCandidateMap.values()).slice(
    0,
    maxEpisodeChecks
  );
  const candidateDetails = await mapWithConcurrency(
    episodeCandidates,
    DETAIL_CONCURRENCY,
    async (anime) => {
      try {
        return await fetchDetailFn(anime.slug);
      } catch {
        return null;
      }
    },
    deadlineAt
  );

  episodeCandidates.forEach((anime, idx) => {
    const detail = candidateDetails[idx];
    const latestEp = detail?.episodes?.[0];
    if (!latestEp?.episode_id) return;

    const prevEpisodeId = existingEpisodeBySlug[anime.slug];
    const detailStatus = String(detail?.status || "").trim().toLowerCase();
    const detailType = String(detail?.type || "").trim().toLowerCase();
    const releaseYear = extractReleaseYear(detail?.year);
    const isRecentReleaseYear =
      releaseYear === 0 || releaseYear >= currentYear - 1;
    const isFinalEpTitle = /\((end|tamat)\)|\btamat\b/i.test(
      String(latestEp.episode_title || "")
    );
    const epCount =
      Number(detail?.episode_count) ||
      (Array.isArray(detail?.episodes) ? detail.episodes.length : 0);

    if (
      !isFirstRun &&
      detailType !== "movie" &&
      epCount > 1 &&
      isRecentReleaseYear &&
      !seenCompletedSet.has(anime.slug) &&
      (detailStatus === "completed" || isFinalEpTitle)
    ) {
      seenCompletedSet.add(anime.slug);
      committedCompletedSlugs.push(anime.slug);
      completedUpdates.push({
        slug: anime.slug,
        title: anime.title || detail?.title || anime.slug,
        thumb: resolveThumbUrl(anime.thumb || detail?.thumb || ""),
        episodeCount: epCount,
        lastEpisodeId: latestEp.episode_id,
        lastEpisodeTitle: latestEp.episode_title || "",
        lastEpisodeDate: latestEp.date || "",
        year: detail?.year || "",
        completedAtMs: Date.now(),
      });
    }

    if (isFirstRun || notifiedInRun.has(anime.slug)) {
      nextEpisodeBySlug[anime.slug] = latestEp.episode_id;
      return;
    }

    const isKnownChanged =
      Boolean(prevEpisodeId) && prevEpisodeId !== latestEp.episode_id;
    const normalizedDate = normalizeDateText(latestEp.date);
    const isReleasedRecentlyFirstSeen =
      !prevEpisodeId &&
      Boolean(normalizedDate) &&
      (normalizedDate === wibContext.todayDateStr ||
        (wibContext.yesterdayDateStr &&
          normalizedDate === wibContext.yesterdayDateStr));

    if (isKnownChanged || isReleasedRecentlyFirstSeen) {
      if (updates.length < MAX_NOTIFS_PER_RUN) {
        notifiedInRun.add(anime.slug);
        nextEpisodeBySlug[anime.slug] = latestEp.episode_id;
        updates.push({
          kind: "new_episode",
          isCompletedFinal: detailStatus === "completed" || isFinalEpTitle,
          slug: anime.slug,
          title: anime.title || detail?.title || anime.slug,
          thumb: resolveThumbUrl(anime.thumb || detail?.thumb || ""),
          episodeId: latestEp.episode_id,
          episodeTitle: latestEp.episode_title || "",
        });
      }
      // If capped (>= MAX_NOTIFS_PER_RUN), leave prevEpisodeId untouched so the next run picks it up
      return;
    }

    nextEpisodeBySlug[anime.slug] = latestEp.episode_id;
  });

  const nextCompletedSlugs = Array.from(
    new Set([...committedCompletedSlugs, ...existingCompletedSlugs.filter(Boolean)])
  ).slice(0, MAX_STORED_SLUGS);

  return {
    updates,
    completedUpdates,
    nextSlugs,
    nextCompletedSlugs,
    nextEpisodeBySlug,
  };
}

/**
 * Parse service account credentials from FIREBASE_SERVICE_ACCOUNT env variable.
 * Accepts raw JSON or base64-encoded JSON.
 */
function parseServiceAccount(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT env variable is required");
  }
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
  return JSON.parse(decoded);
}

/**
 * Build FCM push payload for a detected anime/episode update.
 * Uses FCM condition so devices subscribed to both global and anime topics get 1 popup.
 */
function buildFcmMessage(update) {
  const animeTopic = topicForAnime(update.slug);
  const title =
    update.kind === "new_episode"
      ? `Episode Baru: ${update.title}`
      : `Anime Terbaru: ${update.title}`;
  const body = update.episodeTitle
    ? update.isCompletedFinal
      ? `${update.episodeTitle} telah rilis (Tamat)!`
      : `${update.episodeTitle} sudah tersedia di Nimexx!`
    : "Sudah bisa ditonton sekarang di Nimexx!";
  const imageUrl = resolveThumbUrl(update.thumb);

  const notification = { title, body };
  const androidNotification = {
    channelId: ANDROID_CHANNEL_ID,
    sound: "notification",
    color: "#FFC107",
    clickAction: "FLUTTER_NOTIFICATION_CLICK",
    tag: `anime_${topicSafe(update.slug)}_${topicSafe(update.episodeId || "new")}`,
  };

  if (imageUrl) {
    notification.imageUrl = imageUrl;
    androidNotification.imageUrl = imageUrl;
  }

  return {
    condition: `'${GLOBAL_TOPIC}' in topics || '${animeTopic}' in topics`,
    notification,
    data: {
      type: update.kind === "new_series" ? "new_series" : "new_episode",
      endpoint: String(update.slug),
      animeEndpoint: String(update.slug),
      animeTitle: String(update.title),
      episodeId: String(update.episodeId || ""),
      episodeTitle: String(update.episodeTitle || ""),
      thumbUrl: imageUrl,
    },
    android: {
      priority: "high",
      notification: androidNotification,
    },
  };
}

/**
 * Write a global in-app notification feed item so users also see updates inside
 * NotificationPage even if OS background FCM delivery or favorite matching missed it.
 */
async function writeGlobalAnimeNotification(FieldValue, db, update, dryRun) {
  const docId = `${topicSafe(update.slug)}_${topicSafe(update.episodeId || "new")}`;
  if (dryRun) {
    console.log(`[dry-run] Would write global feed doc ${GLOBAL_NOTIF_COLLECTION}/${docId}`);
    return docId;
  }

  await db
    .collection(GLOBAL_NOTIF_COLLECTION)
    .doc(docId)
    .set(
      {
        type: update.kind === "new_series" ? "new_series" : "new_episode",
        animeTitle: String(update.title || ""),
        animeEndpoint: String(update.slug || ""),
        episodeId: String(update.episodeId || ""),
        episodeTitle: String(update.episodeTitle || ""),
        thumbUrl: resolveThumbUrl(update.thumb),
        message: update.episodeTitle
          ? `${update.episodeTitle} telah rilis!`
          : "Anime terbaru telah ditambahkan!",
        timestamp: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  return docId;
}

/**
 * Record ongoing series that recently finished airing into Firestore `recently_completed_anime`.
 */
async function writeRecentlyCompletedEntry(FieldValue, db, entry, dryRun) {
  const docId = topicSafe(entry.slug);
  if (dryRun) {
    console.log(
      `[dry-run] Would write ${RECENTLY_COMPLETED_COLLECTION}/${docId}`
    );
    return docId;
  }

  await db
    .collection(RECENTLY_COMPLETED_COLLECTION)
    .doc(docId)
    .set(
      {
        title: String(entry.title || ""),
        slug: String(entry.slug || ""),
        thumb: resolveThumbUrl(entry.thumb),
        episodeCount: Number(entry.episodeCount) || 0,
        lastEpisodeId: String(entry.lastEpisodeId || ""),
        lastEpisodeTitle: String(entry.lastEpisodeTitle || ""),
        lastEpisodeDate: String(entry.lastEpisodeDate || ""),
        year: String(entry.year || ""),
        completedAtMs: Number(entry.completedAtMs) || Date.now(),
        detectedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  return docId;
}

/**
 * Write in-app notifications into users/{uid}/notifications for favorited users.
 */
async function writeFavoriteInAppNotifications(FieldValue, db, update, dryRun) {
  const slugVariants = update.slug.endsWith("/")
    ? [update.slug, update.slug.slice(0, -1)]
    : [update.slug, `${update.slug}/`];

  const favSnap = await db
    .collectionGroup("favorites")
    .where("endpoint", "in", slugVariants)
    .get();

  const uidSet = new Set();
  favSnap.forEach((doc) => {
    const userDoc = doc.ref.parent?.parent;
    if (userDoc?.id) uidSet.add(userDoc.id);
  });

  const uids = Array.from(uidSet);
  if (uids.length === 0) return 0;

  if (dryRun) {
    console.log(
      `[dry-run] Would write ${uids.length} in-app notifications for ${update.slug}`
    );
    return uids.length;
  }

  const notifDoc = {
    type: "new_episode",
    animeTitle: update.title,
    animeEndpoint: update.slug,
    episodeId: update.episodeId || "",
    episodeTitle: update.episodeTitle || "",
    thumbUrl: update.thumb || "",
    message: update.episodeTitle
      ? `${update.episodeTitle} telah rilis!`
      : "Anime terbaru telah ditambahkan!",
    timestamp: FieldValue.serverTimestamp(),
    read: false,
  };

  for (let i = 0; i < uids.length; i += 400) {
    const batch = db.batch();
    for (const uid of uids.slice(i, i + 400)) {
      const ref = db.collection("users").doc(uid).collection("notifications").doc();
      batch.set(ref, notifDoc);
    }
    await batch.commit();
  }

  return uids.length;
}

async function run(options = {}) {
  const dryRun =
    typeof options.dryRun === "boolean"
      ? options.dryRun
      : process.argv.includes("--dry-run");
  const inProcess = Boolean(options.inProcess);
  const apiBase = (process.env.YLNIME_API_BASE_URL || DEFAULT_API_BASE_URL).replace(
    /\/+$/,
    ""
  );

  const { initializeApp, getApps, cert } = require("firebase-admin/app");
  const { getFirestore, FieldValue } = require("firebase-admin/firestore");
  const { getMessaging } = require("firebase-admin/messaging");

  if (getApps().length === 0) {
    const serviceAccount = parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT);
    initializeApp({
      credential: cert(serviceAccount),
    });
  }

  const db = getFirestore();
  const messaging = getMessaging();

  let latestItems = [];
  let ongoingItems = [];
  let scheduleGroups = [];
  let fetchDetailFn;
  let stateSnap;

  const softBudgetMs = inProcess && IS_VERCEL
    ? VERCEL_CRON_SOFT_BUDGET_MS
    : Number(options.deadlineBudgetMs || 120000);
  const deadlineAt = Date.now() + softBudgetMs;

  if (inProcess) {
    const { scrapeLatest } = require("../src/scraper/latest");
    const { scrapeOngoing } = require("../src/scraper/ongoing");
    const { scrapeSchedule } = require("../src/scraper/schedule");
    const { scrapeDetail } = require("../src/scraper/detail");

    const [latestData, ongoingData, scheduleData, snap] = await Promise.all([
      scrapeLatest(1, { forceRefresh: true }).catch(() => ({ items: [] })),
      scrapeOngoing({ forceRefresh: true }).catch(() => []),
      scrapeSchedule({ forceRefresh: true }).catch(() => []),
      db.doc(STATE_DOC_PATH).get(),
    ]);

    latestItems = Array.isArray(latestData?.items) ? latestData.items : [];
    ongoingItems = Array.isArray(ongoingData) ? ongoingData : [];
    scheduleGroups = Array.isArray(scheduleData) ? scheduleData : [];
    stateSnap = snap;
    fetchDetailFn = async (slug) => {
      const clean = slug.replace(/\/+$/, "");
      return scrapeDetail(clean, { forceRefresh: true });
    };
  } else {
    const httpClient = axios.create({
      baseURL: apiBase,
      timeout: 20000,
      headers: { Accept: "application/json" },
    });

    const refreshParams = { refresh: "1", _t: String(Date.now()) };
    const [latestRes, ongoingRes, scheduleRes, snap] = await Promise.all([
      httpGetWithRetry(httpClient, "/api/v1/latest", refreshParams),
      httpGetWithRetry(httpClient, "/api/v1/ongoing", refreshParams).catch(() => ({
        data: { data: [] },
      })),
      httpGetWithRetry(httpClient, "/api/v1/schedule", refreshParams).catch(() => ({
        data: { data: [] },
      })),
      db.doc(STATE_DOC_PATH).get(),
    ]);

    latestItems = Array.isArray(latestRes.data?.data) ? latestRes.data.data : [];
    ongoingItems = Array.isArray(ongoingRes.data?.data) ? ongoingRes.data.data : [];
    scheduleGroups = Array.isArray(scheduleRes.data?.data)
      ? scheduleRes.data.data
      : [];
    stateSnap = snap;
    fetchDetailFn = async (slug) => {
      const clean = slug.replace(/\/+$/, "");
      const res = await httpGetWithRetry(
        httpClient,
        `/api/v1/detail/${encodeURIComponent(clean)}`,
        refreshParams,
        1
      );
      return res.data?.data || null;
    };
  }

  if (
    latestItems.length === 0 &&
    ongoingItems.length === 0 &&
    scheduleGroups.length === 0
  ) {
    console.warn("[notify] Empty response from API; skipping state update.");
    return { ok: false, skipped: true, reason: "empty_api_response", updates: [] };
  }

  const stateData = stateSnap.exists ? stateSnap.data() || {} : {};
  const isFirstRun = !stateSnap.exists;

  const {
    updates,
    completedUpdates,
    nextSlugs,
    nextCompletedSlugs,
    nextEpisodeBySlug,
  } = await detectUpdates({
    latestItems,
    ongoingItems,
    scheduleGroups,
    existingSlugs: Array.isArray(stateData.last_seen_slugs)
      ? stateData.last_seen_slugs
      : [],
    existingCompletedSlugs: Array.isArray(stateData.last_completed_slugs)
      ? stateData.last_completed_slugs
      : [],
    existingEpisodeBySlug:
      stateData.last_episode_by_slug &&
      typeof stateData.last_episode_by_slug === "object"
        ? stateData.last_episode_by_slug
        : {},
    wibContext: getWibContext(),
    fetchDetailFn,
    isFirstRun,
    maxEpisodeChecks:
      inProcess && IS_VERCEL ? VERCEL_MAX_EPISODE_CHECKS : Infinity,
    deadlineAt,
  });

  if (isFirstRun) {
    console.log(
      `[notify] Initial baseline seeded: ${nextSlugs.length} series, ${Object.keys(nextEpisodeBySlug).length} ongoing episodes tracked.`
    );
  } else if (updates.length === 0) {
    console.log("[notify] No new anime or episodes detected.");
  }

  for (const update of updates) {
    const fcmMessage = buildFcmMessage(update);
    if (dryRun) {
      console.log("[dry-run] Would send FCM:", JSON.stringify(fcmMessage));
    } else {
      await messaging.send(fcmMessage);
      console.log(`[notify] Sent FCM (${update.kind}): ${update.title}`);
    }

    try {
      await writeGlobalAnimeNotification(FieldValue, db, update, dryRun);
    } catch (globalErr) {
      console.warn(
        `[notify] Global anime_notifications write failed for ${update.slug}:`,
        globalErr.message
      );
    }

    try {
      const inAppCount = await writeFavoriteInAppNotifications(
        FieldValue,
        db,
        update,
        dryRun
      );
      if (inAppCount > 0) {
        console.log(
          `[notify] Delivered ${inAppCount} in-app favorite notifications for ${update.slug}`
        );
      }
    } catch (favErr) {
      console.warn(
        `[notify] Favorite in-app notification query failed for ${update.slug}:`,
        favErr.message
      );
    }
  }

  for (const completed of completedUpdates || []) {
    try {
      await writeRecentlyCompletedEntry(FieldValue, db, completed, dryRun);
    } catch (compErr) {
      console.warn(
        `[notify] Failed saving recently_completed_anime for ${completed.slug}:`,
        compErr.message
      );
    }
  }

  if (!dryRun) {
    await db.doc(STATE_DOC_PATH).set(
      {
        last_seen_slugs: nextSlugs,
        last_completed_slugs: nextCompletedSlugs,
        last_episode_by_slug: nextEpisodeBySlug,
        updated_at: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  return {
    ok: true,
    isFirstRun,
    sentCount: updates.length,
    updates: updates.map((u) => ({
      kind: u.kind,
      slug: u.slug,
      title: u.title,
      episodeId: u.episodeId,
    })),
  };
}

if (require.main === module) {
  run().catch((err) => {
    console.error("[notify] Fatal error:", err);
    process.exitCode = 1;
  });
}

module.exports = {
  topicSafe,
  topicForAnime,
  getWibContext,
  normalizeDateText,
  extractReleaseYear,
  resolveThumbUrl,
  detectUpdates,
  buildFcmMessage,
  parseServiceAccount,
  writeGlobalAnimeNotification,
  writeRecentlyCompletedEntry,
  run,
};
