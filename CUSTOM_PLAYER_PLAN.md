# BloodFang — Custom Player: Step-by-Step Build Plan

> ## ⏹️ DECISION 2026-12-08 — public player SHELVED, local-only
> The owner decided: **"BloodFang (beta)" stays local-only** (`npm run prod`).
> No helper server, no Render/Koyeb/Oracle deploy, no `VITE_STREAM_API` on the
> live site, which keeps using the embed server (Vidnest).
> **Why:** a public helper needs the owner's own hosting account, and relaying
> unofficial streams publicly carries legal / terms-of-service risk.
> **Code changes the same day:** the HiAnime path is gone (`@consumet/extensions`
> and `aniwatch` removed, `STREAM_HIANIME` and `/api/probe` removed).
> `/api/stream` uses anitaku.io only, and `/api/health` reports
> `resolver:"anitaku"`. The sections below are kept as history. Their Render
> "Next steps" and HiAnime notes no longer apply.
>
> ## ✅ UPDATE 2026-11-09 — real anime plays in our player (local build)
> `/api/stream` now finds episodes on **anitaku.io**, and "BloodFang (beta)"
> plays them with no ads and a real **2-minute buffer**. It's the default server
> wherever a backend exists, with Vidnest as the automatic fallback. See "Source
> test 2026-11-09" below. Not on the live site yet: that needs an always-on
> backend, and until then visitors get Vidnest, whose buffering we can't control.
>
> ## ▶️ RESUMED 2026-11-08 — player built (M2 + M3), source still blocked
> - **M2 done:** `/api/proxy?url=&ref=` in `server/index.js` — rewrites every
>   playlist URI (variants, segments, keys, `EXT-X-MAP`, audio/subtitle
>   `EXT-X-MEDIA`) through the relay, streams media with Range/206, CORS `*`,
>   blocks private/localhost targets.
> - **M3 done:** `src/NativePlayer.jsx` — hls.js (lazy-loaded) with the 2-min
>   buffer config, Quality menu, Subtitles menu (external VTT + in-stream HLS
>   tracks), live "Buffered ahead" readout, resume position, Safari native HLS,
>   auto-fallback to Vidnest via `onFail`. Shown as the **"BloodFang (beta)"**
>   server, only when a stream backend exists (local build, or hosted build with
>   `VITE_STREAM_API`).
> - **Demo mode:** `STREAM_DEMO=1 node server/index.js` makes `/api/stream`
>   return Apple's public HLS example, so the player can be tested end to end.
>   Verified headless: 1080p playback, buffer 15s → 59s in 22s, 7 quality levels,
>   English subtitles showing.
> - **Still blocked = M1 source.** From this PC, `hianime.to` times out.
>   **Update 2026-11-09:** it *still* times out with Cloudflare WARP connected,
>   so it's likely **HiAnime itself being down or refusing connections**, not
>   (only) the ISP. See "WARP test 2026-11-09" below.
> - Also fixed on the way: VidLink removed (its player calls `localhost:8080`),
>   server pref no longer pinned on iframe load, and deep links lost `?ep` on a
>   fresh load (App's URL sync ran on every route).
>
> ### Source investigation 2026-11-08 (why real anime doesn't play yet)
> Our player + relay work (demo verified). What's missing is a **video source
> reachable from where the backend runs**. Tested from the dev PC (India ISP):
>
> | Source | Result from this PC |
> |---|---|
> | HiAnime `hianime.to` (what `aniwatch` + Vidnest use) | ISP-blocked (timeout) |
> | HiAnime mirrors (aniwatch.to, hianimez.to, hianime.cx/.do/.nz…) | blocked, parked, or redirect back to hianime.to |
> | Megacloud (HiAnime's player) | `megacloud.blog` blocked |
> | AllAnime API (what ani-cli uses) | Cloudflare "Just a moment…" challenge |
> | AnimePahe | site loads, but its `kwik` video CDN is blocked |
> | Free cloud host (Render, July) | HiAnime search empty — Cloudflare-challenged |
>
> **How Vidnest works:** it resolves episodes on *its own servers abroad* (where
> HiAnime isn't blocked), then streams from CDNs (`megap.shiora.top` via a proxy)
> that ARE reachable from this PC. Our `/api/stream` (aniwatch) does the same
> lookup — it just needs to run somewhere HiAnime isn't blocked.
>
> **Decision:** no Cloudflare-challenge bypass (that's defeating a site's access
> protection). Two clean options:
> 1. **Cloudflare WARP on the PC (free) — try first.** Windows app from
>    https://one.one.one.one, mode **WARP** (not "1.1.1.1"), switch **Connected**.
>    First attempt failed only because WARP wasn't actually running (no process,
>    `warp=off` in `https://www.cloudflare.com/cdn-cgi/trace`). Works only while
>    the PC runs the backend.
> 2. **Small paid VPS abroad (~$4–6/mo: Hetzner / DigitalOcean / Vultr)** — what
>    Vidnest effectively has; would put our player on the public site. Test the
>    resolver there before committing.
>
> ### WARP test 2026-11-09 — WARP works, HiAnime still doesn't
> - WARP app installed, mode "Traffic and DNS", **Connected**. Trace confirms
>   `warp=on` (loc=IN, Cloudflare IPv6 egress).
> - Other sites load through WARP: `anitaku.pe` 200, `google.com` 200.
> - `hianime.to` resolves (Cloudflare IPs, e.g. 172.67.128.56) but every
>   connection **times out**, over IPv4 and IPv6; `/api/probe` reports
>   "probe timed out after 12000ms" for both URLs.
> - Since WARP is Cloudflare's own network and HiAnime sits behind Cloudflare,
>   the ISP can't be in the way on this route, so **HiAnime looks down or is
>   refusing connections**. That fits July too (Render got empty results).
>   Outside "is it down" checkers gave no answer, so this isn't independently
>   confirmed.
> - **Consequence:** the `aniwatch` resolver only knows `hianime.to`. If
>   HiAnime is down, it fails from *anywhere*, so a **paid VPS would not help**
>   and is no longer recommended for now.
>
> ### Source test 2026-11-09 — anitaku.io works
> **Correction:** `anitaku.pe` (named here earlier because it returned 200) is a
> parked "domain for sale" page.
>
> | Source | Result |
> |---|---|
> | `anitaku.io` | **Used.** Live WordPress site, about 728 series, 720p MP4s on Blogger |
> | `gogoanime.com.by` | Only wraps a `megaplay.buzz` embed, so no video link |
> | Vidnest's CDN (`megap.shiora.top`) | 403 to our relay; served only through Vidnest's own proxy. Not pursued |
> | Other Gogoanime/Anitaku domains | No response from this PC (WARP off) |
>
> **How it works**
> - AniList titles → anitaku.io WordPress search (`/wp-json/wp/v2/search`) → series
>   page → episode page → Blogger player → `googlevideo.com` MP4 (720p, else 360p).
>   Titles must match exactly (season wording normalised), so a miss falls back
>   rather than playing the wrong show.
> - Blogger links only work for the User-Agent that requested them and expire in
>   about 8 hours, so the lookup and `/api/proxy` share `RELAY_UA`. The backend
>   doing the lookup must also be the one relaying the video.
> - `src/mp4Buffer.js` (mp4box 0.5.2 + Media Source) downloads 1 MB ranges and keeps
>   120s ahead / 60s behind. Chrome on its own stopped around 35s.
> - The HiAnime lookup was removed on 2026-12-08 (it cost about 25s per miss);
>   anitaku.io is the only source.
>
> **Verified in headless Chrome on the real page**
> - One Piece 1180: 720p, 125s buffered after 45s, no page errors.
> - Aoashi S2 ep 1: reached 120–133s; seeking to 10:00 and back to 0:30 refilled it.
> - Death Note (not on source): falls back to Vidnest. Default user: still Vidnest.
> - HLS path (demo stream): quality + subtitle menus still work.
>
> **Limits**
> - Coverage gaps: no Death Note, Naruto, Attack on Titan, Fullmetal Alchemist in
>   search; One Piece ep 1 missing while 1180 exists; Frieren S2 uses a host we
>   can't read.
> - Few dubs, and the site defaults to Dub when a show has one → test with Sub.
> - 720p only, subtitles burned in, so the quality/subtitle menus are hidden.
> - Some episodes redirect to a Google node sending about 70 KB/s (below the
>   video's bitrate; Aoashi S2 ep 5 measured). If a video can't start within 20s,
>   the player falls back to Vidnest.
>
> ### Where it stands (end of 2026-11-09)
> | Step | Status |
> |---|---|
> | Code on GitHub | Done (`2c6ad3b`) |
> | Firebase live site, with the dub popup | Done, verified on One Piece 1167 / 1100 |
> | Render helper server | **Not done**: no service URL yet (`bloodfang-api.onrender.com` returns 404) |
> | Our player + 2-min buffer on the live site | Waiting on Render |
>
> Why the live site doesn't load extra: it can only use Vidnest, whose buffering
> happens inside its own cross-origin frame. Why a helper is needed at all: a
> browser can't read anitaku.io / Blogger pages (cross-origin), and video links
> only work for the program that requested them. Firebase can't run that helper.
>
> ### Next steps (in order) — CANCELLED 2026-12-08 (public player shelved, see top)
> 1. **Render (free, try first).** User: https://dashboard.render.com → log in with
>    GitHub → New → Blueprint → `BloodFang-AnimeBox` (uses `render.yaml`), or
>    Manual Deploy on an existing `bloodfang-api`. Send the `*.onrender.com` URL.
>    Limits: sleeps after ~15 min idle (about a minute to wake); monthly bandwidth
>    cap, roughly 100 GB to be confirmed, at about 230 MB per episode.
> 2. Test `/api/stream` from Render. **Unknown whether anitaku.io allows it**
>    (Render was blocked from HiAnime in July).
> 3. If it works: build with `VITE_STREAM_API=<render url>`, deploy to Firebase, and
>    verify playback + buffer on the live site.
> 4. If blocked: Oracle free server, then PC + tunnel (only while the PC is on).
>    Paid server (about $4–6/mo) is the last resort.
> 5. User: try real shows on "BloodFang (beta)" with Sub and judge it.
>
> No Cloudflare-challenge bypass, ever. WARP isn't needed for anitaku.io.
>
> ### How to run / test locally
> - Normal: `npm run prod` → http://localhost:3001, then pick **Server: BloodFang
>   (beta)** and **Sub** (try `/anime/21?ep=1180` or `/anime/191788?ep=1`)
> - Demo player: `npm run build` then `STREAM_DEMO=1 node server/index.js`
>   (PowerShell: `$env:STREAM_DEMO="1"; node server/index.js`), open
>   `/anime/1535?ep=1`, pick **Server: BloodFang (beta)**.
> - Relay check: `/api/proxy?url=<encoded m3u8>` must return `#EXTM3U` with every
>   URI rewritten to `/api/proxy?...`.

_Created: 2026-07-16 · Status: shelved 2026-07-27, resumed 2026-11-08, **working locally 2026-11-09** (see top)_

> ## ⏸️ SHELVED — why (2026-07-27)
> We attempted M1 (the stream resolver) end-to-end and hit two independent walls:
> 1. **Sources block scrapers.** Consumet's providers are fully rotted (every
>    source times out). Swapped to the maintained `aniwatch` HiAnime scraper and
>    deployed it to a free host (Render) so the datacenter IP could reach the
>    source — but `search` returns **empty** (`"Title not found on source"`),
>    the classic signature of Cloudflare bot-protection challenging the
>    datacenter IP. Home ISP blocks the sources outright (`hianime.to` = HTTP 000).
>    So: **home = ISP-blocked, free datacenter = Cloudflare-challenged.**
> 2. **Free host deploy pipeline stalled.** Render deployed the first build
>    (`01ef288`, aniwatch resolver live) but then **stopped deploying** newer
>    commits (debug endpoints never went live) despite Auto-Deploy = "On Commit"
>    and manual deploys — its GitHub sync appeared stuck on an old commit.
>
> **Decision (user): shelve the custom player.** The live app keeps working via
> the embed players (Vidnest/VidLink). All groundwork stays in the repo.
>
> **What's kept & resumable:**
> - `/api/stream` resolver in `server/index.js` (at the time: aniwatch primary,
>   Consumet fallback; since 2026-12-08: anitaku.io only, `resolver:"anitaku"`
>   on `/api/health`).
> - Deploy kits: `Dockerfile`, `render.yaml`, `deploy/DEPLOY_FREE.md`,
>   `deploy/ORACLE_SETUP.md`, `deploy/setup.sh`.
> - The live Render service `bloodfang-api` (free) can be **deleted/suspended**
>   in the Render dashboard — nothing points to it.
>
> **To resume, the real problem to solve first is the Cloudflare block**, e.g.:
> a Cloudflare-bypass layer (FlareSolverr) beside the resolver, a source/mirror
> that isn't CF-protected, or a paid residential-proxy/VPS. Only after a resolver
> reliably returns an `.m3u8` do M2 (proxy) and M3 (the hls.js player) make sense._

---

_Created: 2026-07-16 · Status: PLANNED (not started)_

Our own video player so we can control the stream — the goal that started this:
**pre-load ~2 minutes ahead so buffering stops mid-episode**. Owning the player
also unlocks a real subtitle-language menu and removes pop-up/new-tab ads.

> **Why we need this:** today the video is a third-party player inside a
> cross-origin `<iframe>` (Vidnest/VidLink). Browser security blocks us from
> touching anything inside it — buffer, subtitles, ads. To control those, we must
> play the raw stream in **our own** player instead of embedding theirs.

---

## 0. The goal in one line of code

Once we own the player, the 2-minute buffer is just an hls.js config:

```js
const hls = new Hls({
  maxBufferLength: 120,              // keep ~2 min buffered ahead when bandwidth allows
  maxMaxBufferLength: 240,           // hard ceiling ~4 min
  maxBufferSize: 120 * 1000 * 1000,  // ~120 MB cap
  backBufferLength: 60,              // keep 1 min behind for instant rewind
})
```

Everything below exists to get us to the point where we can run that.

---

## 1. Architecture (what we're building)

```
  Browser (BloodFang, static on Firebase — FREE)
        │
        │  1) "give me the stream for anime 21, ep 1069, dub"
        ▼
  Our Backend  (Node/Express on a FREE always-on host)
        │  2) scrape/resolve the provider → real .m3u8 URL + subtitle tracks
        │  3) return { m3u8, subtitles[], headers }
        ▼
  Browser plays it with OUR hls.js player
        │  4) video segments (.ts/.m4s) —
        ▼      proxied through our backend if the CDN blocks CORS
  Stream CDN
```

**Two new pieces:** a **backend** (resolver + CORS proxy) and a **frontend
player** (hls.js). The rest of BloodFang stays exactly as-is.

---

## 2. Tech stack

| Layer | Choice | Notes |
|-------|--------|-------|
| Player core | **hls.js** | Buffer control, quality, subtitle tracks |
| Player UI | **Vidstack** (or Plyr) | Nice controls, captions, keyboard; React-friendly |
| Backend | **Node + Express** | Reuse our existing `server/` patterns + cache |
| Extractor | scraper module (per provider) | Resolves the `.m3u8`; the fragile part |
| Host | **Oracle Cloud "Always Free" VM** | 24/7, ~$0, ~10 TB/mo egress (see §6) |
| Frontend host | **Firebase Hosting** (unchanged) | Still free static |

---

## 3. PHASE 1 — Backend: stream resolver (the hard part)

**Goal:** an endpoint that turns (anime id, episode, sub/dub) into a playable
`.m3u8` URL + subtitle tracks.

Steps:
1. **Scaffold** a new service (or extend `server/`):
   - `GET /api/stream?anilist=<id>&ep=<n>&type=sub|dub`
   - Response: `{ ok, m3u8, subtitles: [{lang, url}], headers }`
2. **Pick a source strategy** (choose one to start, add more later):
   - **Self-hosted extractor** (e.g. a Consumet-style resolver we run) — most
     control, most maintenance.
   - **Reverse a provider** (Vidnest/VidLink/other) to read its `.m3u8` — fragile,
     breaks when they change.
3. **Cache** resolved URLs briefly (reuse `server/index.js cached()`), because
   stream links expire — short TTL (e.g. 5–10 min).
4. **Return subtitle tracks** when the source exposes them (this is what makes a
   real language menu possible).
5. **Handle failure** gracefully: `{ ok:false }` → frontend falls back to the old
   embed player.

**Deliverable:** hitting `/api/stream?anilist=21&ep=1069&type=dub` returns a JSON
with a working `.m3u8`.

---

## 4. PHASE 2 — Backend: CORS segment proxy

Many stream CDNs block cross-origin playback (browser can't fetch the segments
directly). Fix: proxy them through our backend.

Steps:
1. Add `GET /api/proxy?url=<segment-or-playlist-url>` that streams the remote
   resource back with `Access-Control-Allow-Origin: *`.
2. Rewrite the `.m3u8` so segment URLs point at `/api/proxy?url=...`.
3. **Forward required headers** (Referer/Origin/User-Agent) the CDN expects.
4. **Stream, don't buffer** the whole file (pipe response) to keep memory low.
5. Watch bandwidth — this route carries all the video (see cost §6).

**Deliverable:** the `.m3u8` from Phase 1 plays end-to-end through the proxy with
no CORS errors.

---

## 5. PHASE 3 — Frontend: our hls.js player

**Goal:** a `NativePlayer.jsx` that plays the resolved stream with the 2-min
buffer.

Steps:
1. `npm i hls.js` (+ `vidstack` or `plyr` for UI).
2. New `src/NativePlayer.jsx`:
   - Fetch `/api/stream?...` → get `m3u8` + subtitles.
   - Create hls.js with the **buffer config from §0**.
   - `hls.loadSource(m3u8)` → `hls.attachMedia(videoEl)`.
   - Add subtitle `<track>`s from the returned `subtitles[]` → **real language
     menu**.
   - Native HLS fallback for Safari/iOS (`video.canPlayType('application/vnd.apple.mpegurl')`).
3. **Wire into `EmbedPlayer` as a new server option** — add "Native (beta)" to the
   Server switch, keep Vidnest/VidLink as fallback. If Native fails → auto-fall
   back to an embed. This keeps the app working the whole time.
4. Carry over existing niceties: remember-position, next-episode, Sub/Dub toggle
   (now real audio tracks / re-resolve), keyboard shortcuts.
5. (Optional) A **Settings slider** for buffer length (30 s – 4 min).

**Deliverable:** picking "Native" plays the episode in our player, buffered ~2
min ahead, with a working subtitle menu and no pop-up ads.

---

## 6. PHASE 4 — Hosting: Oracle Cloud "Always Free" (the FREE path)

The frontend stays free on Firebase. Only the backend needs a home. Cheapest
always-on option is Oracle's free VM.

Steps:
1. Create an **Oracle Cloud** account → **Always Free** tier.
2. Launch a free **ARM (Ampere) VM** (e.g. 2 cores / 12 GB, Ubuntu).
3. Open the firewall / security list for the app port (e.g. 8080) + 80/443.
4. Install Node, clone the backend, run it under **pm2** (auto-restart).
5. Put **Caddy or Nginx** in front for HTTPS (Let's Encrypt) → a clean
   `https://api.bloodfang...` URL. (A free domain or DuckDNS works.)
6. In BloodFang, set the backend base URL via env (`VITE_STREAM_API=...`);
   rebuild `npm run build:static`; `firebase deploy --only hosting`.

**Free alternatives (if Oracle is a pain):**
- **Railway / Render / Fly / Koyeb free tier** — push-to-deploy, but they *sleep*
  (cold start ~30–60 s) and may limit heavy video bandwidth.
- **No-backend Path C** — public stream API + browser hls.js (zero infra, least
  reliable; breaks often).

**Cost:** **$0** on Oracle Always Free (~10 TB/mo egress is plenty for us). Paid
fallback if it ever gets popular: **Hetzner CX22 ~€4/mo** (20 TB) or **Railway
~$5/mo**. Do **not** use serverless (Vercel/Netlify/Lambda) for the video proxy —
timeouts + metered egress make it the wrong tool.

> Bandwidth reality: ~1.5–3 GB/hr per 1080p viewer through the proxy. Just us =
> negligible; a crowd = revisit the paid VPS options.

---

## 7. PHASE 5 — Test & verify

- [ ] `/api/stream` returns a valid `.m3u8` for sub AND dub on several titles
      (One Piece deep ep, a movie, a new season).
- [ ] Stream plays through `/api/proxy` with no CORS errors.
- [ ] Buffer really reaches ~2 min ahead on a good connection (check
      `video.buffered` / hls stats).
- [ ] Subtitle language menu shows + switches tracks.
- [ ] No pop-up/new-tab ads (we own the DOM now).
- [ ] Native fails → auto-falls back to the embed player (no dead end).
- [ ] Works on desktop + mobile (iOS native HLS path).

---

## 8. Maintenance (the real ongoing cost)

- Extractors **break when providers change their site** → periodic fixes.
- Keep the **embed players as a permanent fallback** so a broken extractor never
  takes the whole app down.
- Stream URLs **expire** → keep resolver TTL short; re-resolve on playback error.
- Watch host **uptime/bandwidth**; Oracle can reclaim idle free VMs — keep the
  deploy scripted so re-standing-up is quick.

---

## 9. Milestone checklist (build order)

- [~] **M1** — `/api/stream` resolves a real `.m3u8` (Phase 1) — **CODE DONE**, live
      verification deferred to M4 (see note below)
- [ ] **M2** — `/api/proxy` plays it past CORS (Phase 2)
- [ ] **M3** — `NativePlayer.jsx` plays with 2-min buffer + subtitles (Phase 3)
- [~] **M4** — deploy the backend so **M1 gets verified** (datacenter IP reaches
      the sources blocked at home). Two kits written:
      - **No-card (chosen):** `Dockerfile` + `render.yaml` + `deploy/DEPLOY_FREE.md`
        → push-to-deploy on **Koyeb/Render**, no credit card. Oracle was blocked
        for this user — RuPay isn't accepted (Visa/MC/Amex only). Waiting on the
        user to connect GitHub on Koyeb/Render.
      - **Oracle (alt):** `deploy/` (setup.sh, ecosystem.config.cjs, Caddyfile,
        update.sh) + `deploy/ORACLE_SETUP.md` — needs a Visa/MC card.
- [ ] **M5** — tested + embed fallback confirmed (Phase 5)
- [ ] **M6** — (optional) buffer-length Settings slider, autoplay-next polish

### M1 status note (2026-07-24)

`/api/stream` was built on the existing AniList→HiAnime Consumet mapper
(`server/index.js`). The endpoint, short-TTL cache, and `{ok:false}` fallback are
done and lint-clean. **It could NOT be verified from the dev machine** because
every anime source domain (hianime.to, animepahe, animekai, …) is unreachable
from this home connection: `hianime.to` returns HTTP 000 (TCP/SNI blocked) while
its mirror `aniwatch.to` returns 200, and DNS resolves fine — the signature of
ISP / Cloudflare domain blocking, not a code bug. Both Consumet and the
`aniwatch` scraper hardcode the blocked domain, so neither resolves locally.

**Decision (user):** this is exactly why the resolver belongs on the cloud host.
Keep the M1 code as-is and verify it end-to-end at **M4**, running on the Oracle
free VM (foreign datacenter IP → sources reachable). If Consumet's providers are
still rotted there, swap the resolver to the maintained **`aniwatch`** npm package
(dedicated HiAnime scraper) — the `/api/stream` contract stays identical.
_(Superseded: both Consumet and `aniwatch` were removed on 2026-12-08; see top.)_

---

## 10. Decision / risks recap

- **Feasible & free?** Yes — Oracle Always Free covers the backend at $0; hls.js +
  Firebase static are already free. Money is not the blocker.
- **Real costs:** setup effort + ongoing extractor maintenance + free-tier
  reliability + higher DMCA/ToS exposure (repo is public).
- **Decision (2026-07-16):** plan documented; **build deferred** until we choose to
  start. When we do, follow M1 → M6 in order.
- **Decision (2026-12-08, owner):** built and working locally, but the public
  version is **shelved**: no helper server (needs the owner's hosting account;
  legal/ToS risk of relaying unofficial streams publicly). Local-only via
  `npm run prod`.
- **Meanwhile:** on the current embed player, switching **Server (Vidnest ↔
  VidLink)** changes the CDN and helps buffering most.

---

## Appendix — this session's shipped work (2026-07-16)

Already LIVE on https://bloodfang-anime.web.app (not part of this plan, just
record): Google login + cloud sync (Firebase Auth/Firestore), per-user rules,
profile on each doc, account button top-right + responsive, default audio = Dub,
pop-up investigation (reverted sandbox + uBlock tip), subtitle-language note.
