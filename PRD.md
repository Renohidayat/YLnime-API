# PRD — YLnime Anime REST API

> Product Requirements Document untuk REST API yang melakukan web scraping data anime dari **https://ylnime.com**.

---

## 1. Ringkasan Proyek

Membangun REST API berbasis **Node.js + Express** yang mengambil (scraping) data anime dari situs `ylnime.com`, mengolahnya dari HTML menjadi JSON, lalu menyajikannya lewat endpoint yang rapi dan konsisten. Proyek ini mengadaptasi arsitektur dari `API-NIMEXX` (yang men-scrape otakudesu.blog) tetapi disesuaikan sepenuhnya dengan struktur HTML dan pola URL milik YLnime.

---

## 2. Tech Stack

| Layer | Teknologi |
| :--- | :--- |
| Runtime | Node.js (v18+) |
| Framework | Express.js |
| HTTP Client | Axios |
| HTML Parser | Cheerio |
| Caching | In-memory `Map` (response-level & fetch-level) |
| Deployment | Vercel (serverless) atau VPS (long-running) |
| Linting | ESLint (opsional) |

> **Tidak memakai** Puppeteer, Playwright, atau headless browser. Semua data diambil via HTTP GET biasa — terbukti semua halaman YLnime mengembalikan HTML yang sudah di-render server-side (SSR).

---

## 3. Target Scraping — Peta Halaman YLnime

Berikut hasil inspeksi langsung ke `ylnime.com` pada 29 November 2026:

| Halaman | URL YLnime | HTTP Status | Data yang Tersedia |
| :--- | :--- | :--- | :--- |
| Beranda | `/index.php` | 200 (248 KB) | Slider banner, anime populer, ongoing terbaru, top anime, movie picks |
| Ongoing | `/ongoing.php` | 200 (67 KB) | 51 seri anime sedang tayang, format `.card` |
| Completed | `/completed.php` | 200 | Anime tamat, format `.card` |
| Movie | `/movies.php` | 200 | 50 movie anime, format `.card` |
| Genre List | `/genre.php` | 200 | Daftar genre (`genre.php?g=action`, `?g=adventure`, dst.) |
| Genre Page | `/genre.php?g={genre}` | 200 | 25 anime per genre, format `.card` |
| Daftar A-Z | `/anime-list.php` | 200 | 40+ seri, format list |
| Jadwal Rilis | `/jadwals.php` | 200 | 51 anime, dikelompokkan per hari (`div.day-header`) |
| Terbaru | `/baru.php` | 200 | 25 anime baru diupload |
| Rekomendasi | `/rekomendasi.php` | 200 | Anime rekomendasi |
| Pencarian | `/index.php?search={query}` | 200 | 9 hasil untuk contoh "naruto" |
| Detail Seri | `/?series={slug}` | 200 (703 KB) | Judul, poster, tipe (TV/OVA/Movie), tahun, sinopsis, daftar episode + tanggal rilis, genre badges, Schema.org JSON-LD |
| Halaman Episode | `/?series={slug}&episode={id}` | 200 (122 KB) | Judul episode, pilihan resolusi (360p/480p/720p/1080p), link streaming halaman, link download, navigasi episode |

### Catatan Penting dari Inspeksi

- **Server:** `LiteSpeed` — **BUKAN Cloudflare**. Tidak ada challenge anti-bot `Just a moment...`. Fetcher `axios` biasa langsung mendapat HTML lengkap.
- **Pola URL:**
  - Seri: `index.php?series={slug}` atau `?series={slug}`
  - Episode: `?series={slug}&episode={id}` (contoh: `al-150441-1180`)
  - Resolusi: `?series={slug}&episode={id}&reso={360p|480p|720p|1080p}`
  - Genre: `genre.php?g={genre_slug}`
  - Pencarian: `index.php?search={query}`
  - Streaming: `/{slug}/streaming/{ep_num}/{quality}/{hash}/`
  - Download: `/{slug}/download/{ep_num}/{quality}/{hash}/`
