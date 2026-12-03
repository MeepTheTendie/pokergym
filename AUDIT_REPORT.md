# Poker Gym — Full End-to-End Codebase Audit Report

**Audit Date:** 2026-12-02  
**Branch:** `cleanup/full-audit`  
**Baseline Test Status:** `node scripts/test-all.mjs unit-release` — **466 unit tests passed, 28 release tests passed (0 failed)**  
**Baseline Repo Footprint:** 583 git-tracked files, **77.81 MiB** tracked working tree (`docs/` alone: 310 files, 71.42 MiB / 91.8% of repo).

---

## Executive Summary

Across all six subsystems (`src/`, `web/`, `worker/`, `data/`+`scripts/`+`public/`, `test/`+`.github/workflows/`, and repo hygiene), this audit uncovered:

| Severity | Count | Key Themes |
|---|---:|---|
| **Critical** | 8 | Worker↔Client Pro code `id` format mismatch (100% failure); test Ed25519 key shipped in production client with private key committed; garbled numeric suit strings (`"100"`, `"J0"`) in all 20 Video Poker Pro pack spots; contradictory `correctAction` vs `explanation` in Blackjack Pairs Pro pack; mobile fixed bar burying `Ask coach` in 3 of 4 games; live `/pro/` checkout advertising unimplemented features while contradicting site-wide Free-only claims; CSP-blocked inline script on `pro.html`; GitHub Actions `test` aggregator bypassing branch protection when upstream jobs fail |
| **High** | 24 | Prototype-chain lookup crashes in `state.js`/`backup.js`; Blackjack coach cache collisions recommending illegal splits & 10-value resplit distortion; wrong Video Poker coach reasons (Full House, DDB quads, gutshots, Deuces Wild); 4 mislabeled Video Poker drills; `videopoker-win.bend` rank-space mismatch; `sanitizeProfile` breaking `writeBackup` round-trips; cross-screen timer races & Daily Replay deadlock in `web/app.js`; event-listener leaks; `doDraw()` post-draw mutation bug; `drawArt()` async race; broken itch.io locked-gym links; `.first-nudge` 1.73:1 WCAG contrast failure; Worker security flaws (PostHog open proxy + same-origin HTML/cookie/chunked-limit bypass, permanent Push DoS via unvalidated `p256dh`, unauthenticated email-only Pro restore oracle, Ko-fi lifetime overwrite & non-constant-time token check, VAPID backup in public KV, push cron scaling/error handling); dropped AI traffic in `analytics-report.mjs`; 10 factual/contradictory strategy errors in `scenarios.mjs`; CI secret scoping & IndexNow false triggers |
| **Medium** | 33 | Backup validation gaps, Blackjack `GAME.peek: false` drift & split-21 open hand, VP `payFor` ignoring wilds, `state.js` NaN/negative edge cases, wrong Blackjack house edge in `lessons.js`, `ev-copy.js` `-0.0¢`/null coercion, `reveal.js` `barTop=0` offscreen scroll, `pro.js` entitlement downgrade, `reel-clips.js` `startsWith('p')` bug, battle pip reset on hand 5, push double-click race, `audio.js` background interval, a11y gaps, mobile overflows, stale `?v=` module cache-busters, Worker `run_worker_first` / `www.` redirect drift, missing HSTS & Worker `Cache-Control`, missing KV `try/catch`, uncounted guides & `ref=endscreen`, broken `sprite-preview.mjs`, unescaped `&` in 47 guides, SW precaching `.bend` files, `check-reddit.mjs` cohort off-by-one, duplicated video/Chromium scripts, brittle/flaky tests |
| **Low** | 21 | Extensive dead code and unused exports across `src/`, `web/`, `worker/`, `scripts/`, `test/`; ~73.6 MiB of committed `.mp4` videos, render contact-sheet PNGs, exploratory mockups, and unused `web/shot-*.png` screenshots; 19 copy-pasted render/mockup scripts; stale `README.md`, `manifest.webmanifest`, and `.gitignore` gaps |

---

## Subsystem 1: Core Game Engines, Coaches, RPG State & Bend (`src/`, `*.bend`)

### Critical

1. **[CRITICAL] Test Ed25519 Public Key Shipped in Production Client**
   - **Location:** `src/rpg/pro.js:29-37`, `test/fixtures/pro-test-keys.json:3-13`
   - **Evidence:** `PRO_PUBLIC_KEY_JWK` embeds `x: '0nj7E167ATXNSmUS3p4KiEtAb10cf3ypp1VE6zWekz8'`, whose matching private key (`d: '_k7eoIsIWYI7Lsn7u8qEXRhh73kA5leycOz-26KrNd0'`) is committed in plaintext in `test/fixtures/pro-test-keys.json`. Anyone can forge lifetime Pro unlock codes offline, or production Worker codes will fail verification.
   - **Fix:** Support injecting a verification public key in `verifyProCode(code, now, { publicKeyJwk })` for tests, flag/document the pre-launch key rotation gate clearly, and add a release check when Pro launches.

### High

2. **[HIGH] Prototype-Chain Bypass in `CLASS_BY_ID` / `GYM_BY_ID` Crashes `sanitizeProfile`**
   - **Location:** `src/rpg/classes.js:60`, `src/rpg/gyms.js:54`, `src/rpg/lessons.js:234`, `src/rpg/keys.js:57`, `src/rpg/state.js:31, 300, 370, 403, 430, 438, 471`, `src/rpg/backup.js:8, 26, 30`
   - **Evidence:** `CLASS_BY_ID` and `GYM_BY_ID` inherit from `Object.prototype`. A backup with `classId: "toString"`, `gym: "constructor"`, `badges: ["valueOf"]` passes `deserialize()` and `readBackup()`, then crashes `sanitizeProfile()` (`TypeError: Cannot read properties of undefined (reading 'focus')`). `keyAction('toString', ...)` returns `{}`.
   - **Fix:** Build lookup dictionaries with `Object.create(null)` and guard dynamic lookups with `Object.hasOwn`.

