# Play Poker Gym

[Play free in the browser](https://playpokergym.com/web/) · [Daily Drill](https://playpokergym.com/web/?daily=1) · [Strategy Guides](https://playpokergym.com/guides/) · [Feedback & Issues](https://github.com/MeepTheTendie/pokergym/issues/1)

**Play Poker Gym** is a zero-signup, offline-capable browser trainer for casino card games. Players play short five-hand sessions, a shared Daily Drill across all four games, or 10-hand gym challenges, with every decision graded against exact expected-value (EV) coaches and missed spots resurfaced on a local spaced-repetition schedule.

> **Disclaimer:** Learning optimal strategy lowers the house edge under standard rules; it never beats it. Play Poker Gym is for education and practice only — no real-money wagering, no accounts, and no ads.

---

## Games & Coaches

| Game | Rules / Variants | Coach Engine |
|---|---|---|
| **Video Poker** | Jacks or Better (9/6), Bonus Poker (8/5), Double Double Bonus (9/6), Full-Pay Deuces Wild | Exact 32-hold draw enumeration (`src/coach/videopoker.js`, off-main-thread via `web/vp-coach-worker.js`) |
| **Blackjack** | 6-deck shoe, S17, DAS, 3:2 blackjack, peek, up to 4 hands, no surrender | Exact composition-dependent shoe DP (`src/coach/blackjack.js`) |
| **Baccarat** | 8-deck shoe, 5% Banker commission, 8:1 Tie, full third-card tableau | Exact outcome probabilities, house-edge & commission quizzes (`src/coach/baccarat.js`) |
| **Texas Hold’em** | 7-card best-five hand reading | Exact C(7,5) hand evaluator (`src/evaluate.js`, `src/coach/holdem.js`) |

**Key features:**
- **Daily Drill** (`?daily=1`): 5 deterministic hands across all four games per local calendar day, with local streak tracking and shareable score grids.
- **Spaced-Repetition Mistake Notebook**: Missed hands capture exact answer keys and return on a `1 → 2 → 4 → 8 → 16` day schedule.
- **Offline-First & Portable**: Service worker (`scripts/offline-worker.js`) caches the trainer for offline play; `npm run build:itch` builds a standalone portable ZIP.
- **Local Saves & Manual Backup**: Progress is stored locally in `localStorage` with validated JSON backup/restore (`src/rpg/backup.js`).
- **Optional Web Push Reminders**: Opt-in daily reminder via Cloudflare Worker + KV (`worker/push.js`), with RFC 8291 encryption and VAPID signing.

---

## Repository Architecture

```text
├── src/                    # Zero-dependency pure ESM core (shared by browser, tests & scripts)
│   ├── cards.js            # Deck, ranks, suits, seeded PRNG
│   ├── evaluate.js         # 5-card and 7-card poker hand evaluator
│   ├── evaluate.bend       # Formal Bend reference for hand evaluation
│   ├── videopoker-win.bend # Formal Bend reference for non-wild video poker wins
│   ├── games/              # Pure game state engines (videopoker, blackjack, baccarat, holdem)
│   ├── coach/              # Exact EV / rules coaches + explanation generators
│   ├── rpg/                # Saves, backups, daily drill, drills, analytics, links, pro verification
│   └── ui/                 # Pure UI math helpers (ev-copy, viewport reveal)
├── web/                    # Browser application (HTML, CSS, vanilla ESM JS, fonts, portraits)
│   ├── app.js              # Main SPA trainer controller
│   ├── vp-worker-client.js # Persistent Web Worker client for video poker EV
│   ├── audio.js            # Zero-asset Web Audio synthesizer (music + SFX)
│   ├── index.html          # Trainer app (/web/)
│   ├── landing.html        # Homepage (/)
│   ├── about.html          # About page (/about/)
│   ├── privacy.html        # Privacy & analytics disclosure (/web/privacy)
│   └── pro.html            # Unpublished Gym Pro preview (/pro/, noindex)
├── worker/                 # Cloudflare Worker edge layer
│   ├── index.js            # Routing, canonical www→apex redirect, visit counting, daily push cron
│   ├── security.js         # Shared CSP, HSTS, and response headers (Worker + dist/_headers)
│   ├── proxy.js            # First-party PostHog reverse proxy (/ingest/*)
│   ├── push.js             # Web Push VAPID + RFC 8291 encryption + P-256 validation
│   ├── pro.js              # Ko-fi webhook + Ed25519 entitlement signing (returns 503 until configured)
│   └── count.js            # Privacy-friendly Analytics Engine visit bucketing
├── public/                 # Static SEO guides (53 pages), sitemap.xml, robots.txt, llms*.txt
├── data/pro-packs/         # Engine-generated practice pack JSON datasets (4 packs × 20 spots)
├── scripts/                # Build, guide generation, Bend verification, analytics & browser tests
├── test/                   # Node built-in test runner suite (unit + release tests)
├── docs/                   # Live documentation + docs/archive/ for historical agent logs
├── LAWS.bend / PROOF.bend  # Formal Bend verification laws and proofs
└── wrangler.jsonc          # Cloudflare Workers + Assets deployment configuration
```

---

## Local Development, Build & Test Commands

Requires **Node.js 20+** (CI runs **Node 24**). Zero runtime dependencies; `wrangler` is the only devDependency.

### Development & Build
```bash
npm run serve          # Serve workspace locally on http://127.0.0.1:8899
npm run build          # Build production site into dist/ (includes sw.js & _headers)
npm run preview        # Build and run locally with Wrangler
npm run build:guides   # Regenerate all scenario guides, sitemap.xml, llms.txt & llms-full.txt
npm run build:itch     # Package standalone portable HTML5 ZIP in artifacts/pokergym-itch.zip
```

### Testing
```bash
npm test                     # Unit test suite (test/*.test.js)
npm run test:release         # Build, asset, OG image, and SEO release tests
npm run test:unit-release    # Both unit and release suites (fast, no browser required)
npm run test:browser-core    # Headless Chromium: analytics, reminder, push, video poker
npm run test:browser-offline # Headless Chromium: itch embed + offline cache
npm run test:browser-storage # Headless Chromium: storage denied/quota + weekly pack
npm run test:installability  # Headless Chromium: PWA manifest & installability checks
npm run test:all             # Full unit + release + headless Chromium suite
```

### Bend Formal Verification (Optional Dev Tool)
The runtime stays pure JavaScript so the app works offline in any browser. Core hand evaluation and non-wild video poker win classification also have reference implementations in [Bend](https://github.com/bendlang/bend):

```bash
npm run bend:check       # Type-check src/evaluate.bend
npm run bend:verify      # Compile evaluate.bend to JS and diff 5,000 random hands vs src/evaluate.js
npm run bend:verify:vp   # Compile videopoker-win.bend and diff 6,000 hands vs src/games/videopoker.js
npm run bend:proofs      # Check formal laws in LAWS.bend / PROOF.bend
```

Bend is optional locally (`bend:verify*` skips gracefully if `bend` is not installed) and runs in CI (`.github/workflows/test.yml`).

---

## Deployment & Operations

- **Hosting:** Cloudflare Workers + Static Assets (`wrangler.jsonc`), serving `playpokergym.com` (with `www.` permanently redirected to apex).
- **CI/CD:**
  - `.github/workflows/test.yml` runs `unit-release`, `browser-core`, `browser-offline`, `browser-storage`, and `bend` in parallel on every PR and push to `main`.
  - `.github/workflows/deploy.yml` builds and deploys via `npm run deploy` only after `tests` passes on `main`, then verifies `/build-info.json` and live HTTP 200 checks on `/`, `/web/`, and `/guides/`.
  - `.github/workflows/indexnow.yml` notifies IndexNow engines when a newly deployed commit is live.
- **Analytics & Privacy:** First-party PostHog analytics + masked session replays proxied via `/ingest/*`, plus aggregate visit counting in Cloudflare Analytics Engine (`worker/count.js`). Owner-only reporting scripts:
  - `npm run report` — authoritative America/Chicago product funnel & retention report (see [`docs/analytics-metrics.md`](docs/analytics-metrics.md) and [`docs/analytics-events.md`](docs/analytics-events.md)).
  - `npm run stats` — Cloudflare Analytics Engine + PostHog summary.
  - `npm run check:reddit` — first-touch cohort retention check.
- **Maintenance & Archive:** See [`docs/SUNSET.md`](docs/SUNSET.md), [`docs/architecture/MAINTAINABILITY.md`](docs/architecture/MAINTAINABILITY.md), [`AUDIT_REPORT.md`](AUDIT_REPORT.md), and [`CHANGELOG_CLEANUP.md`](CHANGELOG_CLEANUP.md). Historical multi-agent logs are archived under `docs/archive/`.
