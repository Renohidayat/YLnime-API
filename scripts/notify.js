const axios = require("axios");

const DEFAULT_API_BASE_URL = "https://ylnime-api.vercel.app";
const STATE_DOC_PATH = "system/anime_notifier_state";
const GLOBAL_TOPIC = "anime_updates";
const ANDROID_CHANNEL_ID = "nimexx_channel_premium_v1";
const MAX_NOTIFS_PER_RUN = 5;
const MAX_STORED_SLUGS = 100;
const DETAIL_CONCURRENCY = 3;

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
  const todayIdx = wib.getUTCDay();
  const yesterdayIdx = (todayIdx + 6) % 7;
  const dayOfMonth = wib.getUTCDate();
  const monthName = MONTH_NAMES_ID[wib.getUTCMonth()];
  const year = wib.getUTCFullYear();

  return {
    todayDay: DAY_NAMES_ID[todayIdx],
    yesterdayDay: DAY_NAMES_ID[yesterdayIdx],
    todayDateStr: `${dayOfMonth} ${monthName} ${year}`.toLowerCase(),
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
 * Detect new anime series (/latest) and newly released ongoing episodes (/schedule + /detail).
 * On first run (no stored state yet), seeds baseline without blasting notifications.
 * @returns {Promise<{ updates: Array<object>, nextSlugs: Array<string>, nextEpisodeBySlug: Record<string, string> }>}
 */
async function detectUpdates({
  latestItems = [],
  scheduleGroups = [],
  existingSlugs = [],
  existingEpisodeBySlug = {},
  wibContext = getWibContext(),
  fetchDetailFn,
  isFirstRun = false,
}) {
  const seenSlugSet = new Set(existingSlugs.filter(Boolean));
  const nextEpisodeBySlug = { ...existingEpisodeBySlug };
  const updates = [];
  const notifiedInRun = new Set();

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
      const latestEp = detail?.episodes?.[0] || null;
      if (latestEp?.episode_id) {
        nextEpisodeBySlug[item.slug] = latestEp.episode_id;
      }
      notifiedInRun.add(item.slug);
      updates.push({
        kind: "new_series",
        slug: item.slug,
        title: item.title || detail?.title || item.slug,
        thumb: item.thumb || detail?.thumb || "",
        episodeId: latestEp?.episode_id || "",
        episodeTitle: latestEp?.episode_title || "",
      });
    });
  }

  // Merge new slugs ahead of existing ones, capped cleanly
  const nextSlugs = Array.from(
    new Set([
      ...latestItems.map((item) => item?.slug).filter(Boolean),
      ...existingSlugs.filter(Boolean),
    ])
  ).slice(0, MAX_STORED_SLUGS);

  // 2. Check ongoing anime releasing today or yesterday in WIB
  const targetDays = new Set([wibContext.todayDay, wibContext.yesterdayDay]);
  const activeOngoingMap = new Map();
  for (const group of scheduleGroups) {
    if (!group || !targetDays.has(group.day)) continue;
    for (const anime of group.anime_list || []) {
      if (anime?.slug && !activeOngoingMap.has(anime.slug)) {
        activeOngoingMap.set(anime.slug, anime);
      }
    }
  }

  const ongoingCandidates = Array.from(activeOngoingMap.values());
  const ongoingDetails = await mapWithConcurrency(
    ongoingCandidates,
    DETAIL_CONCURRENCY,
    async (anime) => {
      try {
        return await fetchDetailFn(anime.slug);
      } catch {
        return null;
      }
    }
  );

  ongoingCandidates.forEach((anime, idx) => {
    const detail = ongoingDetails[idx];
    const latestEp = detail?.episodes?.[0];
    if (!latestEp?.episode_id) return;

    const prevEpisodeId = existingEpisodeBySlug[anime.slug];
    nextEpisodeBySlug[anime.slug] = latestEp.episode_id;

    if (isFirstRun || notifiedInRun.has(anime.slug)) return;

    const isKnownChanged =
      Boolean(prevEpisodeId) && prevEpisodeId !== latestEp.episode_id;
    const isReleasedTodayFirstSeen =
      !prevEpisodeId &&
      normalizeDateText(latestEp.date) === wibContext.todayDateStr;

    if (
      (isKnownChanged || isReleasedTodayFirstSeen) &&
      updates.length < MAX_NOTIFS_PER_RUN
    ) {
      notifiedInRun.add(anime.slug);
      updates.push({
        kind: "new_episode",
        slug: anime.slug,
        title: anime.title || detail?.title || anime.slug,
        thumb: anime.thumb || detail?.thumb || "",
        episodeId: latestEp.episode_id,
        episodeTitle: latestEp.episode_title || "",
      });
    }
  });

  return {
    updates,
    nextSlugs,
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
    ? `${update.episodeTitle} sudah tersedia di Nimexx!`
    : "Sudah bisa ditonton sekarang di Nimexx!";

  return {
    condition: `'${GLOBAL_TOPIC}' in topics || '${animeTopic}' in topics`,
    notification: { title, body },
    data: {
      type: "new_episode",
      endpoint: String(update.slug),
      animeEndpoint: String(update.slug),
      animeTitle: String(update.title),
      episodeId: String(update.episodeId || ""),
      episodeTitle: String(update.episodeTitle || ""),
      thumbUrl: String(update.thumb || ""),
    },
    android: {
      priority: "high",
      notification: {
        channelId: ANDROID_CHANNEL_ID,
        sound: "notification",
        color: "#FFC107",
      },
    },
  };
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

async function run() {
  const dryRun = process.argv.includes("--dry-run");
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

  const httpClient = axios.create({
    baseURL: apiBase,
    timeout: 15000,
    headers: { Accept: "application/json" },
  });

  const [latestRes, scheduleRes, stateSnap] = await Promise.all([
    httpClient.get("/api/v1/latest"),
    httpClient.get("/api/v1/schedule").catch(() => ({ data: { data: [] } })),
    db.doc(STATE_DOC_PATH).get(),
  ]);

  const latestItems = Array.isArray(latestRes.data?.data)
    ? latestRes.data.data
    : [];
  const scheduleGroups = Array.isArray(scheduleRes.data?.data)
    ? scheduleRes.data.data
    : [];

  if (latestItems.length === 0 && scheduleGroups.length === 0) {
    console.warn("[notify] Empty response from API; skipping state update.");
    return;
  }

  const stateData = stateSnap.exists ? stateSnap.data() || {} : {};
  const isFirstRun = !stateSnap.exists;

  const { updates, nextSlugs, nextEpisodeBySlug } = await detectUpdates({
    latestItems,
    scheduleGroups,
    existingSlugs: Array.isArray(stateData.last_seen_slugs)
      ? stateData.last_seen_slugs
      : [],
    existingEpisodeBySlug:
      stateData.last_episode_by_slug &&
      typeof stateData.last_episode_by_slug === "object"
        ? stateData.last_episode_by_slug
        : {},
    wibContext: getWibContext(),
    fetchDetailFn: async (slug) => {
      const clean = slug.replace(/\/+$/, "");
      const res = await httpClient.get(`/api/v1/detail/${encodeURIComponent(clean)}`);
      return res.data?.data || null;
    },
    isFirstRun,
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

  if (!dryRun) {
    await db.doc(STATE_DOC_PATH).set(
      {
        last_seen_slugs: nextSlugs,
        last_episode_by_slug: nextEpisodeBySlug,
        updated_at: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }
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
  detectUpdates,
  buildFcmMessage,
  parseServiceAccount,
};
