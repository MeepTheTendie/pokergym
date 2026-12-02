# Poker Gym — Full Audit, Cleanup & Hardening Changelog

**Date:** 2026-12-02  
**Branch:** `cleanup/full-audit`  
**Detailed Audit Report:** [`AUDIT_REPORT.md`](AUDIT_REPORT.md)

---

## Before / After Repository Metrics

| Metric | Before | After | Delta |
|---|---:|---:|---:|
| Git-tracked files (excluding `.git/`, `dist/`, `node_modules/`) | 583 | 367 | **-216 files (-37.0%)** |
| Tracked working tree size (excluding `.git/`, `dist/`) | 77.81 MiB | ~5.0 MiB | **-72.8 MiB (-93.6%)** |
| `docs/` footprint | 71.42 MiB (310 files) | 1.9 MiB (text archive + 4 live docs) | **-69.5 MiB (-97.3%)** |
| `web/` footprint | 4.4 MiB | 1.1 MiB | **-3.3 MiB (-75.0%)** |
| Root `.md` clutter | 6 files (`README`, `LAUNCH`, `MARKETING`, `SCORECARD`, `plan`, `content-seeds`) | 3 files (`README`, `AUDIT_REPORT`, `CHANGELOG_CLEANUP`) | Archived 5 historical docs |
| Unit tests passing | 466 | **481** (+15 new regression tests) | +15 tests, 0 failures |
| Release tests passing | 28 | **28** | 0 failures |

---

## Bugs & Security Issues Fixed

### Core Engines, Coaches, RPG State & Bend (`src/`)
- **`src/rpg/classes.js`, `src/rpg/gyms.js`, `src/rpg/lessons.js`, `src/rpg/keys.js`, `src/rpg/backup.js`:** Converted `CLASS_BY_ID` and `GYM_BY_ID` to null-prototype dictionaries and guarded dynamic key lookups with `Object.hasOwn`, preventing prototype-chain keys (`toString`, `constructor`, `valueOf`) from bypassing backup validation or crashing `sanitizeProfile()`.
- **`src/rpg/state.js` & `src/rpg/backup.js`:**
  - Enforced real calendar-date round-trips in `dayKey()` (rejecting invalid dates like `2026-02-30`) and deduplicated `validDayKey()`.
  - Fixed `dailyOf()` to validate `lastKey`/`restKey`, clamp `best >= streak`, and sanitize/cap `history`, ensuring `writeBackup(sanitizeProfile(profile))` always round-trips cleanly.
  - Hardened `applyResult()` against `NaN`/non-positive `difficulty`, cloned `previous.recent` on coached hands, guarded v1 migration against negative `handsOptimal`, clamped `levelFromXp()` on negative/`Infinity` XP, capped `scoreSession()` at `SESSION_HANDS`, validated `lifetime` `pro.exp`, and added `if (!profile)` guards.
  - Tightened `readBackup()` to reject duplicate `badges`/`lessonsDone` and whitespace-only mistake entries.
- **`src/coach/blackjack.js` & `src/games/blackjack.js`:**
  - Fixed `STRATEGY_CACHE` key collision by including `available` actions, `remainingSplits`, and `fromSplit` so illegal splits are never returned when `MAX_HANDS` is reached.
  - Passed remaining split budget into `twoCardOptions`/`splitEv`, guarded `cards.length === 2` before evaluating double/split, capped `buildHitsMemo`/`STRATEGY_CACHE` sizes, fixed empty-shoe `buildHits` fallback, and eliminated 4× vs 0× resplit distortion between `10-10` and `J-J`/`Q-Q`/`K-K`.
  - Set `GAME.peek = true` (matching the peek implementation), enforced `GAME.doubleAfterSplit` in `canDoubleHand()`, fixed `'NATUREL'` typo, and fixed split hand ordinal logging.
