const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const app = require("../index");
const {
  topicSafe,
  topicForAnime,
  getWibContext,
  normalizeDateText,
  detectUpdates,
  buildFcmMessage,
  writeGlobalAnimeNotification,
  writeRecentlyCompletedEntry,
} = require("../scripts/notify");

test("topicForAnime sanitizes slugs identically to Flutter FavoriteService", () => {
  assert.equal(
    topicForAnime("komisan-s2-sub-indo/"),
    "anime_komisan_s2_sub_indo_"
  );
  assert.equal(topicSafe("a/b:c?d-1"), "a_b_c_d_1");
  assert.equal(topicSafe("x".repeat(600)).length, 490);
});

test("getWibContext computes Indonesian WIB weekday and date string correctly", () => {
  // 2026-11-30T01:00:00Z = 2026-11-30 08:00 WIB (Senin)
  const ctx = getWibContext(new Date("2026-11-30T01:00:00Z"));
  assert.equal(ctx.todayDay, "Senin");
  assert.equal(ctx.yesterdayDay, "Minggu");
  assert.equal(ctx.todayDateStr, "30 november 2026");
  assert.equal(ctx.yesterdayDateStr, "29 november 2026");
  assert.equal(normalizeDateText("30 November, 2026"), "30 november 2026");
});

test("detectUpdates seeds silently on first run without emitting notifications", async () => {
  const result = await detectUpdates({
    latestItems: [{ title: "Anime A", slug: "anime-a", thumb: "https://t/a.jpg" }],
    scheduleGroups: [
      { day: "Senin", anime_list: [{ title: "Ongoing B", slug: "ongoing-b", thumb: "" }] },
    ],
    existingSlugs: [],
    existingEpisodeBySlug: {},
    wibContext: { todayDay: "Senin", yesterdayDay: "Minggu", todayDateStr: "30 november 2026" },
    fetchDetailFn: async (slug) =>
      slug === "ongoing-b"
        ? { episodes: [{ episode_id: "ep-10", episode_title: "Episode 10", date: "30 November, 2026" }] }
        : { episodes: [{ episode_id: "ep-1", episode_title: "Episode 1", date: "30 November, 2026" }] },
    isFirstRun: true,
  });

  assert.equal(result.updates.length, 0);
  assert.deepEqual(result.nextSlugs, ["anime-a"]);
  assert.equal(result.nextEpisodeBySlug["ongoing-b"], "ep-10");
});

test("detectUpdates detects new series, changed episode IDs, and builds deduplicated FCM payload", async () => {
  const result = await detectUpdates({
    latestItems: [
      { title: "Brand New Anime", slug: "brand-new-sub-indo", thumb: "https://img/new.jpg" },
      { title: "Old Anime", slug: "old-anime", thumb: "" },
    ],
    scheduleGroups: [
      {
        day: "Senin",
        anime_list: [
          { title: "Tensei Kizoku", slug: "tensei-s3", thumb: "https://img/tensei.jpg" },
          { title: "Unchanged Anime", slug: "unchanged", thumb: "" },
          { title: "First Seen Tuesday Today", slug: "selasa-new", thumb: "" },
        ],
      },
      {
        day: "Rabu",
        anime_list: [{ title: "Wednesday Ignored", slug: "wed-anime", thumb: "" }],
      },
    ],
    existingSlugs: ["old-anime"],
    existingEpisodeBySlug: {
      "tensei-s3": "ep-9",
      unchanged: "ep-5",
    },
    wibContext: { todayDay: "Senin", yesterdayDay: "Minggu", todayDateStr: "30 november 2026" },
    fetchDetailFn: async (slug) => {
      if (slug === "brand-new-sub-indo") {
        return { episodes: [{ episode_id: "bn-1", episode_title: "Episode 1" }] };
      }
      if (slug === "tensei-s3") {
        return { episodes: [{ episode_id: "ep-10", episode_title: "Episode 10", date: "30 November, 2026" }] };
      }
      if (slug === "unchanged") {
        return { episodes: [{ episode_id: "ep-5", episode_title: "Episode 5", date: "23 November, 2026" }] };
      }
      if (slug === "selasa-new") {
        return { episodes: [{ episode_id: "sel-1", episode_title: "Episode 1", date: "30 November, 2026" }] };
      }
      throw new Error("Should not fetch non-target days");
    },
    isFirstRun: false,
  });

  assert.equal(result.updates.length, 3);
  assert.deepEqual(
    result.updates.map((u) => [u.kind, u.slug, u.episodeId]),
    [
      ["new_series", "brand-new-sub-indo", "bn-1"],
      ["new_episode", "tensei-s3", "ep-10"],
      ["new_episode", "selasa-new", "sel-1"],
    ]
  );

  const msg = buildFcmMessage(result.updates[1]);
  assert.equal(
    msg.condition,
    "'anime_updates' in topics || 'anime_tensei_s3' in topics"
  );
  assert.equal(msg.data.type, "new_episode");
  assert.equal(msg.data.animeEndpoint, "tensei-s3");
  assert.equal(msg.android.notification.channelId, "nimexx_channel_premium_v1");
  assert.equal(msg.notification.imageUrl, "https://img/tensei.jpg");
  assert.equal(msg.android.notification.imageUrl, "https://img/tensei.jpg");
  assert.equal(
    msg.android.notification.clickAction,
    "FLUTTER_NOTIFICATION_CLICK"
  );
});