- **Struktur Card HTML (ongoing/completed/movie):**
  ```html
  <div class="card h-100">
    <div class="card-img-wrapper">
      <span class="badge-corner">Minggu</span>
      <img src="https://myanimelist.net/images/anime/..." class="card-img-top" alt="One Piece">
      <a href="index.php?series=1piece-sub-indo" class="stretched-link"></a>
    </div>
    <div class="card-body">...</div>
  </div>
  ```
- **Detail Series:** Mengandung Schema.org JSON-LD (`@type: TVSeries`), tipe anime (`TV`/`OVA`/`Movie` di `span.border.border-secondary`), tahun di `span.text-muted.small`, dan daftar episode di `a[href*="episode="]`.
- **Thumbnail/Poster:** Sebagian besar menggunakan URL CDN publik (`myanimelist.net`, `cdn.myanimelist.net`, `s4.anilist.co`), sebagian kecil dari domain lain. Perlu endpoint proxy image.
- **Player Video (halaman episode):** Menggunakan `hls.js` dengan URL sumber video yang di-encode (`base64 + terbalik`) di inline script. Tag `<video>` di HTML awal tidak memiliki `src`. **Rekomendasi:** API cukup menyediakan link halaman streaming/download YLnime, bukan mengekstrak URL video mentah (terlalu fragile dan berpotensi melanggar ToS).

---

## 4. Arsitektur Folder Proyek

```
YLnime-API/
├── index.js                    # Entry point Express server
├── package.json
├── vercel.json                 # (opsional) Konfigurasi Vercel deployment
├── PRD.md                      # Dokumen ini
├── AGENTS.md                   # Panduan untuk AI Agent
├── src/
│   ├── constant/
│   │   └── config.js           # baseUrl, user-agent, timeout defaults
│   ├── helper/
│   │   ├── fetcher.js          # Axios wrapper + retry + in-memory cache
│   │   └── cacheMiddleware.js  # Express middleware cache response
│   ├── scraper/
│   │   ├── ongoing.js          # Parser untuk ongoing.php
│   │   ├── completed.js        # Parser untuk completed.php
│   │   ├── movie.js            # Parser untuk movies.php
│   │   ├── search.js           # Parser untuk pencarian
│   │   ├── animeList.js        # Parser untuk anime-list.php
│   │   ├── genre.js            # Parser untuk genre.php dan genre.php?g=...
│   │   ├── schedule.js         # Parser untuk jadwals.php
│   │   ├── latest.js           # Parser untuk baru.php
│   │   ├── detail.js           # Parser untuk halaman detail seri
│   │   └── episode.js          # Parser untuk halaman episode
│   └── router/
│       └── route.js            # Definisi semua endpoint API
```

> **Catatan arsitektur:** Berbeda dari `API-NIMEXX` yang menggabungkan semua parser di satu file `services.js` (508 baris), di proyek ini setiap parser dipisah ke file sendiri di folder `scraper/` agar lebih mudah dipelihara dan di-debug.

---

## 5. Daftar Endpoint API

### v1 — Core Endpoints

| # | Method | Endpoint | Deskripsi | Sumber YLnime | Cache TTL |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | GET | `/` | Info API & daftar endpoint | — | — |
| 2 | GET | `/api/v1/ongoing` | Daftar anime ongoing | `/ongoing.php` | 10 menit |
| 3 | GET | `/api/v1/completed` | Daftar anime tamat | `/completed.php` | 10 menit |
| 4 | GET | `/api/v1/movie` | Daftar movie anime | `/movies.php` | 10 menit |
| 5 | GET | `/api/v1/latest` | Anime terbaru diupload | `/baru.php` | 10 menit |
| 6 | GET | `/api/v1/schedule` | Jadwal rilis per hari | `/jadwals.php` | 1 jam |
| 7 | GET | `/api/v1/search/:query` | Cari anime berdasarkan kata kunci | `/index.php?search={query}` | 10 menit |
| 8 | GET | `/api/v1/anime-list` | Daftar semua anime A-Z | `/anime-list.php` | 1 jam |
| 9 | GET | `/api/v1/genres` | Daftar semua genre | `/genre.php` | 1 jam |
| 10 | GET | `/api/v1/genres/:genre` | Anime berdasarkan genre | `/genre.php?g={genre}` | 1 jam |
| 11 | GET | `/api/v1/detail/:slug` | Detail lengkap seri anime | `/?series={slug}` | 1 jam |
| 12 | GET | `/api/v1/episode/:slug/:episodeId` | Info episode + link streaming/download | `/?series={slug}&episode={id}` | 1 jam |
| 13 | GET | `/api/v1/proxy-image` | Proxy gambar (query: `?url=...`) | — | 7 hari |