- **`src/coach/videopoker-reason.js`, `src/coach/videopoker.js`, `src/games/videopoker.js`, `src/videopoker-win.bend`:**
  - Rewrote `reasonFor()` to accurately describe Deuces Wild hands (1–4 deuces, 5-of-a-kind, wild royal, wild draws), Full Houses, Double Double Bonus 4-card quad holds (discarding kicker), 4-out inside vs 8-out outside straight draws, empty holds, and variant `minPairRank`.
  - Fixed `payFor()`/`payLabelFor()` to honor `variant.wild` on Deuces Wild, replaced hardcoded `DEUCES_PAY` in `winCodeOf()` with `variant.pay`, and fixed `'JO B'` → `'JOB'`.
  - Prevented `bestHold()` custom `deck` calls from polluting global `STRATEGY_CACHE` and added cache size cap.
  - Aligned `src/videopoker-win.bend` documentation and `main()` (`36, 37` Jacks with `rank_idx 9`) with `scripts/verify-bend-videopoker.mjs`.
- **`src/rpg/drills.js`:** Corrected 4 mislabeled Video Poker drill presets (`vp-low-pair`, `vp-oe-straight`, `vp-inside-straight`, `vp-flush-vs-high`) so every hand matches its stated strategy dilemma.
- **`src/rpg/pro.js`:** Added optional `{ publicKeyJwk }` injection to `verifyProCode()`/`restorePro()`, cleared rejected `publicKeyPromise` cache, and prevented `restorePro()` from downgrading `lifetime` or shorter `monthly` entitlements.
- **`src/rpg/lessons.js`, `src/rpg/links.js`, `src/rpg/reel-clips.js`, `src/coach/baccarat.js`, `src/games/baccarat.js`, `src/ui/ev-copy.js`, `src/ui/reveal.js`:**
  - Corrected Blackjack house edge copy in `lessons.js` (`~0.5%`, not `2%`) and validated `gameId` in `markLessonDone()`.
  - Added `'endscreen'` to `PUBLISHED_REFS` (fixing `/go` visit counting) and applied `cleanCampaign()` to `ref`/`clip` in `parseEntryParams()`.
  - Fixed `reelClipFor()` to match `/^p([1-6])$/` instead of `startsWith('p')`.
  - Fixed double-negative `"-1.06% house edge"` copy in `src/coach/baccarat.js` and rounded Banker payouts in `src/games/baccarat.js`.
  - Fixed `-0.0¢` and `null`/`''`/`false` coercion in `src/ui/ev-copy.js`, and `barTop === 0` / `barTop > viewportHeight` / default-arg handling in `src/ui/reveal.js`.

### Cloudflare Worker & Security (`worker/`, `wrangler.jsonc`)
- **`worker/pro.js` (Critical fix):** Fixed end-to-end Pro code minting by deriving a deterministic 8-char alphanumeric `payload.id` matching `src/rpg/pro.js` (`/^[A-Za-z0-9]{8}$/`). Added constant-time SHA-256 token comparison, prevented `Subscription` webhooks from overwriting `lifetime` or longer `monthly` entitlements, validated positive payment amounts, hashed long `messageId` KV keys (>200 chars), enforced same-origin + JSON `Content-Type` on `/api/pro/restore`, wrapped KV operations in `try/catch`, aligned expiry boundary (`now > exp`), and attached shared `SECURITY_HEADERS`.
- **`worker/proxy.js` (High security fix):** Blocked cross-site open-proxy abuse (`Origin` / `Sec-Fetch-Site`), enforced `MAX_INGEST_BYTES` on streamed request bodies (closing chunked bypass), stripped proxy forwarding headers upstream, set `redirect: 'manual'`, normalized double-slash paths (`/ingest//...`), stripped `Set-Cookie`/`Access-Control-Allow-*` downstream, rejected upstream `text/html`/`image/svg+xml` with `502`, and stamped `X-Content-Type-Options: nosniff`.
- **`worker/push.js` & `worker/index.js` (High security/reliability fixes):**
  - Enforced strict base64url charset, `0x04` uncompressed prefix, and async P-256 curve validation (`validateSubscriptionKey`) on `/push/subscribe` to prevent permanent KV slot DoS.
  - Pruned unrecoverable `DataError` subscriptions during `scheduled()`, added `prefix: 'sub:'` to KV listings (isolating non-subscription keys), cancelled `fetch` response bodies, bounded cron concurrency (`BATCH_SIZE = 10`), wrapped KV calls in `try/catch`, enforced `405` on non-POST `/push/*`, and blocked cross-site push mutations.
  - Moved canonical `www.playpokergym.com` → `playpokergym.com` 301 redirect to the top of `fetch()`, added `Cache-Control` fallback in `secure()`, attached `SECURITY_HEADERS` to redirects, bounded shortlink query params, and guarded missing `env.ASSETS`.