3. **[HIGH] Blackjack Coach `STRATEGY_CACHE` Collides Across Legal/Illegal Split States & Ignores Split Depth**
   - **Location:** `src/coach/blackjack.js:47, 352-368, 402-442`
   - **Evidence:** `roundKey()` omits `available` actions and remaining split allowance (`MAX_HANDS - round.hands.length`). Calling `bestAction` on `[8,8] vs 6` with 1 hand caches `action: 'split'`; a subsequent 4-hand round (split illegal) returns the cached illegal `'split'`. `bestAction` also always passes `depth = 0`, and `twoCardOptions` computes `splitEv` even on 3+ card hands before discarding it.
   - **Fix:** Include `available.join(',')` and remaining split allowance in `roundKey`; pass remaining split budget into `twoCardOptions`/`splitEv`; guard `cards.length === 2` before evaluating `double`/`split`.

4. **[HIGH] Blackjack Coach `splitEv` Over-Counts Resplits for `10-10` and Never Resplits `J-J` / `Q-Q` / `K-K`**
   - **Location:** `src/coach/blackjack.js:61-65, 315-324, 360` vs `src/games/blackjack.js:128`
   - **Evidence:** `coach/blackjack.js` maps all 10-value cards to `TEN = 8` with `rankOf(TEN) = 10`. Inside `splitEv`, splitting `10-10` treats drawing any 10/J/Q/K as a resplit (`4×` frequency), whereas splitting `J-J`/`Q-Q`/`K-K` never evaluates resplits (`10 !== 13`). On a 10-rich shoe, `splitEv(10-10) = +4.022` vs `splitEv(K-K) = +1.329`.
   - **Fix:** Compare by `cardIndex(cards[0].r) === cardIndex(cards[1].r)` (value-based) or align with `src/games/blackjack.js:128` (`cardValue(a) === cardValue(b)` or exact-rank probability tracking). Note: verify existing Blackjack tests before changing exact-rank vs same-value split rules in `games/blackjack.js` (keep game rule consistent with tests; fix coach split matching to not fabricate 4× resplits on 10-10 vs 0× on K-K).

5. **[HIGH] `src/coach/videopoker-reason.js` Gives Wrong Explanations for Full Houses, DDB Quads, Gutshots, and Deuces Wild**
   - **Location:** `src/coach/videopoker-reason.js:5-37`
   - **Evidence:**
     - Dealt Full House `[K♠ K♥ K♦ 5♠ 5♥]` matches `groups.includes(3)` first -> `"Three of a kind. Keep the trips and draw two."`
     - DDB 4-card Quad hold `[A♠ A♥ A♦ A♣]` (discarding kicker) says `"Four of a kind already pays, so keep all five cards."`
     - 4-card gutshot (`A-K-Q-J` or `A-2-3-4`) says `"Four cards to an outside straight draw, with eight outs."`
     - Deuces Wild: 2 deuces says `"That pair does not pay..."`; 4 deuces says `"keep all five cards"`; 5-of-a-kind says `"Three of a kind"`.
     - Hardcodes `r >= 11` instead of `variant?.minPairRank ?? 11`.
   - **Fix:** Handle `variant?.wild` explicitly; check 5-card made hands (Full House, Quads+kicker, Straight, Flush, SF, Royal) first; distinguish 4-card vs 5-card quad holds; compute actual straight outs (4 vs 8); use `variant?.minPairRank ?? 11`.