test("detectUpdates checks latest and ongoing episode bumps even without schedule entry and preserves capped items", async () => {
  const newSeries = Array.from({ length: 7 }, (_, i) => ({
    title: `Series ${i + 1}`,
    slug: `series-${i + 1}`,
    thumb: `/cover/series-${i + 1}.jpg`,
  }));

  const capped = await detectUpdates({
    latestItems: newSeries,
    ongoingItems: [{ title: "Unscheduled Ongoing", slug: "unsched", thumb: "" }],
    scheduleGroups: [],
    existingSlugs: [],
    existingEpisodeBySlug: { unsched: "ep-11" },
    wibContext: { todayDay: "Senin", yesterdayDay: "Minggu", todayDateStr: "2 desember 2026" },
    fetchDetailFn: async (slug) => {
      if (slug === "unsched") {
        return { episodes: [{ episode_id: "ep-12", episode_title: "Episode 12" }] };
      }
      return { episodes: [{ episode_id: `${slug}-ep-1`, episode_title: "Episode 1" }] };
    },
    isFirstRun: false,
  });

  // Only 5 notifications sent; series-6, series-7 and unsched must NOT be marked seen yet
  assert.equal(capped.updates.length, 5);
  assert.equal(capped.nextSlugs.includes("series-6"), false);
  assert.equal(capped.nextSlugs.includes("series-7"), false);
  assert.equal(capped.nextEpisodeBySlug["unsched"], "ep-11");

  // Resolve relative thumb URL cleanly
  const firstMsg = buildFcmMessage(capped.updates[0]);
  assert.match(firstMsg.notification.imageUrl, /^https:\/\/.*\/cover\/series-1\.jpg$/);

  // Next run without new series catches unsched ep-12 from ongoingItems
  const followUp = await detectUpdates({
    latestItems: [],
    ongoingItems: [{ title: "Unscheduled Ongoing", slug: "unsched", thumb: "" }],
    scheduleGroups: [],
    existingSlugs: capped.nextSlugs,
    existingEpisodeBySlug: capped.nextEpisodeBySlug,
    wibContext: { todayDay: "Senin", yesterdayDay: "Minggu", todayDateStr: "2 desember 2026" },
    fetchDetailFn: async (slug) =>
      slug === "unsched"
        ? { episodes: [{ episode_id: "ep-12", episode_title: "Episode 12" }] }
        : null,
    isFirstRun: false,
  });

  assert.equal(followUp.updates.length, 1);
  assert.equal(followUp.updates[0].kind, "new_episode");
  assert.equal(followUp.updates[0].slug, "unsched");
  assert.equal(followUp.nextEpisodeBySlug["unsched"], "ep-12");
});