- **`worker/security.js`:** Added `Strict-Transport-Security` (`max-age=31536000; includeSubDomains`).

### Frontend Application (`web/`)
- **`web/styles.css` & `web/app.js` (Critical mobile fix):** Fixed `.battle-action-bar` pinning so `Ask coach` is no longer buried behind `#rowActions`/`#rowBet`/`#rowPick` on phones (`<=640px`) in Blackjack, Baccarat, and Hold’em.
- **`web/pro.html` (Critical CSP & copy fix):** Removed CSP-blocked inline `<script>`, added `/web/posthog-loader.js` + `data-track`, reconciled copy honestly as an unpublished preview (resolving Free-vs-Pro contradictions), added refund/support email link, skip link, header/footer navigation, and aligned styling with `site.css`.
- **`web/app.js` & `web/vp-worker-client.js`:**
  - Extracted persistent `vp-worker-client.js` with `onmessage`/`onerror` handling (eliminating VP worker listener leaks).
  - Centralized cross-screen teardown in `show(id)` (cancelling `autoAdvanceTimer`, `firstNudgeTimer`, `_typer` intervals, and resetting `dailyMode`/`dailyRun` so Daily `Replay` never deadlocks after `Review my mistakes`).
  - Fixed `beforeinstallprompt` listener leak in `renderSessionSummary()`, leaked `touchstart`/`click` capture listeners in `startFromEntry()`, `doDraw()` post-draw mutation bug on tied holds, locked gym `/web/?practice=` 404 in itch.io builds, `updateBattlePips()` wiping pips on hand 5, push opt-in double-click & stale promise race, `flashScene()` timer overlap, async Pro restore clobber, and `btnConfirmRestore` transient state reset.
  - Removed stale `?v=...` ESM query cache-busters across `index.html`, `app.js`, and `sound-controls.js`.
- **`web/characters.js`:** Added per-canvas sequence tokens (`_drawSeq`) to prevent async out-of-order portrait draws and evicted failed loads from the image cache.
- **`web/styles.css`, `web/site.css`, `web/index.html`, `web/privacy.html`, `web/about.html`, `web/manifest.webmanifest`, `web/audio.js`, `web/sound-controls.js`:**
  - Fixed `.first-nudge` contrast (`1.73:1` → `~6.2:1` using `var(--kicker)`), mobile card wrapping at 360px, 4-button Blackjack bar padding, desktop `.class-grid` 2×2 symmetry, and mobile `.pg-nav` 44px touch targets.
  - Added `role="img"` to `.session-grid`, `tabindex="-1"` on `<main>` in `about.html`/`privacy.html`, updated stale copy/dates/labels in `index.html` and `privacy.html`, updated `manifest.webmanifest` colors (`#F6F4EE` / `#0F3D2E`) & name, paused `audio.js` 40 Hz sequencer while tab is hidden, and added DOM null guards in `sound-controls.js`.

