# AGENTS.md — Panduan AI Agent untuk YLnime API

> Aturan dan batasan teknis untuk AI Agent saat mengerjakan proyek ini.
> Baca **PRD.md** terlebih dahulu untuk memahami arsitektur dan scope.

---

## 1. Konteks Proyek

- **Apa ini:** REST API (Node.js + Express) yang men-scrape HTML dari `https://ylnime.com` dan mengubahnya menjadi JSON.
- **Referensi arsitektur:** Proyek `API-NIMEXX` di `c:\Users\hi\Documents\Projeck\API-NIMEXX\` — struktur serupa tapi target dan selectornya berbeda total.
- **Target scraping:** `ylnime.com` — server LiteSpeed, tanpa Cloudflare, HTML sudah SSR (tidak butuh headless browser).
- **Proyek baru ini akan dibuat di folder terpisah** (bukan memodifikasi `API-NIMEXX`).

---

## 2. Aturan Umum

### WAJIB

1. **Baca PRD.md sebelum menulis kode.** PRD berisi hasil inspeksi langsung ke `ylnime.com` (selector CSS, pola URL, format card, dsb). Jangan mengarang selector.
2. **Hanya gunakan selector dan pola URL yang tertulis di PRD** atau yang kamu verifikasi sendiri dengan fetch + parse. Jangan berasumsi struktur HTML berdasarkan situs lain.
3. **Satu file scraper per halaman.** Taruh di `src/scraper/`. Jangan gabung semua parser di satu file besar.
4. **Semua response API harus konsisten:** `{ status: boolean, message: string, data: object|array|null }`.
5. **Error handling wajib di setiap scraper.** Bungkus seluruh logika parsing di `try/catch`. Jangan biarkan error parsing meng-crash server.
6. **`baseUrl` terpusat di `src/constant/config.js`.** Jangan hardcode `https://ylnime.com` di file lain.

### DILARANG

1. **Jangan install atau gunakan Puppeteer, Playwright, atau headless browser.** Semua halaman YLnime mengembalikan HTML lengkap via HTTP GET biasa. Headless browser menambah dependency besar tanpa manfaat.
2. **Jangan coba mengekstrak URL video mentah** (`.mp4`, `.m3u8`) dari halaman streaming/episode. URL video di-encode di inline script dan berubah-ubah. API cukup menyediakan link halaman streaming/download YLnime.
3. **Jangan coba melewati, mengakali, atau mem-bypass proteksi anti-bot** (Cloudflare challenge, CAPTCHA, rate limit). Jika terdeteksi, kembalikan error.
4. **Jangan copy-paste selector dari `API-NIMEXX`** (otakudesu.blog). Struktur HTML YLnime 100% berbeda — beda CMS, beda tema, beda class CSS.
5. **Jangan tambahkan database, ORM, atau persistensi data.** Proyek ini stateless, semua data di-fetch real-time dan di-cache di memory.
6. **Jangan tambahkan autentikasi/API key** kecuali diminta secara eksplisit.
7. **Jangan menambah dependency yang tidak perlu.** Stack inti: `express`, `axios`, `cheerio`, `cors`, `compression`. Itu saja untuk MVP.

---

## 3. Pola URL YLnime (Referensi Cepat)

```
Beranda:          /index.php
Ongoing:          /ongoing.php
Completed:        /completed.php
Movie:            /movies.php
Terbaru:          /baru.php
Jadwal:           /jadwals.php
Daftar A-Z:       /anime-list.php
Genre List:       /genre.php
Genre Spesifik:   /genre.php?g={slug}
Pencarian:        /index.php?search={query}
Detail Seri:      /?series={slug}
Episode:          /?series={slug}&episode={id}
Episode + Reso:   /?series={slug}&episode={id}&reso={360p|480p|720p|1080p}
Streaming:        /{slug}/streaming/{ep}/{quality}/{hash}/
Download:         /{slug}/download/{ep}/{quality}/{hash}/
Download Alt:     /{slug}/download/alt/{ep}/{quality}/
```

---

## 4. Selector CSS yang Sudah Diverifikasi

Selector berikut sudah diuji langsung terhadap HTML YLnime pada 29 November 2026.

### 4.1 Card Anime (ongoing, completed, movie, genre, latest)

