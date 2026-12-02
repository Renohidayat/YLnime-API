const test = require("node:test");
const assert = require("node:assert/strict");
const {
  topicSafe,
  topicForAnime,
  getWibContext,
  normalizeDateText,
  detectUpdates,
  buildFcmMessage,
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