test("detectUpdates distinguishes multi-episode bumps and catches delayed yesterday releases", async () => {
  const result = await detectUpdates({
    latestItems: [
      { title: "Ongoing Series", slug: "ongoing-10", thumb: "https://img/o.jpg" },
    ],
    scheduleGroups: [
      {
        day: "Rabu",
        anime_list: [{ title: "Delayed Yesterday", slug: "yest-ep", thumb: "" }],
      },
    ],
    existingSlugs: [],
    existingEpisodeBySlug: {},
    wibContext: {
      todayDay: "Kamis",
      yesterdayDay: "Rabu",
      todayDateStr: "3 desember 2026",
      yesterdayDateStr: "2 desember 2026",
    },
    fetchDetailFn: async (slug) => {
      if (slug === "ongoing-10") {
        return {
          episodes: [
            { episode_id: "o-10", episode_title: "Episode 10", date: "3 Desember, 2026" },
            { episode_id: "o-9", episode_title: "Episode 9", date: "26 November, 2026" },
          ],
        };
      }
      return {
        episodes: [{ episode_id: "y-9", episode_title: "Episode 9", date: "2 Desember, 2026" }],
      };
    },
    isFirstRun: false,
  });

  assert.equal(result.updates.length, 2);
  assert.equal(result.updates[0].kind, "new_episode");
  assert.equal(result.updates[1].slug, "yest-ep");

  const docId = await writeGlobalAnimeNotification(null, null, result.updates[0], true);
  assert.equal(docId, "ongoing_10_o_10");
});

test("/api/v1/cron/notify enforces CRON_SECRET and handles missing env safely", async () => {
  const prevSecret = process.env.CRON_SECRET;
  const server = app.listen(0);
  const { port } = server.address();

  const requestStatus = (path, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.get(
        { hostname: "127.0.0.1", port, path, headers },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on("error", reject);
    });

  try {
    delete process.env.CRON_SECRET;
    assert.equal(await requestStatus("/api/v1/cron/notify"), 503);

    process.env.CRON_SECRET = "super-secret-cron";
    assert.equal(await requestStatus("/api/v1/cron/notify"), 401);
    assert.equal(
      await requestStatus("/api/v1/cron/notify", {
        Authorization: "Bearer wrong-secret",
      }),
      401
    );
  } finally {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
    server.close();
  }
});

test("detectUpdates captures finished ex-ongoing series into completedUpdates without duplicates or classic re-uploads", async () => {
  const res = await detectUpdates({
    currentYear: 2026,
    latestItems: [],
    ongoingItems: [
      { title: "Frieren S2", slug: "frieren-s2", thumb: "https://img/f.jpg" },
      { title: "Already Recorded", slug: "already-done", thumb: "" },
      { title: "Classic 2012 Reupload", slug: "classic-2012", thumb: "" },
    ],
    scheduleGroups: [],
    existingSlugs: [],
    existingCompletedSlugs: ["already-done"],
    existingEpisodeBySlug: {
      "frieren-s2": "ep-11",
      "already-done": "ep-12",
      "classic-2012": "c-23",
    },
    wibContext: { todayDay: "Kamis", yesterdayDay: "Rabu", todayDateStr: "3 desember 2026" },
    fetchDetailFn: async (slug) => {
      if (slug === "frieren-s2") {
        return {
          title: "Frieren S2",
          status: "Completed",
          type: "TV",
          year: "2026",
          episode_count: 12,
          episodes: [{ episode_id: "ep-12", episode_title: "Episode 12 (End)", date: "3 Desember, 2026" }],
        };
      }
      if (slug === "classic-2012") {
        return {
          title: "Classic 2012 Reupload",
          status: "Completed",
          type: "TV",
          year: "2012",
          episode_count: 24,
          episodes: [{ episode_id: "c-24", episode_title: "Episode 24 (End)", date: "3 Desember, 2026" }],
        };
      }
      return {
        title: "Already Recorded",
        status: "Completed",
        type: "TV",
        year: "2026",
        episode_count: 12,
        episodes: [{ episode_id: "ep-12", episode_title: "Episode 12 (End)" }],
      };
    },
    isFirstRun: false,
  });

  assert.equal(res.completedUpdates.length, 1);
  assert.equal(res.completedUpdates[0].slug, "frieren-s2");
  assert.equal(res.updates[0].isCompletedFinal, true);
  assert.match(buildFcmMessage(res.updates[0]).notification.body, /\(Tamat\)/);

  const compDocId = await writeRecentlyCompletedEntry(null, null, res.completedUpdates[0], true);
  assert.equal(compDocId, "frieren_s2");
});