```
Container card:          .card.h-100
Gambar:                  .card-img-top          → attr("src")
Judul:                   .card-img-top          → attr("alt")
Link seri:               a.stretched-link       → attr("href") → extract query ?series=
Hari tayang (ongoing):   .badge-corner          → text()
```

### 4.2 Halaman Detail Seri (`/?series={slug}`)

```
Judul:                   h1                     → first().text()
Poster:                  img (ke-3+ setelah ad)  → attr("src") — cari yang domain cdn.myanimelist atau myanimelist.net
Tipe (TV/OVA/Movie):    span.border.border-secondary.px-2.py-1 → text()
Tahun:                   span.text-muted.small  → first meaningful text
Daftar episode:          a[href*="episode="]    → attr("href"), text()
Tanggal episode:         small.text-muted       → teks tanggal di sebelah/bawah link episode
Genre badges:            (perlu verifikasi ulang — tidak muncul jelas di inspeksi awal)
Schema.org JSON-LD:      script[type="application/ld+json"] → @type=TVSeries
```

### 4.3 Halaman Episode (`/?series={slug}&episode={id}`)

```
Judul episode:           title tag atau h1
Pilihan resolusi:        a[href*="reso=360p"], a[href*="reso=480p"], dst.
Link streaming:          a[href*="/streaming/"]
Link download:           a yang href mengandung "/download/"
Host download:           teks dari link download (contoh: "Berkasdrive [KC]", "SR Utama [BC 1]")
Navigasi episode:        a[href*="episode="] di dalam section episode list
```

### 4.4 Jadwal (`/jadwals.php`)

```
Group per hari:          div.day-header         → text() berisi "Senin 30 November 2026 7 Anime"
Hari ini:                div.day-header.today
Card anime di bawah:     .card (sama dengan format card standar)
```

### 4.5 Genre List (`/genre.php`)

```
Link genre:              a[href*="genre.php?g="] → href extract g=, text()
Contoh:                  genre.php?g=action → "Action"
```

---

## 5. Panduan Penulisan Scraper

### Template Scraper

Setiap file di `src/scraper/` mengikuti pola yang sama:

```js
const cheerio = require("cheerio");
const { fetchPage } = require("../helper/fetcher");
const { BASE_URL } = require("../constant/config");

/**
 * Scrape halaman ongoing dari ylnime.com
 * @returns {Promise<Array>} Daftar anime ongoing
 */
async function scrapeOngoing() {
  const url = `${BASE_URL}/ongoing.php`;
  const html = await fetchPage(url);
  const $ = cheerio.load(html);
  const results = [];

  $(".card.h-100").each((i, el) => {
    const title = $(el).find(".card-img-top").attr("alt") || "";
    const thumb = $(el).find(".card-img-top").attr("src") || "";
    const href = $(el).find("a.stretched-link").attr("href") || "";
    const slug = new URLSearchParams(href.split("?")[1]).get("series") || "";
    const day = $(el).find(".badge-corner").text().trim();

    if (title && slug) {
      results.push({ title, slug, thumb, day });
    }
  });

  return results;
}

module.exports = { scrapeOngoing };
```

### Aturan Scraper

1. **Selalu cek keberadaan element/attribute sebelum akses.** Gunakan `|| ""` atau `|| null` untuk default.
2. **Extrak slug dari query string**, bukan regex pada path. Gunakan `URLSearchParams`.
3. **Filter data kosong.** Jika `title` atau `slug` kosong, jangan masukkan ke array hasil.
4. **Jangan parse tanggal ke `Date` object.** Biarkan sebagai string apa adanya dari HTML (format Indonesia: "29 November, 2026").
5. **Return data mentah, bukan `res.json()`.** Scraper hanya return data, controller yang mengirim response.

---

## 6. Panduan Controller / Route

### Template Controller

```js
const { scrapeOngoing } = require("../scraper/ongoing");

async function getOngoing(req, res) {
  try {
    const data = await scrapeOngoing();
    return res.status(200).json({
      status: true,
      message: "success",
      data,
    });
  } catch (error) {
    console.error("[getOngoing]", error.message);
    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: error.message || "Failed to fetch ongoing anime",
        data: null,
      });
    }
  }
}

module.exports = { getOngoing };
```

### Aturan Controller