### Data, Generators, Guides, Analytics & CI (`data/`, `scripts/`, `public/`, `.github/workflows/`)
- **`scripts/pro-packs/generate.mjs` & `data/pro-packs/*.json` (Critical data fixes):** Fixed `cardStr()` (`SUITS[c.s]` instead of numeric `c.s`, eliminating `"100"`, `"J0"`, etc. across all 20 Video Poker spots), fixed `bj-pair-14`/`bj-pair-15` split explanations contradicting `correctAction: "split"`, switched VP pack explanations to `reasonFor()`, fixed `vp96-06`/`vp96-14` leak tags and `bac-14` copy, and regenerated all 4 JSON packs.
- **`scripts/scenarios.mjs`, `scripts/build-scenarios.mjs`, `scripts/build-index.mjs` & `public/`:** Fixed 10 factual/contradictory guide errors (9/6 paytable math, 17 vs 10 surrender, 11 vs A H17 contradiction, 13 vs 2 rank counts, Soft 18 vs 9 mechanics, Soft 18 vs 3 wrong drill link, Baccarat commission wording, Daily local midnight, Hold'em turn card count, 15 vs 10 surrender), escaped `href` `&` across 47 guides, updated `Last updated` in both `llms.txt` and `llms-full.txt`, switched `llms.txt` budget check to UTF-8 bytes, fixed mid-word domain truncation, and regenerated all guides/sitemap/`llms*.txt`.
- **`scripts/analytics-report.mjs` & `scripts/check-reddit.mjs`:** Preserved ChatGPT/Perplexity/Claude/Gemini/Copilot referral buckets in `aggregateSources()` (eliminating false reconciliation warnings), and fixed D1/D7 cohort maturity cutoffs and numerator/denominator alignment in `check-reddit.mjs`.
- **`scripts/build.mjs` & `scripts/build-itch.mjs`:** Stopped duplicating `pro.html` into `dist/web/pro.html`, excluded `*.bend` from `dist/src/` and non-offline files from `sw.js`, and stripped `pro/`, `about/`, crawler metadata, and `sw.js` from the portable itch.io ZIP.
- **`.github/workflows/{test,deploy,indexnow}.yml`:** Fixed branch-protection bypass in `test` aggregator (`if: always()` + explicit result check), scoped Cloudflare secrets strictly to `gate`/`Deploy` steps in `deploy.yml`, replaced shell `${{ }}` interpolation with `env:`, added `set -o pipefail` + curl timeouts, and gated `indexnow.yml` on live `build-info.json` SHA verification.

---

## Refactors & Repo Hygiene Performed
- **Consolidated quiz video scripts:** Extracted shared [`scripts/lib/quiz-video.mjs`](scripts/lib/quiz-video.mjs) backed by `scripts/lib/chromium.mjs` and refactored `baccarat-quiz-video.mjs`, `blackjack-quiz-video.mjs`, and `holdem-quiz-video.mjs` (removing hardcoded port `19441`, top-level import side effects, and copy-pasted Blackjack markup).
- **Consolidated Chromium launchers:** Migrated `scripts/og-image.mjs` and `scripts/screenshots.mjs` onto `scripts/lib/chromium.mjs` with proper `try/finally` profile cleanup.
- **Removed dead code:** Deleted broken `scripts/sprite-preview.mjs` (referenced missing `web/sprites.js`), removed dead `setHolds`/`toggleHold` stubs in `src/games/{baccarat,blackjack,holdem}.js`, unused imports in `src/games/holdem.js`, `src/rpg/backup.js`, `web/app.js`, and unused helpers in `scripts/pro-packs/generate.mjs` and `worker/pro.js`.
- **Purged 73+ MiB of unreferenced binary/render/mockup bloat:** Removed 4 `.mp4` videos (37.4 MiB), 58 video contact-sheet PNGs + 13 copy-pasted `render*.py` scripts, 3 exploratory mockup dumps (`docs/design/mockups-*`), 8 DeepSeek QA PNGs, 7 unreferenced `web/shot-*.png` screenshots, and retired systemd automation.
- **Archived historical multi-agent logs:** Moved `docs/{beam,claude,deepseek,wren}-results/`, `docs/claude-tasks/`, `docs/PokerGymControlDoc.md`, `automation/PROGRESS.md`, `automation/opencode-dispatch/`, and 5 superseded root `.md` files cleanly under `docs/archive/` while keeping `docs/analytics-events.md` (runtime test dependency), `docs/analytics-metrics.md`, `docs/architecture/MAINTAINABILITY.md`, and `docs/SUNSET.md` in place.
- **Hardened `.gitignore`:** Anchored `/artifacts/` and added `*.mp4`, `*.mov`, `*.webm`, `web/shot-*.png`, `repomix-output*.xml`, `deploy.log`, `indexnow.log`, `__pycache__/`, `*.pyc`, `.DS_Store`, `Thumbs.db`.

---

## Verification Commands & Results

| Command | Result |
|---|---|
| `node scripts/test-all.mjs unit-release` | **PASS** — 481/481 unit tests, 28/28 release tests |
| `node scripts/build.mjs` | **PASS** — clean `dist/` + `sw.js` + `_headers` |
| `XDG_CONFIG_HOME=/tmp/pg-xdg XDG_CACHE_HOME=/tmp/pg-xdg node scripts/test-all.mjs browser-core` | **PASS** — `analytics`, `reminder`, `push`, `video poker` (4/4) |
| `XDG_CONFIG_HOME=/tmp/pg-xdg XDG_CACHE_HOME=/tmp/pg-xdg node scripts/test-all.mjs browser-offline` | **PASS** — `itch embed`, `offline` (2/2) |
| `XDG_CONFIG_HOME=/tmp/pg-xdg XDG_CACHE_HOME=/tmp/pg-xdg node scripts/test-all.mjs browser-storage` | **PASS** — `weekly pack`, `storage denied`, `storage quota` (3/3) |
| `bend` verification (`bend:check` / `bend:verify` / `bend:verify:vp` / `bend:proofs`) | **SKIPPED locally** (`bend` binary not installed in this environment; verified in CI `.github/workflows/test.yml`) |

---

## Prioritized Next Steps (Intentionally Deferred)

1. **Before ever launching Gym Pro publicly (Critical pre-launch gates):**
   - Rotate the Ed25519 signing keypair out-of-band: replace the test public key in `src/rpg/pro.js:33-37` with the production public key and store the production private key exclusively in Cloudflare secret `PRO_SIGNING_KEY`.
   - Replace email-only lookup in `/api/pro/restore` with an emailed one-time verification token / magic link + Cloudflare edge rate limiting / Turnstile.
   - Implement the actual Pro UI features (pack runner, archive, stats history) wired to `hasPro(profile)`.
2. **Cloudflare KV secret hygiene:** Delete `meta:vapid` from the public-facing `PUSH_SUBS` KV namespace and store the VAPID backup in an offline secret vault.
3. **CI supply-chain hardening:** Pin `actions/checkout` and `actions/setup-node` to immutable commit SHAs, replace `curl | sh` Bend installation with a checksum-verified pinned release tarball + `actions/cache`, and add `test:itch:cross-site` to `browser-offline`.
4. **Replace source-regex tests & modularize `web/app.js`:** Migrate the 6 source-text regex tests on `web/app.js` to behavioral tests, then execute the 6-module extraction plan documented in `AUDIT_REPORT.md` (alongside refactoring `scripts/itch-browser-test.mjs` off hardcoded port `18997`).
5. **Expand Bend formal proofs:** Extend `LAWS.bend` / `PROOF.bend` beyond the 2 constant cases to cover all 10 hand categories, wheel straights, and `src/videopoker-win.bend`.