6. **[HIGH] 4 of 10 Video Poker Drill Hands in `src/rpg/drills.js` Contradict Their Labels**
   - **Location:** `src/rpg/drills.js:32-43`
   - **Evidence:**
     - `vp-flush-vs-high`: `[J♠, J♥, K♦, A♦, 9♣]` has no 4-flush (it's a pair of Jacks).
     - `vp-inside-straight`: `[9♠, 8♠, 7♥, 5♠, J♠]` has 4 spades (4-to-a-flush, not inside straight).
     - `vp-oe-straight`: `[6♠, 5♥, 4♦, 3♣, 2♠]` is a made 5-card Straight, not an open-ended draw.
     - `vp-low-pair`: `[5♠, 5♥, K♦, Q♦, J♦]` has 3-to-a-Royal (beats low pair), contradicting "LOW PAIR OR THREE HIGH CARDS".
   - **Fix:** Correct the card ranks/suits in all 4 drill presets so each hand accurately reflects its label and intended strategy lesson.

7. **[HIGH] `src/videopoker-win.bend` Rank-Space Mismatch (`min_pair_rank = 11` Checks Kings, Not Jacks)**
   - **Location:** `src/videopoker-win.bend:30-31, 75, 85-87` vs `scripts/verify-bend-videopoker.mjs:48`
   - **Evidence:** `rank_idx` is `0..12` (`9 = J`, `11 = K`), yet line 75 compares `U32.is_ge(pair_rank, min_pair_rank)` directly while the comment and `main()` pass `min_pair_rank = 11` and cards `44, 45` (Kings, not Jacks!). `verify-bend-videopoker.mjs:48` had to work around this by passing `variant.minPairRank - 2`.
   - **Fix:** Clarify and align `min_pair_rank_idx` (`9` for Jacks) and fix `main()` to test actual Jacks (`36, 37`), or subtract 2 in `win_code` and update `verify-bend-videopoker.mjs` accordingly. (Keep `verify-bend-videopoker.mjs` and `videopoker-win.bend` 100% consistent.)

8. **[HIGH] `sanitizeProfile` Leaves `daily` Unsanitized, Breaking `writeBackup` Round-Trips**
   - **Location:** `src/rpg/state.js:65-76, 444` vs `src/rpg/backup.js:10-20, 40-44`
   - **Evidence:** `dailyOf` accepts non-date strings in `lastKey`/`restKey` (causing `NaN` in `dayGap`), preserves `best < streak`, and leaves `history` unvalidated/uncapped. `writeBackup(sanitizeProfile(p))` throws `Error: Invalid backup`.
   - **Fix:** Validate `lastKey`/`restKey` as real calendar dates, clamp `best = Math.max(best, streak)`, and sanitize/cap `history` inside `dailyOf`.

### Medium

9. **[MEDIUM] `readBackup` Validation Gaps (`src/rpg/backup.js:8-39`, `src/rpg/state.js:345, 517`)** — Accepts duplicate `badges`/`lessonsDone`, whitespace-only mistake text, invalid calendar dates like `"2026-02-30"`, and unvalidated `pro.exp` for `lifetime`.
10. **[MEDIUM] `src/games/blackjack.js:13, 110, 133, 161, 232`** — `GAME.peek: false` contradicts peek implementation; typo `'NATUREL'`; `canDoubleHand` ignores `GAME.doubleAfterSplit`; non-Ace split-21 stays open; `nextOpenHand` always logs `'SECOND HAND'`.
11. **[MEDIUM] `src/games/videopoker.js:85, 301, 324-335`** — `payFor`/`payLabelFor` ignore wilds on Deuces Wild; `winCodeOf` hardcodes `DEUCES_PAY`; `VARIANTS[0].short` has typo `'JO B'`; 1-coin 250-Royal paytable vs 5-coin 800-Royal `expectedReturn` figures.
12. **[MEDIUM] `src/rpg/state.js:14-28, 180-219, 305, 478-486`** — `difficulty = NaN` corrupts XP/score; `v1` migration accepts negative `handsOptimal`; `scoreSession` can exceed `SESSION_HANDS`; missing `if (!profile)` guards; `levelFromXp` returns negative/Infinity on invalid input.
13. **[MEDIUM] `src/rpg/lessons.js:94, 228, 249`** — States Blackjack house edge is "about two percent" (actually ~0.5% under S17/DAS/3:2); `markLessonDone` accepts unknown game IDs.
14. **[MEDIUM] `src/rpg/pro.js:58-66, 129-134`** — `restorePro` can overwrite `lifetime` with `monthly` or shorter expiry; `publicKeyPromise` caches rejections permanently.
15. **[MEDIUM] `src/ui/ev-copy.js:4-25`** — Produces `−0.0¢` / `-0.0¢` for tiny negatives (`-0.0001`), and coerces `null`/`''`/`false` to `0` instead of fallback copy.
16. **[MEDIUM] `src/ui/reveal.js:13-27`** — `barTop === 0` sets `limit = -8` (scrolls 400+ px offscreen); `barTop > viewportHeight` ignores viewport clipping; throws if called with no arg.
17. **[MEDIUM] `src/rpg/reel-clips.js:404-418`** — `norm.startsWith('p')` breaks if any slug starts with `'p'`; `reelClipIds()` omits all 43 `SLUGS`.

### Low

18. **[LOW] `src/coach/baccarat.js:240, 255, 275-278`** — Double-negative `"-1.06% house edge"` wording; `commissionQuiz` reuses same RNG draw for bet and distractor.
19. **[LOW] `src/games/baccarat.js:129-142`** — Floating-point payout artifact (`2.8499999999999996`) in log; invalid `betOn` silently logs push.
20. **[LOW] `src/coach/blackjack.js:111, 204, 231, 378` & `src/coach/videopoker.js:261, 277`** — Unbounded memo/strategy caches; `videopoker.js` `STRATEGY_CACHE` ignores custom `deck` option.
21. **[LOW] `src/rpg/links.js:125-136`** — `parseEntryParams` doesn't apply `cleanCampaign` to `ref`/`clip`.
22. **[LOW] `src/rpg/classes.js:22-56`** — Identical perk copy across all 4 classes while `focus` growth scales XP differently; `nerve`/`read` unused.
23. **[LOW] `LAWS.bend`, `PROOF.bend`** — Only 2 trivial constant cases with unused `for a: U32` quantifier.
24. **[LOW] Unused imports, dead no-op stubs & unused exports across `src/`** (full list in Dead Code section below).

---

## Subsystem 2: Frontend Application (`web/`)

### Critical

25. **[CRITICAL] Live Paid Tier (`web/pro.html`) Advertises Unimplemented Features & Contradicts Site-Wide Free-Only Claims**
    - **Location:** `web/pro.html:7, 33-65`, `web/landing.html:100, 340`, `web/index.html:272-281`, `web/privacy.html:92, 114`, `web/app.js:40, 2272, 3092-3160`
    - **Evidence:** `pro.html` sells `$6/mo` and `$29 lifetime` via Ko-fi promising 4 practice packs, full stats history, Daily archive, and certificates—none implemented in `web/app.js` (which never reads `profile.pro` after storing it). Meanwhile `landing.html`, `privacy.html`, `llms*.txt`, and `index.html`'s Ko-fi tip jar explicitly claim nothing is for sale and Ko-fi unlocks nothing.
    - **Fix:** Align copy clearly across `pro.html`, `landing.html`, `index.html`, `privacy.html`, `llms*.txt`, and `README.md` (reflecting current Free trainer + optional Gym Pro preview/status honestly, without false checkout promises or contradictory claims).

26. **[CRITICAL] Mobile Fixed Action Bar Completely Covers `Ask coach` (`#btnAsk`) in Blackjack, Baccarat, and Hold’em**
    - **Location:** `web/styles.css:675-693`, `web/index.html:376-395`, `web/app.js:1833-1842`
    - **Evidence:** At `<=640px`, `.battle-action-bar` and `#rowActions`/`#rowBet`/`#rowPick` are all `position: fixed; bottom: 0; z-index: 20` with opaque background. Because the game action rows follow `.battle-action-bar` in DOM order, they completely obscure `#btnAsk` during live hands in 3 of 4 games.
    - **Fix:** Only pin `.battle-action-bar` at `bottom: 0` when Video Poker's Draw button is visible (or keep `#btnAsk` in normal document flow / stacked cleanly above the fixed row so it is never covered).

27. **[CRITICAL] CSP-Blocked Inline `<script>` & Missing `posthog-loader.js` on `web/pro.html`**
    - **Location:** `web/pro.html:69-87`, `worker/security.js:21`
    - **Evidence:** Production CSP `script-src 'self'` blocks the inline script in `pro.html`, and `posthog-loader.js` is never loaded on `pro.html`, so `pro_page_view` and `checkout_click` never fire. Also `pro.html:56, 64` promise 30-day email refunds without listing any email address.
    - **Fix:** Load `/web/posthog-loader.js` in `web/pro.html`, replace the inline `<script>` with an external script or `data-track` attributes, and include a clear contact link.

### High

28. **[HIGH] Cross-Screen Timer & Interval Race Conditions (`autoAdvanceTimer`, `firstNudgeTimer`, `typewriter`)**
    - **Location:** `web/app.js:286-293, 346-347, 1055-1060, 1358-1382, 1951-1982, 2216-2226`
    - **Evidence:** Navigating away from `#scr-battle` leaves `autoAdvanceTimer`, `firstNudgeTimer`, and `_typer` intervals active. `autoAdvanceTimer` clicks `#btnNext` 3s later while on `#scr-map`, dealing hidden hands, playing SFX, and firing analytics; `firstNudgeTimer` burns the one-time `pg_first_nudge_v1` flag unseen.
    - **Fix:** Clear `autoAdvanceTimer`, `firstNudgeTimer`, and `_typer` intervals centrally in `show(id)` when leaving `#scr-battle`, and guard both timer callbacks with `if (el('scr-battle').hidden) return;`.

29. **[HIGH] Daily Drill `Replay` Permanently Deadlocked After Clicking `Review my mistakes`**
    - **Location:** `web/app.js:492, 729, 1055-1060, 1226-1227, 2378-2386`
    - **Evidence:** `openReview()` and `#btnReviewDone` do not reset `dailyMode = false; dailyRun = null;`. Returning to `#scr-map` and clicking `Replay Daily Drill` hits `if (!profile || dailyMode) return;` and silently does nothing.
    - **Fix:** Reset `dailyMode = false; dailyRun = null;` when leaving `#scr-battle` (in `openReview()`, `btnReviewDone`, `btnConfirmRestore`, and `show(id)` for non-battle screens).

30. **[HIGH] Event-Listener & Detached-DOM Memory Leak (`beforeinstallprompt`) in `renderSessionSummary`**
    - **Location:** `web/app.js:2599-2612`
    - **Evidence:** Every session recap attaches a new `window.addEventListener('beforeinstallprompt', syncInstall)` closure holding detached DOM nodes without ever removing the previous one.
    - **Fix:** Store and remove the previous `syncInstall` listener before adding a new one (and hide `installBtn` on `appinstalled`).

31. **[HIGH] Leaked Capture-Phase `touchstart` & `click` Listeners in `startFromEntry()`**
    - **Location:** `web/app.js:3194-3199, 3256-3260`
    - **Evidence:** `startFromEntry()` adds 5 document listeners (`pointerdown`, `touchstart`, `click`, `keydown`, `visibilitychange`), but `cleanup()` only removes 3, permanently leaking `touchstart` and `click` on `document`.
    - **Fix:** Remove `touchstart` and `click` in `cleanup()`.

32. **[HIGH] Video Poker Web Worker Listener Leak on Error & Stale-Job Queueing**
    - **Location:** `web/app.js:110-137`, `web/vp-coach-worker.js:8-16`
    - **Evidence:** `vpKickoff()` adds a per-call `message` listener with no `error` handler and leaks the listener if `postMessage` throws or the worker errors.
    - **Fix:** Use a single persistent `onmessage` + `onerror` dispatcher keyed by `activeJobId`.

33. **[HIGH] Video Poker `doDraw()` Evaluates Coach `reasonFor()` on Post-Draw Mutated Hand**
    - **Location:** `web/app.js:2731-2751`
    - **Evidence:** `drawRound(round)` mutates `round.hand` in place before line 2744 slices `keptBest = round.hand.filter((_, i) => best.holds[i])`, corrupting explanations when the player chooses an alternate tied-optimal hold.
    - **Fix:** Snapshot `const dealtHand = round.hand.slice()` before `drawRound(round)` and compute `keptBest` from `dealtHand`.

34. **[HIGH] Async Portrait Draw Race & Permanent Error-Cache Poisoning in `web/characters.js`**
    - **Location:** `web/characters.js:17-46`
    - **Evidence:** Concurrent `drawArt()` calls on the same canvas can paint out of order; `loadImage()` caches rejected promises forever.
    - **Fix:** Track a per-canvas sequence token (`canvas._drawSeq`) and evict failed URLs from `cache` in `img.onerror`.

35. **[HIGH] Locked Gym Cards Use Root-Relative `/web/?practice=` (404 in itch.io Build)**
    - **Location:** `web/app.js:1003-1018`
    - **Evidence:** `scripts/build-itch.mjs` does not rewrite URLs inside `web/app.js`, so clicking a locked gym in the itch.io ZIP build 404s on `/web/?practice=...`.
    - **Fix:** Use an in-SPA `<button type="button">` that starts practice directly (or relative `?practice=`).

36. **[HIGH] `.first-nudge` Fails WCAG AA Contrast (`1.73:1`)**
    - **Location:** `web/styles.css:599, 1152`
    - **Evidence:** `var(--gold)` (`#E8B53A`) on `var(--paper)` (`#F6F4EE`) has contrast ratio `1.73:1` (leftover from dark theme).
    - **Fix:** Change `.first-nudge` color to `var(--kicker)` (`#7A5200`, `~6.2:1`).

### Medium & Low

37. **[MEDIUM] `updateBattlePips()` wipes all 5 pips on hand 5 settle (`web/app.js:1882-1890`)** — When `scoreSession()` clears `profile.activeSession`, pips drop to 0.
38. **[MEDIUM] Push opt-in double-click & stale hydration race (`web/app.js:2498-2518`)** — `remind.disabled = true` set after `await currentSubscription()`.
39. **[MEDIUM] Pro restore UX & backup state reset gaps (`web/app.js:258, 3092-3160`, `web/index.html:272-279`)** — Async `profile` clobber, no `<form>` Enter submit, `btnConfirmRestore` doesn't clear `dailyMode`/`drillMode`.
40. **[MEDIUM] `audio.js:380, 833-839`** — 40 Hz sequencer `setInterval` keeps running while tab is hidden.
41. **[MEDIUM] Accessibility gaps (`web/app.js:286, 2341`, `web/about.html:111`, `web/privacy.html:88`, `web/site.css:34`)** — Focus lost on `show(id)`, `.session-grid` missing `role="img"`, `about`/`privacy` `<main>` missing `tabindex="-1"`, sub-44px mobile nav links.
42. **[MEDIUM] Keyboard `Enter` on first-visit title opens Daily instead of primary `#btnStart` (`web/app.js:369, 3061`, `src/rpg/keys.js:62`)**.
43. **[MEDIUM] Mobile viewport overflow risks (`web/styles.css:170-180, 675-693, 1039-1051, 1091`)** — `input` lacks `width: 100%`, 5-card VP wrap at 360px, 4-button Blackjack bar wrapping, 3-col grid for 4 classes.
44. **[MEDIUM] Misleading in-app copy (`web/index.html:135, 177`, `web/app.js:1962`, `web/privacy.html:61, 91, 98, 107`)** — "You can change it later" (actually wipes progress), "Play five hands. Earn the badge" (actually 10 hands), Baccarat nudge mismatch on quiz rounds, stale privacy dates/button labels.
45. **[MEDIUM] `flashScene` untracked timeout (`web/app.js:2258-2266`)** & **stale `?v=...` ESM query cache-busters (`web/index.html:443-444`, `web/app.js:2, 42`, `web/sound-controls.js:1`)**.
46. **[LOW] Dead code & bloat in `web/`** — Unreachable `#scr-lesson` (`startLesson`, `paintLessonPage`, `advanceLesson`), no-op `applyPalette`, hidden `#battleSprite` redraws, unused imports/vars (`inviteUrl`, `streak`, `cardRetry`), unused `web/push.js:permission`, unused CSS vars/rules, stale `manifest.webmanifest` dark colors (`#14121c`), 3.5 MB `web/shot-*.png`, broken `character-gallery.html` & `harness.html`, unused assets precached (`Sora*.woff2`, `icon-maskable.svg`, `mascot.webp`, `coach-shot.webp`), missing null guards in `sound-controls.js`.

---

## Subsystem 3: Cloudflare Worker & Backend (`worker/`, `wrangler.jsonc`)

### Critical

47. **[CRITICAL] Worker Issues Pro Unlock Codes Rejected 100% by Client Verifier**
    - **Location:** `worker/pro.js:146, 153` vs `src/rpg/pro.js:95`
    - **Evidence:** `worker/pro.js` sets `payload.id = messageId || \`kofi-${now}\`` (UUIDs / hyphenated strings), while `src/rpg/pro.js:95` strictly requires `/^[A-Za-z0-9]{8}$/`. Every Worker-minted code fails client verification.
    - **Fix:** Derive a deterministic 8-char alphanumeric `id` from `sha256Hex(messageId || \`kofi-${now}\`).slice(0, 8)` in `worker/pro.js`, and add an end-to-end `handleKofiWebhook` -> `handleProRestore` -> `verifyProCode` test.

### High

48. **[HIGH] Permanent Push-Subscription DoS via Unvalidated `p256dh` Curve Point + Unpruned Cron Failures**
    - **Location:** `worker/push.js:69-81, 101`, `worker/index.js:72-93, 244-254`
    - **Evidence:** `validSubscription` only checks 65-byte length (not `0x04` uncompressed prefix or valid P-256 curve point via `importKey`). Submitting 1,000 bogus subscriptions fills `MAX_SUBSCRIPTIONS = 1000`; cron throws `DataError` before `fetch()` and never deletes them, permanently locking out real users (`503 full`). Also `/push/subscribe` lacks `Content-Type: application/json` / same-origin checks.
    - **Fix:** Validate `p256dh[0] === 0x04` and `crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])` on subscribe; delete `DataError`/invalid records in `scheduled()`; enforce `Content-Type: application/json` and reject cross-site `Origin` on push mutations.

49. **[HIGH] Unauthenticated `/api/pro/restore` Enables Customer Enumeration & License Theft**
    - **Location:** `worker/pro.js:167-188`
    - **Evidence:** Unauthenticated email-only lookup with distinct `404`/`410`/`200` responses, no `Origin`/`Content-Type` enforcement, and direct return of portable offline lifetime codes.
    - **Fix:** Enforce same-origin + `Content-Type: application/json` in Worker (and document required email verification / Turnstile / edge rate limiting before enabling Pro publicly).

50. **[HIGH] PostHog Reverse Proxy (`/ingest/*`) Open-Proxy Abuse, Same-Origin Cookie/HTML Risk & Chunked Limit Bypass**
    - **Location:** `worker/proxy.js:21-65`, `worker/index.js:173-179`
    - **Evidence:**
      - No `Origin`/`Sec-Fetch-Site` check — any third party can proxy arbitrary PostHog requests through `playpokergym.com/ingest/*`.
      - Returns upstream `Response` verbatim without stripping `Set-Cookie`, blocking `text/html`/`image/svg+xml`, or setting `X-Content-Type-Options: nosniff`.
      - `MAX_INGEST_BYTES` only inspects `Content-Length` header (bypassed by chunked transfer encoding).
      - Uses default `redirect: 'follow'` and forwards `proxy-authorization`, `forwarded`, `x-forwarded-*`.
    - **Fix:** Restrict cross-site origins (allow same-origin `playpokergym.com` / `localhost` / no-origin beacons), enforce `MAX_INGEST_BYTES` on streamed bodies, set `redirect: 'manual'`, strip `proxy-authorization`/`forwarded`/`x-forwarded-*` upstream, strip `set-cookie`/`access-control-allow-*` downstream, block `text/html`/`image/svg+xml`, and set `x-content-type-options: nosniff`.

51. **[HIGH] Ko-fi Webhook: Lifetime Downgrade Overwrite, Missing Payment Checks, Non-Constant-Time Token Check & Unbounded KV Key**
    - **Location:** `worker/pro.js:121-165`
    - **Evidence:** Unconditionally overwrites existing `lifetime` records with `monthly`; grants `monthly` on any `Subscription` without checking amount/currency; uses `!==` for `verification_token`; uses raw `msg:${messageId}` KV key (fails >512 bytes).
    - **Fix:** Preserve `lifetime` and max `exp` on existing records; validate positive numeric `amount` when present; compare SHA-256 digests via `timingSafeEqual`; hash `messageId` for the KV key; wrap KV calls in `try/catch`.

52. **[HIGH] VAPID Private Key Backup Stored in Internet-Facing `PUSH_SUBS` KV Namespace**
    - **Location:** `worker/index.js:236-241`
    - **Evidence:** `scheduled()` lists the entire `PUSH_SUBS` namespace without `prefix: 'sub:'` and documents `meta:vapid` backup living in the public-facing KV.
    - **Fix:** Add `prefix: 'sub:'` to `env.PUSH_SUBS.list(...)` in `scheduled()` and document removing `meta:vapid` from Cloudflare KV into an offline vault.

53. **[HIGH] Daily Push Cron `scheduled()` Unclosed Response Bodies, Redundant Crypto, Sequential Bottleneck & Unhandled KV Errors**
    - **Location:** `worker/index.js:223-261`, `worker/push.js:126-179`
    - **Evidence:** Unclosed `response.body`, re-importing VAPID keys per recipient, sequential awaits with 10s timeouts, and unguarded KV `list`/`get`/`delete` calls.
    - **Fix:** Cancel `response.body` in `sendPush()`, add bounded concurrency + `try/catch` per KV operation in `scheduled()`, and cache VAPID key/JWT per origin across batch sends.

### Medium & Low

54. **[MEDIUM] `wrangler.jsonc:23` `run_worker_first` & `worker/index.js:128-199` ordering drift** — `www.` canonical redirect runs after shortlinks/APIs and misses `/about/`, `/pro/`, `/web/privacy`. Add `www.` redirect at top of `fetch()` and align `run_worker_first` (while keeping `test/worker.test.js` updated accurately).
55. **[MEDIUM] Missing HSTS & incomplete `SECURITY_HEADERS` on `worker/pro.js`, redirects, and proxy errors (`worker/security.js:12-24`, `worker/pro.js:5-8`, `worker/index.js`, `worker/proxy.js`)**.
56. **[MEDIUM] Missing `Cache-Control` on Worker-served HTML pages in `secure()` (`worker/index.js:106-110`)**.
57. **[MEDIUM] Missing `try/catch` around KV operations & `env.ASSETS` guard (`worker/index.js:80-100, 208`, `worker/pro.js:148-178`)**.
58. **[MEDIUM] Visit counter drift (`worker/index.js:130`, `src/rpg/links.js:13-20`, `worker/count.js:14-20`)** — `/go` uses `'endscreen'` which is absent from `PUBLISHED_REFS` (classified as `'other'`); `GUIDE_PATHS` only counts 5 of 52 published guides.
59. **[LOW] Malformed `/ingest//...` returns 502 instead of 400 (`worker/proxy.js:26`), unbounded query reflection in shortlinks (`worker/index.js:118`), non-POST `/push/*` returns 404 instead of 405 (`worker/index.js:182`), dead `text()` in `worker/pro.js:17`, stale comment in `wrangler.jsonc:11`, expiry boundary `>=` vs `>` mismatch**.

---

## Subsystem 4: Data, Generators, Scripts & Public Files (`data/`, `scripts/`, `public/`)

### Critical

60. **[CRITICAL] Garbled Numeric Suit Strings Across All 20 Spots in `data/pro-packs/jacks-or-better-holds-96.json`**
    - **Location:** `scripts/pro-packs/generate.mjs:18, 21`; `data/pro-packs/jacks-or-better-holds-96.json`
    - **Evidence:** `cardStr(c)` returns `` `${RANK_NAME[c.r]}${c.s}` `` instead of `` `${RANK_NAME[c.r]}${SUITS[c.s]}` ``, turning every card into `"100"`, `"J0"`, `"Q0"`, `"K0"`, `"91"`, etc. across `hand`, `handDisplay`, `heldCards`, `label`, `alternatives`, and `explanation`.
    - **Fix:** Use `SUITS[c.s]`, regenerate the JSON, and add format assertions (`/^([2-9]|10|[JQKA])[shdc]$/`) in `test/pro-packs.test.js`.

61. **[CRITICAL] Contradictory `correctAction` vs `explanation` in `data/pro-packs/blackjack-pairs-splits.json`**
    - **Location:** `scripts/pro-packs/generate.mjs:111-112`; `data/pro-packs/blackjack-pairs-splits.json:572-656`
    - **Evidence:** `bj-pair-14` (`4-4 vs 5`) and `bj-pair-15` (`4-4 vs 6`) have `correctAction: "split"` (DAS enabled), yet their `leak` is `"pair-4s-no-split"` and explanations instruct `"Hit 4s... you cannot split"`.
    - **Fix:** Fix `leak` and explanations to match splitting 4s vs 5 and 6 under DAS, regenerate, and add an anti-contradiction test.

### High

62. **[HIGH] Wrong Explanations & Mistagged Leaks in `jacks-or-better-holds-96.json`**
    - **Location:** `scripts/pro-packs/generate.mjs:143-182, 226-238`
    - **Evidence:** `vp96-12` calls made two pair a "four-card draw"; `vp96-19` calls `6-7-8` suited "three suited high cards / royal"; `vp96-04..07` miss royal/SF/breaking-made-straight; `vp96-14` tags non-paying pair of 10s as `'vp-high-pair'`; `vp96-06` tags 4-to-SF as `'vp-open-straight-draw'`.
    - **Fix:** Use fixed `reasonFor()` from `src/coach/videopoker-reason.js` and correct `fixedLeaks` tags.

63. **[HIGH] AI Referral Traffic Silently Dropped in `scripts/analytics-report.mjs`**
    - **Location:** `scripts/analytics-report.mjs:331-390`
    - **Evidence:** `SOURCE_LABELS` maps ChatGPT, Perplexity, Claude, Gemini, and Copilot, but `aggregateSources()` hardcodes `order` without those 5 labels—dropping all AI traffic and tripping reconciliation warnings.
    - **Fix:** Add the 5 AI labels to `order` and include any remaining mapped keys so totals always reconcile.

64. **[HIGH] 10 Factual & Self-Contradictory Strategy Errors in `scripts/scenarios.mjs` (Propagated to `public/guides/*` & `public/llms-full.txt`)**
    - **Location:** `scripts/scenarios.mjs:157, 237, 281, 326, 377, 444-447, 495, 629, 777, 807, 835, 873`
    - **Evidence:**
      1. `blackjack-soft-18-vs-3-double` links to `?drill=bj-soft18-v10` (Soft 18 vs 10!) instead of vs 3.
      2. `video-poker-96-pay-table`: claims 9/6 is "per five coins wagered" (it's per 1 coin) and 8/5 drops return by "0.5%" (actually ~2.24%: 99.54% -> 97.30%).
      3. `blackjack-17-vs-10-stand`: falsely claims hard 17 vs 10 is a late surrender (EV -0.42 beats -0.50).
      4. `blackjack-11-vs-ace-hit`: contradicts `blackjack-11-vs-10-double` on H17 (claims 11 vs A stays a hit under H17).
      5. `blackjack-13-vs-2-stand`: claims ten-value cards are "five ranks out of thirteen" and 13 busts on "six ranks" (actually 4 and 5).
      6. `blackjack-soft-18-vs-9`: says ace drops to 1 "so the hand stays soft" (it becomes hard).
      7. `baccarat-player-draws-on-five`: says 1.06% house edge is "before commission" (it's after 5% commission).
      8. `free-daily-poker-drill`: says "Chicago calendar day" (engine uses local midnight).
      9. `holdem-flush-draw-turn-odds`: says "your two, the board's four, and the turn" (counts 7 cards instead of 6).
      10. `blackjack-15-vs-10-hit`: self-contradictory surrender FAQ + inconsistent 21% vs 23% dealer-10 bust rate.
    - **Fix:** Fix all 10 entries in `scripts/scenarios.mjs` and rebuild guides (`build-scenarios.mjs` + `build-index.mjs`), preserving `test/release/seo.test.js` date constraints where applicable.

65. **[HIGH] Contradictory Free vs Pro Copy, `pro.html` Packaged in `dist/web/pro.html` & Itch ZIP Leak**
    - **Location:** `scripts/build.mjs:19, 50`, `scripts/build-itch.mjs:12-16, 59`, `public/llms.txt`, `public/llms-full.txt`, `web/*.html`, `README.md`
    - **Fix:** Stop copying `pro.html` to `dist/web/pro.html` (keep canonical `/pro/` only if shipped, or exclude from SW precache); strip `pro/`, `about/`, `robots.txt`, `llms*.txt`, `sw.js`, `og.png`, and IndexNow key from `build-itch.mjs`.

### Medium & Low

66. **[MEDIUM] Broken dead script `scripts/sprite-preview.mjs`** (imports non-existent `../web/sprites.js`).
67. **[MEDIUM] Unescaped `&` in `href` across 47 guides & top-level side effects in `scripts/build-scenarios.mjs:197, 222-370`**.
68. **[MEDIUM] SW precaches `src/*.bend` & unused build artifacts (`scripts/build.mjs:19-46, 78-90`)**.
69. **[MEDIUM] Cohort maturity off-by-one & numerator/denominator mismatch in `scripts/check-reddit.mjs:39-46, 99-122`**.
70. **[MEDIUM] `scripts/build-index.mjs:11, 75, 109, 122`** — Hardcoded `UPDATED`, never updates `llms-full.txt` date, UTF-16 vs UTF-8 length check, mid-word domain truncation (`playpokergy…`).
71. **[MEDIUM] Duplicated quiz video scripts (`scripts/{baccarat,blackjack,holdem}-quiz-video.mjs`)** — 40 lines duplicated verbatim, hardcoded port `19441`, bypasses `scripts/lib/chromium.mjs`, top-level side effects, copy-pasted Blackjack cards in Baccarat/Hold'em scripts.
72. **[MEDIUM] Duplicated Chromium launch boilerplate, leaked temp dirs/processes & hardcoded ports across `og-image.mjs`, `screenshots.mjs`, `push-browser-test.mjs`, `reminder-browser-test.mjs`, `itch-browser-test.mjs`, `videopoker-browser-test.mjs`, `test-all.mjs`**.
73. **[LOW] Dead code in `scripts/pro-packs/generate.mjs`, `analytics-report.mjs:655` column alignment, `validate-return.js` `n <= 1` guard, `revenue-model.mjs` `fileURLToPath`**.

---

## Subsystem 5: Tests & CI/CD (`test/`, `.github/workflows/`)

### Critical

74. **[CRITICAL] `.github/workflows/test.yml:118-125` Aggregator Job Bypass**
    - **Evidence:** `test` job lacks `if: always()` and explicit `needs.*.result` validation. When any upstream job fails, `test` is marked `skipped`, which GitHub branch protection treats as passing.
    - **Fix:** Add `if: always()` and fail if any `needs.*.result !== 'success'`.

### High

75. **[HIGH] `.github/workflows/indexnow.yml:8-26` Fires on Skipped Deploys & Checks Out `main`**
    - **Fix:** Gate IndexNow on actual deployment (or check `build-info.json` SHA) and check out `github.event.workflow_run.head_sha`.
76. **[HIGH] `.github/workflows/deploy.yml:25-27` Exposes Production Cloudflare Secrets to `npm ci` & `Live check`**
    - **Fix:** Scope `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` strictly to `gate` and `Deploy` steps.
77. **[HIGH] `.github/workflows/test.yml:107-108` Unverified `curl | sh` Remote Pipe for Bend**
    - **Fix:** Document/pin release artifact with checksum verification and cache `~/.bend`.
78. **[HIGH] `test/worker-pro.test.js` Missed Worker↔Client Pro Code Mismatch & Left Most of `worker/pro.js` Untested**
    - **Fix:** Add end-to-end webhook -> restore -> `verifyProCode` test plus coverage for all branches.
79. **[HIGH] `test/coach-meter.test.js:13-14` Duplicate Assertion**
    - **Fix:** Assert count `>= 3` across all games rather than running the same regex twice.

### Medium & Low

80. **[MEDIUM] Tautological & latent-bug tests (`test/rpg.test.js:72`, `test/push.test.js:89`, `test/posthog-loader.test.js:136`, `test/release/assets.test.js:26`)**.
81. **[MEDIUM] Flaky test patterns:** DST/local-TZ coupling in `test/daily.test.js:124`, midnight race in `test/practice.test.js:332`, unseeded `Math.random` in `test/baccarat.test.js`, `test/drills.test.js`, `test/reel-clips.test.js`, workspace mutation in `test/release/build.test.js:10`, global mock leaks in `haptics`/`posthog-loader`/`push-events` tests.
82. **[MEDIUM] Workflow hardening (`deploy.yml:105` `grep` under `-eo pipefail`, direct `${{ }}` shell interpolation, missing `test:itch:cross-site` in CI, unpinned actions)**.
83. **[LOW] Dead imports & unused `GOLDEN` array in `test/blackjack-helpers.mjs`, `test/audio.test.js`, `test/links.test.js`, `test/rpg.test.js`**.

---

## Subsystem 6: Repo Hygiene, Documentation & Bloat

- **`docs/` accounts for 71.42 MiB (91.8% of the tracked working tree)**:
  - **4 `.mp4` videos (37.39 MiB)** in `docs/reviews/2026-11-05-claude-video-test/` and `docs/reviews/2026-11-14-batch/` — 0 code/test references.
  - **58 video contact-sheet PNGs (21.15 MiB)** + **13 copy-pasted `render*.py` scripts** in `docs/video/renders-*/` and `docs/reviews/`.
  - **35 mockup PNGs + duplicate font/webp + 5 prototype scripts (9.50 MiB)** in `docs/design/mockups-*/`.
  - **8 DeepSeek QA PNGs (1.97 MiB)** in `docs/deepseek-results/`.
  - **7 unreferenced `web/shot-*.png` screenshots (3.35 MiB)** — excluded from builds and asserted absent in `dist/`.
  - **62 historical agent dispatch logs** (`beam-results/`, `claude-results/`, `claude-tasks/`, `deepseek-results/`, `wren-results/`), **484 KiB `PokerGymControlDoc.md`**, **364 KiB `automation/PROGRESS.md`**, retired automation scripts, stray `design/` dir, and 5 historical root `.md` files (`LAUNCH.md`, `MARKETING.md`, `SCORECARD.md`, `plan.md`, `content-seeds.md`).
- **Hard Guardrail — DO NOT MOVE/DELETE:**
  - `docs/analytics-events.md` (read at runtime by `test/analytics.test.js:326`).
  - `data/pro-packs/*.json`, `public/{robots.txt,sitemap.xml,llms.txt,llms-full.txt,guides/*}`, `wrangler.jsonc`, `PROOF.bend`, `LAWS.bend`, `test/fixtures/pro-test-keys.json`.
- **`.gitignore` bugs:** Unanchored `artifacts/` ignores `automation/artifacts/`; missing `*.mp4`, `*.mov`, `web/shot-*.png`, `repomix-output*.xml`, `*.log`, `__pycache__/`, `.DS_Store`.

---

## Confirmed Dead Code & Unused Exports Summary

- **`src/` unused imports:** `shuffle` (`src/games/holdem.js:1`), `GYMS` (`src/rpg/backup.js:2`).
- **`src/` dead no-op stubs:** `setHolds`/`toggleHold` in `baccarat.js`, `blackjack.js`, `holdem.js`; `clearCache` in `coach/holdem.js`, `coach/baccarat.js`.
- **`src/` unused exports:** `RANK_MIN`, `RANK_MAX`, `cardName`, `dealFrom` (`cards.js`); `MAX_SPLIT_DEPTH`, `hitEv`, `isBlackjack` (`coach/blackjack.js`); `pack`, `unpack`, `MIN_PAIR_RANK`, `payoutOfHand` (`coach/videopoker.js`); `PAY_TABLE`, `newShoe`, `shoeSize`, `canSplitHand`, `canDoubleHand`, `netFor` (`games/blackjack.js`); `PAY_TABLE` (`games/holdem.js`); `GAME`, `WIN_LABEL`, `PAY_TABLE`, `PAY_LABEL`, `winCodeFor`, `pays` (`games/videopoker.js`); `STATS` (`classes.js`); `DAILY_LAUNCH_KEY`, `keyToDay`, `hashSeed`, `dailyPlanV2` (`daily.js`); `drillScenario` (`drills.js`); `OPTION_KEYS` (`keys.js`); `LESSONS` (`lessons.js`); `SITE_ORIGIN`, `APP_URL` (`links.js`); `correctXp`, `REST_COOLDOWN_DAYS`, `dailyResults`, `MASTERY_FLOOR`, `MASTERY_TIERS`, `masteryUnlocked`, `MISTAKE_CAP`, `REVIEW_INTERVALS`, `REVIEW_SCORE_BONUS`, `validDayKey` (duplicate of `dayKey`), `MISTAKE_TYPES`, `validMistakeType` (`state.js`).
- **`web/` dead code:** `startLesson`/`paintLessonPage`/`advanceLesson`/`#scr-lesson`, `applyPalette`, unused `inviteUrl`/`streak`/`cardRetry`, `web/push.js:permission`, dead CSS vars/rules, broken `character-gallery.html` & `harness.html`, unused `web/mascot.webp`, `web/coach-shot.webp`, `web/icon-maskable.svg`, `web/fonts/Sora-LatinExt.woff2`.
- **`worker/` dead code:** `text()` and unused `extraHeaders` param in `worker/pro.js:10, 17-19`; unused export `tierForKofi` (`worker/pro.js:121`), `DATASET` (`worker/count.js:49`), `POSTHOG_REGION` (`worker/proxy.js:12`).
- **`scripts/` dead code:** `scripts/sprite-preview.mjs` (imports missing `../web/sprites.js`), unused helpers in `scripts/pro-packs/generate.mjs`.

---

## Modularization Plan (`web/app.js` & `scripts/itch-browser-test.mjs`)

Because 6 unit test files (`test/analytics.test.js`, `test/coach-meter.test.js`, `test/game-flow-guards.test.js`, `test/hand1-visibility.test.js`, `test/playtest-20261120-copy.test.js`, `test/tip.test.js`) assert exact regexes and function-boundary slices directly against `web/app.js` source text, a big-bang rewrite of `web/app.js` carries unnecessary regression risk.

### Safe Immediate Extraction (Done/Feasible in Phase 3)
1. **`scripts/lib/quiz-video.mjs`**: Extract the 40+ lines of duplicated Chromium/CDP/ffmpeg slide rendering from `baccarat-quiz-video.mjs`, `blackjack-quiz-video.mjs`, and `holdem-quiz-video.mjs`, backed by `scripts/lib/chromium.mjs`.
2. **`scripts/lib/chromium.mjs`**: Consolidate `og-image.mjs`, `screenshots.mjs`, and shared HTTP server / CDP helpers to eliminate hardcoded ports and leaked processes.
3. **`web/vp-worker-client.js`**: Safe, zero-test-conflict extraction of Video Poker worker lifecycle (`vpKickoff`, `vpBest`) with single persistent `onmessage`/`onerror` handling (fixes H5 cleanly, added to `scripts/build.mjs` allowlist).

### Deferred Structural Refactor Plan
1. **Replace source-regex unit tests on `web/app.js` with behavioral DOM/module tests** (unlocks safe extraction of `renderSessionSummary`, `startDaily`, `settleHand`, and `startGym`).
2. **Extract `web/app.js` (3,269 lines) into 6 focused modules:**
   - `web/state-store.js` — Unified screen & session state with central `navigate(screen)` timer/flag cleanup.
   - `web/daily-share.js` — Daily share card canvas renderer, share copy, and calendar `.ics` builder.
   - `web/review-screen.js` — Spaced-repetition mistake review screen controller.
   - `web/recap-view.js` — Post-session recap, push opt-in, and install button controller.
   - `web/battle-view.js` — Stateless card, paytable, gauge, typewriter, and scene-flash DOM helpers.
   - `web/games/{videopoker,blackjack,baccarat,holdem}.js` — Per-game adapters replacing the 6 `if (gameId === ...)` dispatch chains.
3. **Modularize `scripts/itch-browser-test.mjs`:**
   - Move zip extraction & ephemeral static server into `scripts/lib/http-server.mjs`.
   - Split the 4 modes (`embed`, `offline`, `storage:denied`, `storage:quota`) into dedicated scenario functions sharing one CDP session helper so each mode can run in parallel without port `18997` collisions.