1. **Selalu cek `!res.headersSent` sebelum mengirim error response.**
2. **Log error dengan konteks** (nama fungsi + error message).
3. **Jangan tangkap error secara diam-diam.** Minimal log ke console.
4. **Jangan letakkan logika parsing di controller.** Controller hanya memanggil scraper dan mengirim response.

---

## 7. Panduan Fetcher

### Spesifikasi `fetchPage(url)`

```js
// Fungsi fetchPage harus:
// 1. Menggunakan axios dengan User-Agent browser
// 2. Timeout 10 detik
// 3. Retry hingga 3x dengan backoff (200ms * attempt)
// 4. Cache di Map (key: url, value: { html, expireAt })
// 5. Serve stale cache jika fetch gagal
// 6. Deteksi Cloudflare challenge → throw Error
// 7. Return string HTML, bukan axios response object
```

### Aturan Fetcher

1. **Return HTML string**, bukan response object. Scraper tidak perlu tahu soal axios.
2. **Jangan cache halaman error** (non-200, Cloudflare challenge, HTML terlalu pendek).
3. **Max cache size:** 500 entry. Hapus entry tertua jika penuh.
4. **Jangan tambahkan cookie atau session management.** Tidak diperlukan untuk YLnime.

---

## 8. Hal yang Sering Salah (Anti-Halusinasi)

| Kesalahan Umum | Yang Benar |
| :--- | :--- |
| Memakai selector `.rapi`, `.fotoanime`, `.episodelist`, `.jdlbar` | Itu selector otakudesu.blog, bukan YLnime. Gunakan `.card.h-100`, `.card-img-top`, `a.stretched-link`, `div.day-header` |
| Memakai URL `/anime/{slug}/`, `/episode/{slug}/`, `/batch/{slug}/` | YLnime menggunakan query string: `?series={slug}`, `?series={slug}&episode={id}` |
| Memakai `/wp-admin/admin-ajax.php` | YLnime bukan WordPress. Tidak ada `admin-ajax.php` |
| Memanggil `baseUrl + "/ongoing-anime/"` | YLnime memakai `/ongoing.php` |
| Mengasumsikan pagination `/page/2/` di URL | YLnime tidak menggunakan pola pagination di URL path (belum terlihat di inspeksi). Jika ada pagination, cek query parameter di halaman |
| Menulis regex untuk parse URL stream video dari inline script | Di luar scope. Jangan dilakukan |
| Install `cloudscraper`, `puppeteer-core`, `chrome-aws-lambda` | Tidak diperlukan. YLnime tidak memakai Cloudflare. Axios cukup |
| Menggabung semua scraper di 1 file 500+ baris | Pisahkan. 1 file per halaman |

---

## 9. Dependency yang Diizinkan

### MVP (Wajib)

```json
{
  "express": "^4.x",
  "axios": "^1.x",
  "cheerio": "^1.x",
  "cors": "^2.x",
  "compression": "^1.x"
}
```

### Opsional (Boleh Ditambah Jika Diminta)

```json
{
  "node-fetch": "^2.x",
  "node-cron": "^3.x",
  "firebase-admin": "^12.x",
  "moment-timezone": "^0.5.x",
  "nodemon": "^3.x"
}
```

### Dilarang (Jangan Install)

```
puppeteer, puppeteer-core, playwright, chrome-aws-lambda,
selenium-webdriver, cloudscraper, tough-cookie, request,
mongoose, sequelize, prisma, typeorm,
express-rate-limit (kecuali diminta)
```

---

## 10. Checklist Sebelum Menganggap Selesai

- [ ] Semua endpoint di PRD Section 5 sudah diimplementasi
- [ ] Setiap endpoint mengembalikan format `{ status, message, data }`
- [ ] Setiap scraper punya error handling (`try/catch`)
- [ ] `baseUrl` hanya didefinisikan di `src/constant/config.js`
- [ ] Tidak ada selector dari otakudesu.blog yang tertinggal
- [ ] Tidak ada hardcode URL `ylnime.com` di luar `config.js`
- [ ] Fetcher punya retry + cache + Cloudflare detection
- [ ] Proxy image endpoint berfungsi
- [ ] Server bisa dijalankan dengan `npm start` tanpa error
- [ ] Minimal 3 endpoint diuji manual dan mengembalikan data yang benar