### Format Response (Standar)

Semua endpoint mengembalikan JSON dengan struktur konsisten:

```json
{
  "status": true,
  "message": "success",
  "data": { ... }
}
```

Error response:
```json
{
  "status": false,
  "message": "deskripsi error",
  "data": null
}
```

---

## 6. Skema Data per Endpoint

### 6.1 Ongoing / Completed / Movie / Latest (Card-based)

```json
{
  "title": "One Piece",
  "slug": "1piece-sub-indo",
  "thumb": "https://myanimelist.net/images/anime/1244/138851.jpg",
  "day": "Minggu"
}
```

### 6.2 Schedule (Jadwal)

```json
{
  "day": "Minggu",
  "date": "29 November 2026",
  "is_today": true,
  "anime_count": 13,
  "anime_list": [
    {
      "title": "One Piece",
      "slug": "1piece-sub-indo",
      "thumb": "https://..."
    }
  ]
}
```

### 6.3 Detail Seri

```json
{
  "title": "Ao no Hako Season 2",
  "slug": "ao-hako-s2-sub-indo",
  "thumb": "https://cdn.myanimelist.net/images/anime/1990/160267.jpg",
  "type": "TV",
  "year": "2026",
  "synopsis": "...",
  "genres": ["Romance", "Sports"],
  "episode_count": 8,
  "episodes": [
    {
      "episode_title": "Episode 8",
      "episode_id": "al-154266-8",
      "date": "29 November, 2026"
    }
  ]
}
```

### 6.4 Episode

```json
{
  "title": "One Piece Episode 1180",
  "series_slug": "1piece-sub-indo",
  "episode_id": "al-150441-1180",
  "resolutions": ["360p", "480p", "720p", "1080p"],
  "streaming_links": {
    "360p": "/1piece-sub-indo/streaming/1180/360p/{hash}/",
    "480p": "/1piece-sub-indo/streaming/1180/480p/{hash}/",
    "720p": "/1piece-sub-indo/streaming/1180/720p/{hash}/",
    "1080p": "/1piece-sub-indo/streaming/1180/1080p/{hash}/"
  },
  "download_links": {
    "360p": [{ "host": "Berkasdrive [KC]", "url": "/1piece-sub-indo/download/1180/360p/{hash}/" }],
    "480p": [...],
    "720p": [...],
    "1080p": [...]
  },
  "episode_list": [
    { "label": "1", "episode_id": "al-150441-1" }
  ]
}
```

### 6.5 Search

```json
{
  "title": "Naruto Shippuuden",
  "slug": "naruto-shippuuden-all-fixed",
  "thumb": "https://..."
}
```

### 6.6 Genre List

```json
{
  "genre": "Action",
  "slug": "action"
}
```

---

## 7. Teknis Fetcher & Caching

### 7.1 Fetcher (`src/helper/fetcher.js`)

Mengacu pada pola di `API-NIMEXX/src/helper/sevice.js` dengan penyesuaian:

- **HTTP Client:** Axios dengan `keep-alive` agent.
- **Headers:** `User-Agent` browser standar, `Accept-Language: id-ID`, `Referer: https://www.google.com/`.
- **Timeout:** 10 detik per request.
- **Retry:** Maksimal 3 kali dengan progressive backoff (200ms × attempt).
- **In-memory cache:** `Map` dengan TTL, max 500 entry, serve stale on failure.
- **Cloudflare detection:** Jika response mengandung `Just a moment...`, lempar error (defensive — YLnime saat ini tidak memakainya, tapi siap jaga-jaga).

### 7.2 Response Cache Middleware (`src/helper/cacheMiddleware.js`)

- Intercept `res.json()` dan cache response body di `Map`.
- TTL dikonfigurasi per route (10 menit untuk data dinamis, 1 jam untuk data statis).
- Skip caching jika response body kosong atau array data kosong.

---

## 8. Error Handling

| Skenario | Response |
| :--- | :--- |
| Halaman target mengembalikan non-200 | `{ status: false, message: "Source returned HTTP {code}" }` |
| Timeout / koneksi gagal | `{ status: false, message: "Failed to fetch data from source" }` |
| Cloudflare challenge terdeteksi | `{ status: false, message: "Source is temporarily unavailable (anti-bot)" }` |
| Parsing gagal (HTML berubah) | `{ status: false, message: "Failed to parse response" }` |
| Route tidak ditemukan | 404 `{ status: false, message: "Not Found" }` |
| Error tak terduga | 500 `{ status: false, message: "Internal server error" }` |

Semua error di-log ke console dengan konteks URL yang gagal.

---

## 9. Proxy Image

Endpoint `/api/v1/proxy-image?url={url}` diperlukan karena:
- Beberapa thumbnail berasal dari domain berbeda yang mungkin memblokir hotlinking.
- Aplikasi mobile/frontend memerlukan CORS-safe image loading.

Spesifikasi:
- Hanya menerima URL gambar (`Content-Type: image/*`).
- Set `Cache-Control: public, max-age=604800, immutable` (7 hari).
- Retry hingga 3 kali jika fetch gagal.
- Referer header disesuaikan ke `https://ylnime.com/`.

---

## 10. Deployment

### Opsi A: Vercel (Serverless)
- Cocok jika tidak ada fitur cron/notifier.
- File `vercel.json` mengarahkan semua route ke `index.js`.
- **Keterbatasan:** In-memory cache ter-reset setiap cold start, tidak bisa menjalankan background job.

### Opsi B: VPS / Pterodactyl (Long-running)
- Cocok jika ingin menambahkan notifier (FCM) atau cron job di kemudian hari.
- In-memory cache persisten selama server berjalan.

---

## 11. Di Luar Scope (Out of Scope)

Hal-hal berikut **tidak** termasuk dalam scope proyek ini:

1. **Ekstraksi URL video mentah** — URL stream video di halaman episode YLnime sengaja di-encode dan dimuat via JavaScript (`hls.js`). API cukup menyediakan link halaman streaming/download YLnime, bukan URL `.mp4`/`.m3u8` langsung.
2. **Bypass proteksi anti-bot** — Jika di kemudian hari YLnime menambahkan Cloudflare/CAPTCHA, API akan mengembalikan error, bukan mencoba melewatinya.
3. **Database / persistensi** — Tidak ada database; semua data diambil real-time dari sumber dan di-cache di memory.
4. **Autentikasi API** — Tidak ada API key atau auth. Endpoint terbuka untuk publik.
5. **Push notification / FCM** — Bisa ditambahkan nanti sebagai fitur terpisah (mengacu pada `notifier.js` di `API-NIMEXX`), tapi bukan bagian dari MVP.

---

## 12. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
| :--- | :--- | :--- |
| Struktur HTML YLnime berubah | Parser gagal, endpoint kosong/error | Modular scraper (1 file per halaman), error handling per parser, monitoring |
| Domain YLnime berpindah/mati | Semua endpoint error | `baseUrl` terpusat di `config.js`, mudah diganti |
| Rate limit dari YLnime | Request ditolak | Aggressive caching, backoff, jangan request berlebihan |
| YLnime menambah Cloudflare | Semua request gagal 403 | Deteksi otomatis + return error message, pertimbangkan pindah sumber |
| IP hosting terblokir | Timeout/403 dari hosting tertentu | Test dari environment deployment sebelum go-live |
