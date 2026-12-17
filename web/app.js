import { feedbackDraft } from './feedback.js';
import { SUIT_GLYPH, SUIT_NAME, rankLabel, cardLabel } from '../src/cards.js';
import { CATEGORY_LABEL } from '../src/evaluate.js';
import {
  newRound as newVpRound, toggleHold, setHolds, draw as drawRound,
  VARIANTS, variantById, DEFAULT_VARIANT, rowForWin,
} from '../src/games/videopoker.js';
import { reasonFor } from '../src/coach/videopoker-reason.js';
import {
  newRound as newBjRound, legalActions, sumHand, outcomeLabel,
  hit as bjHit, stand as bjStand, double as bjDouble, split as bjSplit,
} from '../src/games/blackjack.js';
import { bestAction as bjBest, ACTION_LABEL } from '../src/coach/blackjack.js';
import { bestBet as bacBest, quizFor } from '../src/coach/baccarat.js';
import { newRound as newHeRound } from '../src/games/holdem.js';
import { playsBestFive, bestFiveQuiz } from '../src/coach/holdem.js';
import { CLASSES, STAT_LABEL } from '../src/rpg/classes.js';
import { GYMS, GYM_BY_ID, gymForClass } from '../src/rpg/gyms.js';
import { lessonFor, lessonTips, hasCompletedLesson, markLessonDone } from '../src/rpg/lessons.js';
import {
  createProfile, applyResult, awardBadge, canBattle, canPractice, canTrain, levelFromXp,
  serialize, deserialize, sanitizeProfile, handDifficulty, recordMistake,
  localDayKey, beginSession, scoreSession, SESSION_HANDS,
  completeDaily, dailyOf, dailyCompleted, setDailyProgress,
} from '../src/rpg/state.js';
import {
  dailyKey, dailyNumber, seededRng as dailySeedRng, DAILY_HANDS, dayGap,
  dailySession, formatDailyCountdown,
} from '../src/rpg/daily.js';
import { parseEntryParams, isSharedDayCurrent, cleanEntrySearch, newShareId } from '../src/rpg/links.js';
import { keyAction, shouldIgnoreKey } from '../src/rpg/keys.js';
import { battleMessage } from '../src/rpg/battle-copy.js';
import { createAnalytics } from '../src/rpg/analytics.js';
import { captureDrillPlan, restoreDrillPlan, BLACKJACK_DRILLS, findDrill, drillPlanStartingWith } from '../src/rpg/drills.js';
import { reelClipFor } from '../src/rpg/reel-clips.js';
import { revealDelta } from '../src/ui/reveal.js';
import { resultPerDollar, returnPerDollar, blackjackCorrection } from '../src/ui/ev-copy.js';
import { drawArt } from './characters.js';
import { vpKickoff, vpBestFor } from './vp-worker-client.js';
import audio from './audio.js';
import haptics from './haptics.js';
import {
  endSentence, betterPlay, goodRead, coachVerdictCopy,
  formatDailyHandLabel, coachStatusFor, buildAdviceFor, bjSituationType,
} from './ui/battle-games.js';
import { renderSessionSummary as renderSessionSummaryView, sessionStreak } from './ui/recap.js';
import { renderReviewCard as renderReviewCardView, openReview as openReviewView } from './ui/review.js';
import {
  computeToday as computeTodayModel, renderMap as renderMapView, shareDaily as shareDailyView, dailyShareText,
} from './ui/map.js';
import { wireBackupControls, showProRestoreUI as showProRestoreUIView } from './ui/backup-pro.js';

const SAVE_KEY = 'pokergym:save:v1';
const HANDS_TO_WIN = 10;
const PASS_RATE = 0.7;
// START TRAINING is the primary path: it quietly becomes this trainer and drops
// the player straight into five hands of blackjack. CHOOSE STYLE stays one tap
// away for anyone who wants to pick a different class first.
const DEFAULT_CLASS = 'dealer';

const HAND_TITLE = {
  videopoker: 'Your hand',
  blackjack: 'The table',
  baccarat: 'The shoe',
  holdem: 'The table',
};
const TRAINING_LABEL = {
  videopoker: 'Jacks or Better', blackjack: 'Blackjack',
  baccarat: 'Baccarat', holdem: 'Hold’em hand reading',
};

const el = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString('en-US');
// Some authored drill labels are stored in caps. Display them as a sentence
// without changing the data other screens and tests key off.
const sentence = (text) => {
  const value = String(text ?? '').toLocaleLowerCase();
  return value ? value[0].toLocaleUpperCase() + value.slice(1) : value;
};
// Lesson lines are authored in caps for the old pixel screens. As coach tips in
// the redesigned card they read as shouting, so tips show them as prose.
const prose = (text) => String(text ?? '')
  .toLocaleLowerCase()
  .replace(/(^|[.!?]\s+)([a-z])/g, (_, lead, ch) => lead + ch.toLocaleUpperCase())
  .replace(/\bi\b/g, 'I');
// JavaScript motion (typing, smooth scroll, floats) defers to the CSS
// prefers-reduced-motion rules so the setting is honoured by both layers.
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function storageWarning() {
  el('saveStatus').hidden = false;
  el('saveStatus').textContent = 'Progress is not saving. Browser storage is blocked or full. You can still practise in this tab. Prepare a backup below before closing or reloading; open the standalone game if embedded storage is blocked.';
}
let profile = null;
// Blocked storage (privacy modes, third-party iframes) throws on access; read as unset.
function storedFlag(key) { try { return localStorage.getItem(key); } catch { return null; } }
try { profile = sanitizeProfile(deserialize(localStorage.getItem(SAVE_KEY))); }
catch { storageWarning(); }
let pendingClass = null;
let becomeArmed = false; // BECOME asks for a second tap before replacing an existing save
let round = null;
let advice = null;
let gameId = 'videopoker';
let vpVariantId = DEFAULT_VARIANT.id; // pay table the video poker trainer grades against
const vpVariant = () => variantById(vpVariantId);
// The table the paytable panel shows: a hand already drawn keeps the table it was
// dealt under, so the highlighted row always matches the payout it actually paid.
const activePaytable = () =>
  (round && round.game === 'videopoker' ? variantById(round.variantId) : vpVariant());
let handDone = false;
let acted = false; // the player has made a decision this hand (reveals the coach meter)
let autoAdvanceTimer = null;
let recapInstallListener = null;

function vpBest() {
  return vpBestFor(round);
}
let firstDecisionStart = 0;   // performance.now() when the session's first hand was dealt
let firstDecisionEmitted = false;
let decisions = [];   // blackjack: one entry per action taken this round
let picked = new Set(); // hold'em: indices into round.hand7
let handsWon = 0;
let handsAtGym = 0;
let awaitingBadge = false;
let shortSession = false;
let tutorialTips = []; // first-session lesson tips, shown one per hand after hands 1-4
let newDeal = false;   // cards stagger in on a fresh deal only
let holeShown = false; // blackjack: the dealer hole card has flipped face up
let sessionBest = 0;   // best streak reached in the current five-hand session
let sessionMistakes = []; // misses recorded this session, for the end-of-session summary
let sessionResults = []; // per-hand boolean results in the current five-hand session
let coachedHand = false; // the coach was opened this hand, so it cannot score or count
let dailyMode = false;
let dailyRun = null; // { key, plan, number, index, results, scored, finished }
let holdHintShown = false; // one-time first-hand hint for video poker holds
let holdHintTimer = null;
function cancelHoldHintTimer() {
  if (holdHintTimer) {
    clearTimeout(holdHintTimer);
    holdHintTimer = null;
  }
}
let drillMode = null; // 'master' | 'weak' | null — a rigged five-hand drill session
let drillHands = [];
let drillLabel = ''; // the situation name for the current drill hand
// The first hand is where a new player either acts or leaves. If nothing has
// been pressed six seconds after hand 1 is dealt, point at the legal controls
// once per device. It never fires again, and the first decision clears it.
const FIRST_NUDGE_KEY = 'pg_first_nudge_v1';
const FIRST_NUDGE_DELAY_MS = 6000;
let firstNudgeTimer = null;
const entryParams = parseEntryParams(location.search);
// A scenario link (?drill=<id>) names one authored hand, so a guide or video
// can land on the exact decision it promised instead of a random deal.
let requestedDrill = entryParams.drill ? findDrill(entryParams.drill) : null;
// A reel deeplink (?c=<clip>) deals the exact hand from a social video as hand 1.
let requestedReel = reelClipFor(entryParams.clip);
// Kept until the reel session actually starts, so a cancelled auto-start or a
// manual tap still deals the promised hand instead of falling back to a
// different session.
let pendingReel = requestedReel;
let autoStart = false;
let autoScheduled = false;
let requestedGym = GYMS.find(gym => gym.game === (entryParams.practice ?? requestedDrill?.game ?? requestedReel?.game)) ?? null;
// A shared Daily Drill link (?d=<n>) highlights today's drill when n is within
// one day of today's number; otherwise it is ignored silently. ref is read only
// to strip it: it is never stored (no localStorage, cookie or sessionStorage).
let sharedDaily = entryParams.daily || isSharedDayCurrent(entryParams.day, dailyNumber(dailyKey()));
// How a Daily Drill link reached us, for start_daily's `entry` property.
const dailyLinkEntry = entryParams.daily ? 'daily_link' : sharedDaily ? 'share_link' : null;
// The entry source for this page load, carried onto run-level events so starts
// and completions can be split by daily link, practice link, or direct.
const wantsProRestore = new URLSearchParams(location.search).get('pro') === 'restore';
const trainerEntry = wantsProRestore ? 'pro_restore' : (dailyLinkEntry ?? (requestedDrill ? 'drill_link' : requestedReel ? 'reel_link' : entryParams.practice ? 'practice_link' : 'direct'));
// Explicit entry links wait for a visible page before auto-starting. A real
// visitor gets the promised run after 1.5 s of visibility or on the first
// intentional tap/key; a hidden or inputless crawler never starts one.
const ENTRY_START_DELAY_MS = 1500;
// One meaning per event; see docs/analytics-events.md. The ref tag is the
// loader's snapshot (it also covers referrer fallback), else the parsed ?ref=.
const analytics = createAnalytics({
  send: (name, props) => window.trackEvent?.(name, props),
  ref: () => window.__pgAttribution?.ref ?? (entryParams.ref !== 'none' ? entryParams.ref : null),
});
let sessionToken = null; // live game_start run, closed by session_complete
let handNumber = 0;      // 1-based index of the hand being dealt in this run
let decisionsThisHand = 0;
// Hand-level events share the run token of their game_start/start_daily parent.
function handToken() { return dailyMode ? (dailyRun?.token ?? null) : sessionToken; }
function handMode() { return dailyMode ? 'daily' : shortSession ? (drillMode ?? 'session') : 'challenge'; }
function trackDecision(action) {
  clearFirstNudge();
  decisionsThisHand += 1;
  if (!firstDecisionEmitted && firstDecisionStart > 0 && decisionsThisHand === 1) {
    firstDecisionEmitted = true;
    analytics.firstDecision(dailyMode ? dailyRun?.token : sessionToken, {
      ms: Math.round(performance.now() - firstDecisionStart),
      game: gameId,
      mode: dailyMode ? 'daily' : (shortSession ? 'session' : 'challenge'),
    });
  }
  // The first decision marks the hand as started by the player; later
  // blackjack actions are counted in hand_complete.decisions instead.
  if (decisionsThisHand === 1) {
    analytics.decisionMade(handToken(), { handIndex: handNumber, action, mode: handMode() });
  }
}
if (['ref', 'd', 'daily', 'sh', 'pro'].some(k => new URLSearchParams(location.search).has(k))) {
  try { history.replaceState(history.state, '', location.pathname + cleanEntrySearch(location.search) + location.hash); } catch {}
}

function identifyProfile(p, extra = {}) {
  if (typeof window.pgIdentify !== 'function' || !p) return;
  window.pgIdentify({
    trainer_class: p.classId ?? null,
    level: levelFromXp(p.xp).level,
    hands_played: p.handsPlayed ?? 0,
    ...extra,
  });
}

function save() {
  if (!profile) return;
  try {
    localStorage.setItem(SAVE_KEY, serialize(profile));
    el('saveStatus').hidden = true;
  } catch { storageWarning(); }
}

const mapCtx = () => ({
  el, fmt, getProfile: () => profile, setProfile: p => { profile = p; },
  save, renderSprite, startDaily, startGym, openReview, TRAINING_LABEL,
});
const reviewCtx = () => ({
  el, getProfile: () => profile, setProfile: p => { profile = p; }, save, show,
});
const recapCtx = () => ({
  el, getProfile: () => profile, setProfile: p => { profile = p; },
  save, gymId, sessionToken, sessionResults, sessionBest, sessionMistakes,
  analytics, openReview, startDaily, startGym,
  clearDailyRun: () => { dailyMode = false; dailyRun = null; },
  dailyShareText,
  getRecapInstallListener: () => recapInstallListener,
  setRecapInstallListener: fn => { recapInstallListener = fn; },
});
const backupCtx = () => ({
  el,
  saveKey: SAVE_KEY,
  defaultClass: DEFAULT_CLASS,
  getProfile: () => profile,
  setProfile: p => { profile = p; },
  save,
  applyPalette,
  identifyProfile,
  reduceMotion,
  renderMap,
  show,
  onRestoreReset: () => {
    round = null;
    shortSession = false;
    dailyMode = false;
    dailyRun = null;
    awaitingBadge = false;
    drillMode = null;
    drillHands = [];
    cancelAutoAdvance();
    clearFirstNudge();
    cancelHoldHintTimer();
  },
});
wireBackupControls(backupCtx());

/* Music follows the screen. Every screen and every gym currently shares the
 * "vegas" piano-trio loop ("lounge" is still defined, to switch back); the
 * maps stay so a screen can get its own track later.
 * Nothing actually starts until the first click, because browsers will not
 * let an AudioContext run before a user gesture. */
const BATTLE_THEME = {
  pokergym: 'vegas',
  countyfair: 'vegas',
  villaoak: 'vegas',
  riverstone: 'vegas',
};
const AMBIENT = {
  'scr-title': 'vegas',
  'scr-class': 'vegas',
  'scr-map': 'vegas',
  'scr-review': 'vegas',
};

function show(id) {
  if (id !== 'scr-battle') {
    cancelAutoAdvance();
    clearFirstNudge();
    cancelHoldHintTimer();
    const holdHint = el('holdHint');
    if (holdHint) { holdHint.hidden = true; holdHint.style.visibility = ''; }
    const lineNode = el('masterLine');
    if (lineNode?._typer) { clearInterval(lineNode._typer); lineNode._typer = null; }
    dailyMode = false;
    dailyRun = null;
  }
  for (const s of document.querySelectorAll('.screen')) s.hidden = true;
  el(id).hidden = false;
  el('btnMap').hidden = !['scr-battle', 'scr-class'].includes(id) || !profile;
  el('btnTitle').hidden = !((id === 'scr-map' && profile) || (id === 'scr-class' && !profile));
  window.scrollTo(0, 0);
  audio.music(AMBIENT[id] ?? (id === 'scr-battle' ? (BATTLE_THEME[gymId] ?? null) : null));
}

/* ---------------- sprite: 48x48 outlined pixel portrait --------------------
 * The grids, palettes and drawing pipeline all live in sprites.js. This module
 * only picks which character to draw: the four trainers sit in class order,
 * the four gym masters are keyed by game id.
 */
const TRAINER_IDS = ['scholar', 'dealer', 'countess', 'grinder'];

function drawSprite(canvas, rampIndex) {
  drawArt(canvas, TRAINER_IDS[rampIndex] ?? 'scholar');
}

/* ---------------- dealer: the house character who talks you through a gym ----
 * One dealer per gym, the way a game corner has an attendant behind the counter.
 * Each gym master has its own 48x48 portrait in sprites.js, keyed by game id.
 */
function drawDealer(canvas, gymId) {
  drawArt(canvas, gymId);
}

function renderSprite(profileOrClass) {
  const id = typeof profileOrClass === 'string' ? profileOrClass : profileOrClass.classId;
  const idx = Math.max(0, CLASSES.findIndex((c) => c.id === id));
  const canvas = el('sprite');
  if (canvas) drawSprite(canvas, idx);
}

/* ---------------- palette ---------------------------------------------------
 * The chrome reads --gbc-0..3, --panel and --panel-2. Those come from
 * html[data-class], one set per trainer class, so picking a class repaints
 * the whole game in the same four ramps its sprite is drawn with.
 */
function applyPalette(classId) {
  const root = document.documentElement;
  if (classId) root.dataset.class = classId;
  else delete root.dataset.class;
}

/* ---------------- sound ----------------------------------------------------
 * Browsers refuse to start an AudioContext before a user gesture, so the
 * context opens on the first click or keypress and any track show() already
 * asked for begins then. The switch itself is persisted next to the save.
 */
// Sound controls initialize in sound-controls.js, before the atlas is ready.
el('btnMap').onclick = () => { dailyMode = false; dailyRun = null; renderMap(); show('scr-map'); };
el('btnTitle').onclick = () => { dailyMode = false; dailyRun = null; initTitle(); };

/* ---------------- title ---------------- */
// A brand-new visitor (no save, no link that promised something specific) gets
// one action that deals a blackjack hand straight away. No resume control, no
// style picker, no game menu: the data showed most visitors left before their
// first hand, so the first screen asks for nothing but one tap.
function isFirstVisitScreen() {
  return !profile && !sharedDaily && !requestedGym;
}
function initTitle() {
  const firstVisit = isFirstVisitScreen();
  // Never show a disabled-looking resume button: hide it until there is a save.
  el('btnContinue').hidden = !profile;
  el('btnContinue').disabled = !profile;
  el('btnNew').hidden = firstVisit;
  el('btnStart').textContent = firstVisit ? 'Deal my first hand' : 'Start training';
  el('scr-title').classList.toggle('first-visit', firstVisit);
  // Without a save the daily is reachable only from a shared link (option a).
  // The Daily Drill is the built-in reason to come back; show it to everyone,
  // including first-time visitors with no save. The onclick path below creates
  // a profile on tap, so no save is required to start it.
  el('btnDaily').hidden = false;
  const key = dailyKey();
  const number = dailyNumber(key);
  const done = profile && dailyCompleted(profile, key);
  const streak = profile?.daily?.streak ?? 0;
  const progress = profile?.daily?.progress;
  const partial = progress?.key === key ? Math.max(0, Math.min(DAILY_HANDS, progress.index ?? 0)) : 0;
  if (sharedDaily) {
    el('btnDaily').textContent = profile
      ? `Play today’s Daily Drill #${number}${done ? ' ✓' : ''}${streak > 0 ? ` · ${streak}-day streak` : ''}`
      : `Play today’s Daily Drill #${number}`;
  } else if (profile) {
    el('btnDaily').textContent = done
      ? `Daily Drill #${number} ✓${streak > 0 ? ` · ${streak}-day streak` : ''}`
      : `Play today’s Daily Drill #${number}${streak > 0 ? ` · ${streak}-day streak` : ''}`;
  } else {
    el('btnDaily').textContent = `Play today’s Daily Drill #${number}`;
  }
  if (partial > 0 && !done) {
    el('btnDaily').textContent = `Resume Daily Drill #${number} · ${partial} of ${DAILY_HANDS} done`;
  }
  // Weak-spot nudge: one tap into the blackjack mistakes you have actually made.
  const weakBtn = el('btnPracticeMisses');
  if (weakBtn) {
    const bjMisses = (profile?.mistakes ?? []).filter(m => m.game === 'blackjack');
    const hasMisses = bjMisses.length > 0 && !requestedGym;
    weakBtn.hidden = !hasMisses;
    if (hasMisses) {
      weakBtn.textContent = `Practice my mistakes (${bjMisses.length})`;
      weakBtn.onclick = () => {
        const gym = GYMS.find(g => g.game === 'blackjack');
        if (!gym || !profile) return;
        if (profile.activeSession && profile.activeSession.gymId !== gym.id) {
          profile = { ...profile, activeSession: null };
        }
        profile = beginSession(profile, gym.id);
        save();
        startGym(gym, true, 'weak');
      };
    }
  }
  const card = el('trainerCard');
  if (card && profile) {
    const badges = profile.badges?.length ?? 0;
    const streak = profile.daily?.streak ?? 0;
    const lvl = levelFromXp(profile.xp).level;
    const playStreak = sessionStreak(profile);
    card.textContent = `Level ${lvl} · ${badges} of 4 badges · ${profile.handsPlayed ?? 0} hands played`;
    const streakLine = el('playStreakLine');
    if (streakLine) {
      if (playStreak > 0) {
        streakLine.textContent = `🔥 ${playStreak}-day streak — play tomorrow to make it ${playStreak + 1}`;
        streakLine.hidden = false;
      } else {
        streakLine.hidden = true;
      }
    }
    card.hidden = false;
  } else if (card) {
    card.hidden = true;
  }
  // Practice wins for routing: with ?practice= the start button stays primary.
  const promoteDaily = sharedDaily && !requestedGym;
  el('btnDaily').classList.toggle('primary', promoteDaily);
  el('btnStart').classList.toggle('primary', !promoteDaily);
  const row = el('btnStart').parentElement;
  if (promoteDaily) row.insertBefore(el('btnDaily'), row.firstElementChild);
  else row.appendChild(el('btnDaily'));
  const invitation = el('practiceInvitation');
  invitation.hidden = !requestedGym;
  if (requestedGym) {
    const unfinished = profile?.activeSession;
    invitation.textContent = unfinished && unfinished.gymId !== requestedGym.id
      ? `Your unfinished ${TRAINING_LABEL[GYM_BY_ID[unfinished.gymId].game]} session will resume first. All four games are available on the home screen.`
      : `Five-hand ${TRAINING_LABEL[requestedGym.game]} practice. Choose a playing style or continue your save to start.`;
  }
  drawArt(el('titleTrainer'), profile?.classId ?? 'grinder');
  applyPalette(profile?.classId ?? null);
  show('scr-title');
}
function enterTraining() {
  if (requestedGym) {
    // A named scenario or reel deeplink always wins over a resumed session, so
    // the link cannot land on a different game than the one it promised.
    const gym = (requestedDrill || requestedReel) && requestedGym
      ? requestedGym
      : GYM_BY_ID[profile.activeSession?.gymId] ?? requestedGym;
    const scenario = requestedDrill && requestedDrill.game === gym.game ? requestedDrill : null;
    const reel = (requestedReel || pendingReel) && (requestedReel || pendingReel).game === gym.game
      ? (requestedReel || pendingReel) : null;
    requestedGym = null;
    if (reel) { requestedReel = null; pendingReel = null; }
    if (scenario || reel) {
      // A targeted link always opens fresh on the promised hand, even when an
      // unfinished session exists, so the page and the deal cannot disagree.
      profile = { ...profile, activeSession: {
        gymId: gym.id, played: 0, optimal: 0, dealt: 0, startedAt: new Date().toISOString(),
        ...(reel ? { reelClip: reel.clip } : {}),
      } };
    } else {
      profile = beginSession(profile, gym.id);
    }
    save();
    startGym(gym, true, scenario ? 'master' : null);
    return;
  }
  renderMap(); show('scr-map');
}
el('btnContinue').onclick = enterTraining;
el('btnDaily').onclick = () => {
  // A new visitor from a shared link: create the local profile on tap, exactly
  // as START TRAINING does, then go straight into the daily.
  if (!profile) {
    profile = createProfile(DEFAULT_CLASS);
    profile.createdAt = new Date().toISOString();
    save();
    applyPalette(DEFAULT_CLASS);
    identifyProfile(profile);
  }
  const entry = sharedDaily ? (dailyLinkEntry ?? 'title') : 'title';
  sharedDaily = false;
  startDaily(entry);
};
el('btnReview').onclick = openReview;
el('btnReviewDone').onclick = () => { renderMap(); show('scr-map'); };
el('btnStart').onclick = startTraining;

function startTraining() {
  if (!profile) {
    profile = createProfile(DEFAULT_CLASS);
    profile.createdAt = new Date().toISOString();
    save();
    applyPalette(DEFAULT_CLASS);
    identifyProfile(profile);
  }
  if (requestedGym) { enterTraining(); return; }
  startDefaultSession();
}

function startDefaultSession() {
  if (profile.activeSession) { startGym(GYM_BY_ID[profile.activeSession.gymId], true); return; }
  const gym = GYMS.find(g => g.game === 'blackjack');
  profile = beginSession(profile, gym.id);
  save();
  startGym(gym, true);
}

el('btnNew').onclick = () => {
  pendingClass = null;
  applyPalette(profile?.classId ?? null);
  renderClassSelect();
  show('scr-class');
};

/* ---------------- class select ---------------- */
function updateClassSelection() {
  for (const card of el('classGrid').querySelectorAll('.class-card')) {
    card.setAttribute('aria-pressed', String(pendingClass === card.dataset.classId));
  }
}

function renderClassSelect() {
  const grid = el('classGrid');
  if (grid.children.length === CLASSES.length) {
    updateClassSelection();
    el('classDetail').hidden = true;
    return;
  }
  grid.innerHTML = '';
  for (const cls of CLASSES) {
    const gym = gymForClass(cls.id);
    const card = document.createElement('button');
    card.className = 'class-card';
    card.type = 'button';
    card.dataset.classId = cls.id;
    card.setAttribute('aria-pressed', String(pendingClass === cls.id));
    const nmSpan = document.createElement('span'); nmSpan.className = 'nm'; nmSpan.textContent = cls.name;
    const blSpan = document.createElement('span'); blSpan.className = 'bl'; blSpan.textContent = gym.name;
    const br = document.createElement('br');
    blSpan.append(br, document.createTextNode(cls.blurb));
    card.append(nmSpan, blSpan);
    const portrait = document.createElement('canvas');
    portrait.width = portrait.height = 48;
    portrait.className = 'class-portrait';
    portrait.setAttribute('aria-hidden', 'true');
    drawArt(portrait, cls.id);
    card.prepend(portrait);
    card.onclick = () => { pendingClass = cls.id; applyPalette(cls.id); updateClassSelection(); showClassDetail(cls); };
    grid.appendChild(card);
  }
  el('classDetail').hidden = true;
}

function showClassDetail(cls) {
  const gym = gymForClass(cls.id);
  becomeArmed = false;
  el('btnBecome').textContent = 'Choose this style';
  el('classDetailName').textContent = cls.name;
  el('classDetailText').textContent = `${gym.name} is your first gym. ${cls.perk} ${cls.blurb}`;
  const stats = el('classDetailStats');
  stats.innerHTML = '';
  for (const key of ['focus', 'nerve', 'read']) {
    const b = document.createElement('div');
    b.className = 'badge';
    b.style.width = 'auto';
    b.style.padding = '4px 6px';
    b.style.fontSize = '9px';
    const base = 1 + (cls.biases[key] ?? 0);
    const stars = '\u25c6'.repeat(base);
    const statLabel = document.createElement('span'); statLabel.className = 'stat-label'; statLabel.textContent = STAT_LABEL[key];
    b.append(statLabel, document.createTextNode(' ' + stars));
    stats.appendChild(b);
  }
  el('classDetail').hidden = false;
  el('classDetail').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'nearest' });
}

el('btnBack').onclick = () => {
  pendingClass = null;
  becomeArmed = false;
  applyPalette(profile?.classId ?? null);
  renderClassSelect();
};
el('btnBecome').onclick = () => {
  if (!pendingClass) return;
  // Replacing an existing save is destructive, so require a confirming second tap.
  if (profile && !becomeArmed) {
    becomeArmed = true;
    el('btnBecome').textContent = 'Replace your save?';
    el('classDetailText').textContent = 'This replaces your current player profile, level, badges, and record on this browser. Press again to confirm, or go back to keep your save.';
    return;
  }
  becomeArmed = false;
  profile = createProfile(pendingClass);
  profile.createdAt = new Date().toISOString();
  save();
  applyPalette(pendingClass);
  identifyProfile(profile);
  enterTraining();
};

el('btnShare').hidden = typeof navigator.share !== 'function';
el('btnShare').onclick = async () => {
  try {
    const shareId = newShareId();
    await navigator.share({ title: 'Play Poker Gym — free training demo', text: el('sharePreview').value });
    window.trackEvent?.('share', { channel: 'native' });
    window.trackEvent?.('share_click', { game: 'invite', channel: 'native', share_id: shareId });
    el('shareStatus').textContent = 'Share options closed. Delivery is handled by your chosen app.';
  } catch (error) {
    el('shareStatus').textContent = error.name === 'AbortError'
      ? 'Sharing canceled. Nothing sent by Play Poker Gym.'
      : 'Share options unavailable. Copy the invitation or select it above.';
  }
};
el('btnCopyShare').onclick = async () => {
  try {
    const shareId = newShareId();
    await navigator.clipboard.writeText(el('sharePreview').value);
    window.trackEvent?.('share', { channel: 'copy' });
    window.trackEvent?.('share_click', { game: 'invite', channel: 'copy', share_id: shareId });
    el('shareStatus').textContent = 'Invitation copied. Nothing sent; paste it where you choose.';
  } catch {
    el('sharePreview').focus();
    el('sharePreview').select();
    el('shareStatus').textContent = 'Copy unavailable. Invitation selected; use your device’s Copy command. Nothing sent.';
  }
};

el('feedbackForm').onsubmit = event => {
  event.preventDefault();
  const draft = feedbackDraft({
    clarity: el('feedbackClarity').value,
    returnInterest: el('feedbackReturn').value,
    note: el('feedbackNote').value,
  });
  el('feedbackPreview').value = draft.body;
  el('feedbackEmail').href = draft.href;
  el('feedbackGithub').href = draft.githubHref;
  el('feedbackDraft').hidden = false;
  window.trackEvent?.('feedback_submit', { clarity: el('feedbackClarity').value, returnInterest: el('feedbackReturn').value });
};

/* ---------------- map ---------------- */
// The TODAY card offers exactly one primary action, picked by priority: resume
// a live session, then the daily drill, then due mistake reviews, then five
// hands of the weakest game. Everything else on the map is secondary.
function computeToday() { return computeTodayModel(mapCtx()); }
function shareDaily(text, useShare, results = null, number = null, games = null) {
  return shareDailyView(mapCtx(), text, useShare, results, number, games);
}
function renderMap() { return renderMapView(mapCtx()); }
function renderReviewCard() { return renderReviewCardView(reviewCtx()); }
function openReview() { return openReviewView(reviewCtx()); }

/* ---------------- daily drill ----------------
 * Five seeded hands, one mix of all four games, the same for every trainer on
 * the same local date. Runs through the ordinary battle flow so the coach
 * explains each hand; the first complete run of a day counts toward XP, score
 * and the daily streak, and any replay is practice only.
 */
function startDaily(entry = 'other') {
  if (!profile || dailyMode) return;
  const key = dailyKey();
  const number = dailyNumber(key);
  const daily = dailyOf(profile);
  const { plan, index, results } = dailySession(key, daily.progress);
  const completed = dailyCompleted(profile, key);
  dailyRun = { key, plan, number, index, results, scored: !completed, finished: false };
  dailyRun.token = analytics.startDaily({
    entry, number, resumed: index > 0, scored: !completed, shared: entry === 'daily_link' || entry === 'share_link',
    ...(autoStart ? { auto: true, auto_rendered: true, auto_start: true, rendered: 'auto', start_type: 'auto' } : {}),
  });
  autoStart = false;
  if (!completed && index > 0) {
    profile = setDailyProgress(profile, { key, plan, index, results });
    save();
  }
  dailyMode = true;
  shortSession = false;
  // Never let a drill-mode deal leak into the Daily Drill. The daily owns its
  // own seeded plan, and a stale drill bank would quietly replace those hands.
  drillMode = null;
  drillHands = [];
  tutorialTips = [];
  handsWon = 0;
  handsAtGym = index;
  handNumber = index;
  decisionsThisHand = 0;
  awaitingBadge = false;
  firstDecisionStart = performance.now();
  firstDecisionEmitted = false;
  renderSprite(profile);
  show('scr-battle');
  loadDailyHand();
}

function loadDailyHand() {
  if (!dailyRun || dailyRun.index >= DAILY_HANDS) return;
  const entry = dailyRun.plan[dailyRun.index];
  const gym = GYMS.find(g => g.game === entry.game);
  gymId = gym.id;
  gameId = gym.game;
  el('masterLabel').textContent = gym.leader;
  el('masterName').textContent = gym.leader;
  drawDealer(el('masterSprite'), entry.game);
  startHand();
}

function startGym(gym, sprint = false, mode = null) {
  dailyMode = false;
  dailyRun = null;
  // A pending reel link wins over an unrelated unfinished session: reset to the
  // promised hand instead of silently no-oping on the gym mismatch.
  if (pendingReel && gym.game === pendingReel.game && (!profile.activeSession || profile.activeSession.gymId !== gym.id)) {
    profile = { ...profile, activeSession: {
      gymId: gym.id, played: 0, optimal: 0, dealt: 0, startedAt: new Date().toISOString(),
      reelClip: pendingReel.clip,
    } };
    save();
    pendingReel = null;
  }
  if (sprint) {
    if (!canTrain(profile, gym.id) || profile.activeSession?.gymId !== gym.id) return;
  } else if (!canBattle(profile, gym.id) && !canPractice(profile, gym.id)) return;
  shortSession = sprint;
  const scenario = requestedDrill && requestedDrill.game === gym.game ? requestedDrill.drill.id : null;
  const targeted = scenario ? drillPlanStartingWith(profile, gym.game, scenario) : null;
  if (targeted && sprint) {
    // The named scenario opens the five-hand set; the rest continues the
    // normal rotation so the drill still covers other situations.
    if (!profile.activeSession || profile.activeSession.gymId !== gym.id) {
      profile = { ...profile, activeSession: {
        gymId: gym.id, played: 0, optimal: 0, dealt: 0, startedAt: new Date().toISOString(),
      } };
    }
    profile = { ...profile, activeSession: { ...profile.activeSession, drill: targeted } };
    save();
    requestedDrill = null;
  } else if (sprint && mode && !profile.activeSession.drill) {
    const drill = captureDrillPlan(profile, gym.game, mode);
    if (drill) {
      profile = { ...profile, activeSession: { ...profile.activeSession, drill } };
      save();
    }
  }
  const plan = sprint ? profile.activeSession.drill : targeted;
  drillHands = restoreDrillPlan(plan, gym.game);
  drillMode = drillHands.length ? plan.mode : null;
  if (targeted && !sprint) requestedDrill = null;
  gymId = gym.id;
  sessionToken = analytics.gameStart({
    game: gym.game,
    mode: sprint ? (drillMode ?? 'session') : 'challenge',
    resumed: Boolean(sprint && profile.activeSession?.played > 0),
    entry: trainerEntry,
    ...(autoStart ? {
      auto: true, auto_rendered: true, auto_dealt: true, auto_start: true,
      rendered: 'auto', start_type: 'auto', initiated_by: 'auto', automatic: true,
    } : {}),
  });
  if (profile.activeSession?.reelClip) pendingReel = null;
  autoStart = false;
  firstDecisionStart = performance.now();
  firstDecisionEmitted = false;
  gameId = gym.game;
  handsWon = 0;
  handsAtGym = 0;
  handNumber = shortSession ? (profile.activeSession?.dealt || profile.activeSession?.played || 0) : 0;
  decisionsThisHand = 0;
  awaitingBadge = false;
  sessionBest = 0;
  sessionMistakes = [];
  sessionResults = sprint && Array.isArray(profile.activeSession?.results) ? [...profile.activeSession.results] : [];
  el('masterLabel').textContent = gym.leader;
  el('masterName').textContent = gym.leader;
  renderSprite(profile);
  drawDealer(el('masterSprite'), gym.game);

  const lesson = lessonFor(gym.game);
  const firstTime = Boolean(lesson) && !hasCompletedLesson(profile, gym.game);
  const begin = () => {
    // The pages beyond the intro surface one per hand across the first four
    // hands of this first session.
    tutorialTips = firstTime ? lessonTips(lesson).slice(0, 4) : [];
    if (firstTime) { profile = markLessonDone(profile, gameId); save(); }
    show('scr-battle');
    startHand();
  };
  // Skip the multi-page lesson entirely for first-time visitors. The intro
  // tips still surface as in-game coaching during the first four hands.
  begin();
}

function typewriter(node, text, done) {
  clearInterval(node._typer);
  node._typer = null;
  if (!text) {
    node.textContent = '';
    done?.();
    return;
  }
  if (reduceMotion()) {
    node.textContent = text;
    done?.();
    return;
  }
  node.textContent = '';
  let i = 0;
  // Build the visible string in a local variable and assign once per tick so
  // the browser does a single text update instead of read-append-write.
  let shown = '';
  function tick() {
    shown += text[i++];
    node.textContent = shown;
    if (i >= text.length) {
      clearInterval(node._typer);
      node._typer = null;
      if (done) done();
    }
  }
  node._typer = setInterval(tick, 14);
  tick();
}

function fastForward(node) {
  if (node._typer) {
    clearInterval(node._typer);
    node._typer = null;
    if (node._dataset && node._dataset.full) {
      node.textContent = node._dataset.full;
    }
    return true;
  }
  return false;
}

function cancelAutoAdvance() {
  if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
}

function finishTyping(node) {
  return fastForward(node);
}

el('variantSelect').onchange = (e) => chooseVariant(e.target.value);

function setGauge(pct, cls) {
  el('potentialBar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  el('potentialBar').parentElement.className = `gauge ${cls}`;
}

/* ---------------- battle: cards on the table ---------------- */
let gymId = null;

function cardNode(card, zone, i) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'card';

  if (zone.downAt === i) {
    node.dataset.down = 'true';
    node.innerHTML = '<span>?</span><span class="pip">?</span>';
    node.disabled = true;
    node.setAttribute('aria-label', 'face down card');
    return node;
  }

  const name = `${rankLabel(card.r)} of ${SUIT_NAME[card.s]}`;
  node.classList.add(card.s === 1 || card.s === 2 ? 'suit-red' : 'suit-black');
  const rankSpan = document.createElement('span'); rankSpan.className = 'rank'; rankSpan.textContent = rankLabel(card.r);
  const pipSpan = document.createElement('span'); pipSpan.className = 'pip'; pipSpan.textContent = SUIT_GLYPH[card.s];
  node.append(rankSpan, pipSpan);

  if (zone.holds) {
    const held = Boolean(zone.holds[i]);
    node.dataset.seat = String(i);
    node.dataset.held = String(held);
    node.disabled = Boolean(zone.disabled);
    node.setAttribute('aria-pressed', String(held));
    node.setAttribute('aria-label', `${name}, ${held ? 'held' : 'to be redrawn'}`);
    node.onclick = () => { try { audio.sfx('chip'); } catch {} zone.onCard(i); };
  } else if (zone.indices) {
    const isPicked = picked.has(zone.indices[i]);
    node.dataset.seat = String(zone.indices[i]);
    node.dataset.picked = String(isPicked);
    node.disabled = Boolean(zone.disabled);
    node.setAttribute('aria-pressed', String(isPicked));
    node.setAttribute('aria-label', `${name}, ${isPicked ? 'picked' : 'not picked'}`);
    node.onclick = () => { try { audio.sfx('chip'); } catch {} zone.onCard(zone.indices[i]); };
  } else {
    node.setAttribute('aria-label', name);
    node.disabled = true;
  }
  if (zone.flip && i === 1) node.classList.add('flip-in');
  return node;
}

function renderZones(zones) {
  const wrap = el('zones');
  wrap.innerHTML = '';
  for (const z of zones) {
    const zone = document.createElement('div');
    zone.className = z.active ? 'zone is-active-hand' : 'zone';
    if (z.label) {
      const head = document.createElement('p');
      head.className = 'hint zone-head';
      head.textContent = '';
      head.append(document.createTextNode(z.label));
      if (z.note) {
        head.append(document.createTextNode(' '));
        const bold = document.createElement('b'); bold.textContent = z.note;
        head.appendChild(bold);
      }
      zone.appendChild(head);
    }
    const hand = document.createElement('div');
    hand.className = newDeal ? 'hand deal' : 'hand';
    z.cards.forEach((card, i) => hand.appendChild(cardNode(card, z, i)));
    zone.appendChild(hand);
    wrap.appendChild(zone);
  }
  newDeal = false;
}

function hideHoldHint() {
  cancelHoldHintTimer();
  const hint = el('holdHint');
  if (hint && !hint.hidden) hint.style.visibility = 'hidden';
}

function renderPlay() {
  const hint = el('holdHint');
  if (gameId !== 'videopoker' && hint) {
    cancelHoldHintTimer();
    hint.hidden = true;
    hint.style.visibility = '';
  }
  if (gameId === 'videopoker') {
    renderZones([{ cards: round.hand, holds: round.holds, disabled: round.drawn, onCard: toggleVpHold }]);
    el('pays').textContent = round.drawn
      ? `Result: ${round.winLabel}. Your hold was ${round.holdBest ? 'the best play' : 'not the best play'}.`
      : `Holding ${round.holds.filter(Boolean).length} of 5 cards`;
    if (hint && !round.drawn && !holdHintShown && !storedFlag('pg_hold_hint')) {
      holdHintShown = true;
      hint.hidden = false;
      hint.style.visibility = '';
      cancelHoldHintTimer();
      holdHintTimer = setTimeout(() => {
        holdHintTimer = null;
        hideHoldHint();
        try { localStorage.setItem('pg_hold_hint', '1'); } catch {}
      }, 6000);
    }
    // The hint keeps its line until the draw. Dropping it mid-hand moved the
    // cards and the Draw button under the player's finger (playtest 2026-11-14).
    if (hint && round.drawn) { cancelHoldHintTimer(); hint.hidden = true; hint.style.visibility = ''; }
    return;
  }

  if (gameId === 'blackjack') {
    const up = sumHand([round.dealerUpcard]).total;
    const justRevealed = round.holeRevealed && !holeShown;
    holeShown = round.holeRevealed;
    const zones = [{
      label: 'Dealer',
      note: round.holeRevealed ? String(sumHand(round.dealerHand).total) : `shows ${up}`,
      cards: round.dealerHand,
      downAt: round.holeRevealed ? -1 : 1,
      flip: justRevealed,
    }];
    round.hands.forEach((hand, i) => {
      const t = sumHand(hand.cards);
      zones.push({
        label: round.hands.length > 1 ? `Hand ${i + 1} of ${round.hands.length}` : 'You',
        note: hand.status === 'bust' ? `Bust ${t.total}` : (t.soft ? `Soft ${t.total}` : String(t.total)),
        cards: hand.cards,
        active: !handDone && round.hands.length > 1 && i === round.activeHand,
      });
    });
    renderZones(zones);
    el('pays').textContent = handDone
      ? outcomeLabel(round)
      : (round.hands.length > 1 ? `Hand ${round.activeHand + 1} of ${round.hands.length}` : 'Your move.');
    return;
  }

  if (gameId === 'baccarat') {
    // Baccarat is a knowledge quiz: answer the percentage question, never back
    // a side on a felt. Every number the player needs is on the odds panel.
    renderZones([]);
    const quiz = round?.quiz;
    if (handDone && quiz) {
      el('pays').textContent = `${quiz.correct}. ${quiz.reason}`;
      return;
    }
    el('pays').textContent = quiz ? quiz.prompt : '';
    return;
  }

  // hold'em
  renderZones([
    { label: 'Your hand', cards: round.hole, indices: [0, 1], disabled: handDone, onCard: togglePick },
    { label: 'Board', cards: round.community, indices: [2, 3, 4, 5, 6], disabled: handDone, onCard: togglePick },
  ]);
  el('pays').textContent = handDone
    ? `Your best five is ${round.result.label}.`
    : `Pick five of seven cards for your best hand. ${picked.size} picked.`;
}

function renderStatus() {
  const status = coachStatusFor({
    gameId,
    round,
    handDone,
    coachedHand,
    acted,
    coachPanelHidden: el('coachPanel').hidden,
    decisions,
    vpBest,
    bjBest,
    bacBest,
    outcomeLabel,
  });
  el('handGrade').textContent = status.grade;
  setGauge(status.pct, status.cls);
  el('potentialText').textContent = status.text;
}

/* ---------------- video poker pay tables ---------------- */
// Each variant reruns the same exact-EV search under a different pay table, so
// switching one changes both the paytable panel and the coach's best hold.
function renderVariantSelect() {
  const select = el('variantSelect');
  if (select.options.length !== VARIANTS.length) {
    select.replaceChildren();
    for (const v of VARIANTS) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.name + (v.ratio ? ` (${v.ratio})` : '');
      select.appendChild(opt);
    }
  }
  select.value = dailyMode ? DEFAULT_VARIANT.id : vpVariantId;
  select.disabled = dailyMode;
}

function chooseVariant(id) {
  if (dailyMode) return;
  vpVariantId = variantById(id).id;
  // A hand not yet drawn is regraded under the new table; a finished hand keeps
  // the payout it was dealt.
  if (round && round.game === 'videopoker' && !round.drawn) {
    round.variantId = vpVariantId;
    vpKickoff(round);
  }
  advice = null;
  el('coachPanel').hidden = true;
  renderBattle();
  audio.sfx('chip');
}

function payRow(label, amt, on) {
  const wrap = document.createElement('div');
  wrap.className = on ? 'won' : '';
  const left = document.createElement('div');
  left.textContent = (on ? '> ' : '') + label;
  const right = document.createElement('div');
  right.className = 'amt' + (on ? ' won' : '');
  right.textContent = amt;
  wrap.append(left, right);
  return wrap;
}

function renderPaytable() {
  el('paytableTitle').textContent =
    gameId === 'baccarat' ? 'Odds'
      : gameId === 'holdem' ? 'Hand rankings'
        : gameId === 'videopoker' ? `Pay table · ${activePaytable().name}`
          : 'Pay table';
  const rows = [];

  if (gameId === 'videopoker') {
    // A finished hand keeps the table it was dealt under; before the draw the
    // panel follows the player's current selection.
    const variant = activePaytable();
    const wonRow = handDone && round ? rowForWin(variant, round.win) : null;
    for (const row of variant.rows) {
      rows.push(payRow(row.label, fmt(row.amount), row === wonRow));
    }
    rows.push(payRow('Nothing', '0', false));
  } else if (gameId === 'blackjack') {
    rows.push(payRow('Blackjack', '3:2', false));
    rows.push(payRow('Win', '+1', false));
    rows.push(payRow('Push', '0', false));
    rows.push(payRow('Lose', '-1', false));
  } else if (gameId === 'baccarat') {
    const best = bacBest();
    for (const alt of best.alternatives) {
      const on = handDone && alt.side === best.side;
      const p = best.probabilities[alt.side];
      rows.push(payRow(
        `${alt.side.toUpperCase()} ${(p * 100).toFixed(1)}%`,
        `${alt.ev >= 0 ? '+' : ''}${alt.ev.toFixed(4)}`,
        on,
      ));
    }
  } else {
    for (let cat = 9; cat >= 0; cat--) {
      const on = handDone && round.result.category === cat;
      rows.push(payRow(CATEGORY_LABEL[cat], on ? 'Best' : '', on));
    }
  }

  el('paytable').replaceChildren(...rows);
}

function setControls() {
  el('handTitle').textContent = HAND_TITLE[gameId];
  const vp = gameId === 'videopoker';
  el('btnDeal').hidden = !vp;
  el('btnDraw').hidden = !vp;
  el('rowVariant').hidden = !vp;
  if (vp) renderVariantSelect();
  el('rowActions').hidden = gameId !== 'blackjack' || handDone;
  el('rowBet').hidden = gameId !== 'baccarat' || handDone;
  el('rowPick').hidden = gameId !== 'holdem' || handDone;
  const battleActionBar = document.querySelector('.battle-action-bar');
  if (battleActionBar) {
    battleActionBar.hidden = handDone || (!vp && dailyMode);
    battleActionBar.classList.toggle('is-vp-bar', vp);
  }
  el('btnAsk').disabled = handDone;
  // The daily drill is scored as a clean read: no coach, so nobody can farm the
  // streak by copying answers. Hide it after a hand so a dead disabled control
  // does not invite repeated taps (the rageclick signal).
  el('btnAsk').hidden = dailyMode || handDone;

  if (vp) {
    // A fresh hand is dealt automatically; "Continue" / "Next hand" advances between hands.
    el('btnDeal').hidden = true;
    el('btnDeal').disabled = true;
    el('btnDraw').disabled = handDone;
    el('btnDraw').classList.toggle('primary', !handDone && Array.isArray(round?.holds) && round.holds.some(Boolean));
    return;
  }
  if (gameId === 'blackjack') {
    const legal = handDone ? [] : legalActions(round);
    for (const [id, action] of [
      ['btnHit', 'hit'], ['btnStand', 'stand'], ['btnDouble', 'double'], ['btnSplit', 'split'],
    ]) {
      el(id).disabled = !legal.includes(action);
    }
    return;
  }
  if (gameId === 'baccarat') {
    const quiz = round?.quiz;
    if (quiz) {
      // House-edge and tie-payout questions are answered from the Odds panel;
      // open it by default while the question is live so the numbers are in
      // front of the player instead of hidden behind a collapsed summary.
      if (!handDone && (quiz.type === 'select' || quiz.type === 'tieodds')) el('paytablePanel').open = true;
      renderQuizButtons();
    }
    return;
  }
  el('btnConfirm').disabled = handDone || picked.size !== 5;
  el('btnClear').disabled = handDone || picked.size === 0;
}

function updateBattlePips() {
  const pips = document.querySelectorAll('.battle-pips i');
  if (!pips.length) return;
  let done = 0;
  if (dailyMode && dailyRun) done = dailyRun.index;
  else if (shortSession) done = profile?.activeSession?.played ?? SESSION_HANDS;
  else done = Math.min(handsWon ?? 0, pips.length);
  pips.forEach((pip, i) => pip.classList.toggle('done', i < done));
}

// The header above the coach. Practice counts update when a hand settles, so
// the header and the coach line never disagree ("0 of 5 done" beside "1 of 5
// done"). The Daily keeps the number of the hand on the table.
function renderBattleLabel(introductory = null) {
  const label = document.querySelector('.battle-label');
  if (!label) return;
  const played = (profile?.activeSession ?? profile?.sessions?.[0])?.played ?? 0;
  label.textContent = dailyMode && dailyRun
    ? formatDailyHandLabel({ number: dailyRun.number, index: dailyRun.index, handDone, total: DAILY_HANDS })
    : drillMode
      ? `${drillMode === 'weak' ? 'Weak-spot drill' : 'Master Drill'} · ${drillLabel ? sentence(drillLabel) : TRAINING_LABEL[gameId]} · ${played} of ${SESSION_HANDS}`
      : introductory ? `First practice · ${sentence(introductory.label)}`
      : shortSession ? `Five hands · ${played} of ${SESSION_HANDS} done` : `${canPractice(profile, gymId) ? 'Practice' : 'Gym challenge'} · ${handsWon} of ${HANDS_TO_WIN} good plays`;
}

function renderBattle() {
  renderPlay();
  renderStatus();
  renderPaytable();
  setControls();
  updateBattlePips();
}

/* ---------------- first-hand nudge ---------------- */
function clearFirstNudge() {
  if (firstNudgeTimer) { clearTimeout(firstNudgeTimer); firstNudgeTimer = null; }
  document.getElementById('firstNudge')?.setAttribute('hidden', '');
  for (const id of ['rowActions', 'rowBet', 'rowPick']) document.getElementById(id)?.classList.remove('nudge');
  document.getElementById('btnDraw')?.classList.remove('nudge');
}

// The row that holds the legal actions for this game. On phones it is pinned
// to the bottom of the viewport; on wider screens it scrolls with the page.
function activeControlRow() {
  if (gameId === 'blackjack') return el('rowActions');
  if (gameId === 'baccarat') return el('rowBet');
  if (gameId === 'holdem') return el('rowPick');
  return document.querySelector('.battle-action-bar');
}

// The hand is only playable if the player can see their cards and reach the
// buttons. If either is cut off, scroll the smallest amount that fixes it.
function revealHand() {
  const cards = el('zones');
  const controls = activeControlRow();
  if (!cards || !controls || controls.hidden || !cards.isConnected) return;
  const cardBox = cards.getBoundingClientRect();
  const controlBox = controls.getBoundingClientRect();
  const pinned = getComputedStyle(controls).position === 'fixed';
  const delta = revealDelta({
    cardBottom: cardBox.bottom,
    controlBottom: controlBox.bottom,
    viewportHeight: window.innerHeight,
    barTop: pinned ? controlBox.top : null,
  });
  if (delta <= 0) return;
  window.scrollBy({ top: delta, behavior: reduceMotion() ? 'auto' : 'smooth' });
}

function scheduleFirstNudge() {
  if (handNumber !== 1) return;
  try { if (localStorage.getItem(FIRST_NUDGE_KEY)) return; } catch { /* storage blocked */ }
  firstNudgeTimer = setTimeout(() => {
    firstNudgeTimer = null;
    // Re-check at fire time: the hand can settle, or a decision can land, first.
    if (el('scr-battle').hidden) return;
    if (handNumber !== 1 || handDone || decisionsThisHand > 0) return;
    if (document.visibilityState !== 'visible') return;
    const copy = {
      blackjack: 'Tap Hit, Stand, Double, or Split.',
      videopoker: 'Tap the cards you want to keep, then press Draw.',
      baccarat: round?.quiz && round.quiz.type !== 'select' ? 'Pick an answer below.' : 'Pick Banker, Player, or Tie.',
      holdem: 'Tap your best five, then press Confirm five.',
    }[gameId];
    if (!copy) return;
    const line = document.getElementById('firstNudge');
    if (!line) return;
    line.textContent = copy;
    line.hidden = false;
    const row = gameId === 'blackjack' ? document.getElementById('rowActions')
      : gameId === 'baccarat' ? document.getElementById('rowBet')
      : gameId === 'holdem' ? document.getElementById('rowPick')
      : document.getElementById('btnDraw');
    row?.classList.add('nudge');
    try { localStorage.setItem(FIRST_NUDGE_KEY, '1'); } catch { /* storage blocked */ }
    window.trackEvent?.('first_nudge', { game: gameId, mode: handMode() });
    // The nudge is one more line in the coach card; on a short phone that can
    // push the player's cards back under the pinned bar, so re-check the fit.
    revealHand();
    firstNudgeTimer = setTimeout(clearFirstNudge, 9000);
  }, FIRST_NUDGE_DELAY_MS);
}

/* ---------------- battle: one hand in, one hand out ---------------- */
function startHand() {
  cancelAutoAdvance();
  clearFirstNudge();
  analytics.handStarted({ game: gameId, mode: dailyMode ? 'daily' : shortSession ? 'session' : 'challenge', entry: trainerEntry });
  handNumber += 1;
  decisionsThisHand = 0;
  handDone = false;
  acted = false;
  decisions = [];
  picked = new Set();
  advice = null;
  coachedHand = false;
  newDeal = true;
  holeShown = false;
  el('coachPanel').hidden = true;
  el('why').hidden = true;
  el('tipBox').hidden = true;
  el('sessionSummary').hidden = true;
  el('battleEndRow').hidden = true;

  const rng = dailyMode && dailyRun ? dailySeedRng(dailyRun.plan[dailyRun.index].seed) : null;
  // A drill session deals from a fixed bank of instructive situations instead
  // of a random deal. The coach still grades the hand exactly as always.
  // A new player's first practice hand must offer a decision, rather than
  // randomly ending on a natural. Daily and authored drills keep their deals.
  // A reel deeplink (/reel?c=<clip>) deals the video's exact hand as hand 1; it
  // wins over the new-player intro hand (reel visitors are mostly new players).
  const reel = !dailyMode && !drillMode
    && profile.activeSession?.reelClip && (profile.activeSession.played ?? 0) === 0
    ? reelClipFor(profile.activeSession.reelClip) : null;
  const introductory = !reel && shortSession && !dailyMode && !drillMode && gameId === 'blackjack'
    && profile.handsPlayed === 0 ? BLACKJACK_DRILLS.find(hand => hand.type === 'hard') : null;
  const drilled = drillMode ? drillHands[profile.activeSession?.played ?? 0] : introductory;
  drillLabel = (reel?.label ?? drilled?.label) ?? '';
  if (gameId === 'videopoker') {
    // The daily drill is the same for every trainer, so it always uses the
    // default pay table no matter which variant the player has selected.
    round = newVpRound(rng ?? Math.random, {
      hand: reel?.hand ?? drilled?.hand ?? null,
      variantId: dailyMode ? DEFAULT_VARIANT.id : vpVariantId,
    });
    vpKickoff(round);
  } else if (gameId === 'blackjack') {
    const rigged = reel?.player
      ? { player: reel.player, dealer: [reel.dealer, reel.hole] }
      : drilled?.player
        ? { player: drilled.player, dealer: [drilled.dealer, drilled.hole] }
        : undefined;
    const deal = () => newBjRound(rng ?? Math.random, rigged);
    round = deal();
    // A natural is settled by the rules before the player has any choice. It is
    // not a decision, so it must not become a free correct hand; deal through
    // it instead. Daily's seeded stream stays deterministic for every player.
    for (let skip = 0; !rigged && round.settled && skip < 100; skip++) round = deal();
  } else if (gameId === 'baccarat') {
    round = { quiz: reel?.quiz ?? quizFor(rng ?? Math.random) };
  } else {
    round = newHeRound(rng ?? Math.random, reel ? { hole: reel.hole, board: reel.board } : null);
  }

  analytics.handDealt(handToken(), {
    handIndex: handNumber,
    handTotal: dailyMode ? DAILY_HANDS : shortSession ? SESSION_HANDS : HANDS_TO_WIN,
    mode: handMode(),
  });
  renderBattle();
  audio.sfx('deal');
  const message = el('masterLine');
  clearInterval(message._typer);
  message._typer = null;
  // The Daily Drill hides the coach button, so hand 1 leads with a short,
  // actionable instruction instead of a paragraph that ends by pointing at a
  // control that is not there.
  message.textContent = battleMessage(gameId, {
    daily: dailyMode,
    dailyIntro: dailyMode && dailyRun && dailyRun.index === 0,
    quizType: gameId === 'baccarat' ? round?.quiz?.type : null,
  });
  el('masterPrompt').hidden = true;
  renderBattleLabel(introductory);

  scheduleFirstNudge();
  revealHand();

  // A natural settles before anybody gets to touch anything.
  if (gameId === 'blackjack' && round.settled) settleBlackjack();
}

function settleHand({ optimal, difficulty, line, review, why, misses }) {
  if (handDone) return;
  handDone = true;
  analytics.handComplete(handToken(), {
    handIndex: handNumber,
    optimal: Boolean(optimal),
    decisions: decisionsThisHand,
    difficulty,
    mode: handMode(),
  });

  const coached = coachedHand;

  if (dailyMode) return settleDailyHand({ optimal, difficulty, line, review, why, coached, misses });

  // A coached hand is a learning rep: it earns XP and practice history but
  // never a point, a streak step, or a place on the exam card. That is the
  // whole defence against farming the badge by copying the coach.
  if (!coached) handsAtGym++;

  const applied = applyResult(profile, { optimal, difficulty, game: GYM_BY_ID[gymId].game, coached });
  profile = applied.profile;
  const recordedMisses = misses?.length ? misses : (!optimal && review ? [review] : []);
  for (const miss of recordedMisses) profile = recordMistake(profile, { game: gameId, ...miss });
  if (optimal && !coached) handsWon++;
  if (shortSession && profile?.activeSession) {
    profile = { ...profile, activeSession: { ...profile.activeSession, dealt: (profile.activeSession.dealt || 0) + 1 } };
  }
  if (shortSession && !coached) {
    if (optimal) sessionBest = Math.max(sessionBest, profile.streak);
    else if (review) sessionMistakes.push(review);
    sessionResults.push(Boolean(optimal));
    profile = scoreSession(profile, optimal);
  }
  save();

  const gym = GYM_BY_ID[gymId];
  const rate = handsAtGym ? handsWon / handsAtGym : 0;
  const passed = !shortSession && handsAtGym >= HANDS_TO_WIN && rate >= PASS_RATE;

  renderBattle();
  el('battleEndRow').hidden = false;

  const say = coachVerdictCopy({
    coached,
    coachPanelOpen: !el('coachPanel').hidden,
    optimal,
    why,
    review,
  });
  const gainLine = coached
    ? (optimal ? `Learning rep: +${fmt(applied.gained)} XP. No score and no streak change.` : 'Coached hand. No score. Read the review below.')
    : optimal
      ? `+${fmt(applied.points)} points · ${fmt(profile.streak)}-hand streak · +${fmt(applied.gained)} XP`
      : 'Your streak reset. This hand is saved in Review my mistakes.';

  let verdict;
  const exhausted = !shortSession && !passed && handsAtGym >= HANDS_TO_WIN;
  if (coached) {
    verdict = shortSession
      ? `Coached hand — not counted toward your five. ${profile.activeSession ? `${profile.activeSession.played} of ${SESSION_HANDS} done.` : ''}`
      : `Coached hand — not counted on your card. ${handsWon} of ${handsAtGym} good plays so far.`;
    awaitingBadge = false;
  } else if (shortSession) {
    awaitingBadge = !profile.activeSession;
    const session = profile.activeSession ?? profile.sessions[0];
    verdict = awaitingBadge
      ? `Five hands complete: ${session.optimal} of ${SESSION_HANDS} correct decisions. Next: ${computeToday().label}.`
      : `Five hands: ${session.played} of ${SESSION_HANDS} done. ${session.optimal} correct so far.`;
  } else if (passed && canPractice(profile, gym.id)) {
    awaitingBadge = true;
    verdict = `${gym.leader}: Practice complete. Your badge is already earned. Come back to keep training.`;
  } else if (passed && !awaitingBadge) {
    awaitingBadge = true;
    const awarded = awardBadge(profile, gym.id);
    profile = awarded.profile;
    save();
    verdict = `${gym.leader}: Enough. You have the ${gym.badge}. Exam passed.`;
  } else if (passed) {
    verdict = `${gym.leader}: Well done. The badge is yours. Exam passed.`;
  } else if (exhausted) {
    // Ten hands is the exam. Below the pass line there is no eleventh hand.
    awaitingBadge = true;
    verdict = `${gym.leader}: Exam over. ${handsWon} of ${handsAtGym} good plays. You need ${Math.ceil(PASS_RATE * HANDS_TO_WIN)} of ${HANDS_TO_WIN}. Head back and try again when ready.`;
  } else {
    verdict = `${handsWon} of ${handsAtGym} good plays. You need ${Math.ceil(PASS_RATE * HANDS_TO_WIN)} of ${HANDS_TO_WIN}. Keep going.`;
  }

  // One cue per hand, in priority order: a badge outranks a level, which
  // outranks the win itself. A win after a streak raises the arpeggio one
  // semitone per step, capped at seven.
  const cue = passed ? 'badge' : exhausted ? 'lose' : applied.leveled ? 'level' : optimal ? 'win' : 'lose';
  const shift = cue === 'win' && profile.streak > 1 ? Math.min(profile.streak - 1, 7) : 0;
  audio.sfx(cue, shift);
  haptics.buzz(
    cue === 'badge' ? 'badge' : cue === 'level' ? 'level' : cue === 'win' ? 'correct' : 'wrong',
    audio.isMuted(),
  );

  if (optimal && !coached) floatText(`+${fmt(applied.points)}`, 'gain-float');
  if (applied.leveled) floatText('Level up!', 'xp-float');
  flashScene(optimal);

  if (shortSession && !profile.activeSession) renderSessionSummary(profile.sessions[0]);

  const full = `${endSentence(line)} ${say} ${gainLine} ${verdict}`;
  el('masterLine')._dataset = { full };
  el('masterPrompt').hidden = true;
  cancelAutoAdvance();
  typewriter(el('masterLine'), full, () => {
    if (dailyMode || awaitingBadge || reduceMotion() || document.visibilityState !== 'visible') return;
    if (!el('coachPanel').hidden || !el('tipBox').hidden || el('paytablePanel')?.open) return;
    autoAdvanceTimer = setTimeout(() => {
      autoAdvanceTimer = null;
      if (el('scr-battle').hidden || !handDone || awaitingBadge || dailyMode) return;
      if (document.visibilityState !== 'visible') return;
      if (!el('coachPanel').hidden || !el('tipBox').hidden || el('paytablePanel')?.open) return;
      el('btnNext').click();
    }, 3000);
  });

  // A coached hand keeps the coach's panel on screen: the line above tells the
  // player to read it. Apply is spent once the hand is over.
  if (!coached) {
    advice = null;
    el('coachPanel').hidden = true;
    el('why').hidden = true;
  }
  el('btnApply').disabled = true;
  el('btnNext').textContent = awaitingBadge ? 'Back to home' : 'Next hand';
  renderBattleLabel();
  maybeShowTip();
}

function maybeShowTip() {
  if (!tutorialTips.length) return;
  const tip = tutorialTips.shift();
  el('tipText').textContent = prose(tip.text);
  el('tipBox').hidden = false;
}

function floatText(text, cls) {
  const scene = document.querySelector('#scr-battle .scene');
  if (!scene || reduceMotion()) return;
  const f = document.createElement('span');
  f.className = cls;
  f.textContent = text;
  scene.appendChild(f);
  setTimeout(() => f.remove(), 950);
}

function flashScene(optimal) {
  const scene = document.querySelector('#scr-battle .scene');
  if (!scene) return;
  if (scene._flashTimer) { clearTimeout(scene._flashTimer); scene._flashTimer = null; }
  const cls = optimal ? 'flash-ok' : 'shake';
  scene.classList.remove('flash-ok', 'shake');
  void scene.offsetWidth; // restart the animation if it is already applied
  scene.classList.add(cls);
  scene._flashTimer = setTimeout(() => {
    scene._flashTimer = null;
    scene.classList.remove(cls);
  }, 520);
}

// A five-hand session ends with a compact recap: the score, the best streak
// reached, and one miss worth another look. One tap dismisses it.
// Optional tip link. Unlocks nothing; the app stays free.
function renderSessionSummary(session, daily = null) {
  return renderSessionSummaryView(recapCtx(), session, daily);
}

function settleDailyHand({ optimal, difficulty, line, review, why, coached = false, misses = [] }) {
  const run = dailyRun;
  if (coached) {
    // The Daily is a clean read. If the coach is ever opened through a stale
    // control or keyboard path, the hand is practice only; replay the same
    // seeded hand without recording a result or moving the daily forward.
    save();
    renderBattle();
    el('battleEndRow').hidden = false;
    const full = `${line} Coach used — this Daily hand does not count. Try the same hand again.`;
    el('masterLine')._dataset = { full };
    el('masterPrompt').hidden = true;
    typewriter(el('masterLine'), full);
    advice = null;
    el('coachPanel').hidden = true;
    el('why').hidden = true;
    el('btnNext').textContent = 'Try hand again';
    audio.sfx(optimal ? 'win' : 'lose');
    haptics.buzz(optimal ? 'correct' : 'wrong', audio.isMuted());
    flashScene(optimal);
    return;
  }
  const recordedMisses = misses.length ? misses : (!optimal && review ? [review] : []);
  if (run.scored) {
    const applied = applyResult(profile, { optimal, difficulty, game: GYM_BY_ID[gymId].game });
    profile = applied.profile;
    for (const miss of recordedMisses) profile = recordMistake(profile, { game: gameId, ...miss });
  } else {
    for (const miss of recordedMisses) profile = recordMistake(profile, { game: gameId, ...miss });
  }

  run.results = [...run.results, Boolean(optimal)].slice(0, DAILY_HANDS);
  run.index = run.results.length;
  if (run.index < DAILY_HANDS) {
    // Persist after every scored hand so a closed tab resumes from the last completed hand.
    if (run.scored) {
      profile = setDailyProgress(profile, { key: run.key, plan: run.plan, index: run.index, results: run.results });
    }
  } else {
    if (run.scored) {
      profile = completeDaily(profile, run.key, run.results, run.plan.map(hand => hand.game));
    }
    run.finished = true;
  }
  save();

  renderBattle();
  el('battleEndRow').hidden = false;

  const tally = run.results.filter(Boolean).length;
  if (run.finished) {
    analytics.dailyComplete(run.token, { correct: tally, number: run.number, scored: run.scored, hands: DAILY_HANDS });
    // Completing the daily is the habit loop. Give it the same return hooks
    // (share, install, calendar reminder, streak) as a five-hand session
    // instead of ending on a single line of verdict text.
    renderSessionSummary(null, run);
  }
  const say = optimal
    ? goodRead(why)
    : `Not quite. ${betterPlay(review)}`;
  const verdict = run.finished
    ? (run.scored
        ? `Daily Drill #${run.number} complete: ${tally} of ${DAILY_HANDS} correct. Come back tomorrow for #${run.number + 1} (unlocks in ${formatDailyCountdown()}). Your streak is ${fmt(profile.daily.streak)}.${[3, 7, 14].includes(profile.daily.streak) ? ' Streak milestone!' : ''}`
        : `Practice replay done: ${tally} of ${DAILY_HANDS} correct. No new XP or score today.`)
    : `${tally} correct so far. Next: Daily Drill hand ${run.index + 1} of ${DAILY_HANDS}.`;
  const full = `${endSentence(line)} ${say} ${verdict}`;
  el('masterLine')._dataset = { full };
  el('masterPrompt').hidden = true;
  typewriter(el('masterLine'), full);

  advice = null;
  el('coachPanel').hidden = true;
  el('why').hidden = true;
  el('btnNext').textContent = run.finished ? 'Back to home' : 'Next hand';
  const cue = run.finished ? 'badge' : optimal ? 'win' : 'lose';
  audio.sfx(cue);
  haptics.buzz(cue === 'badge' ? 'badge' : cue === 'win' ? 'correct' : 'wrong', audio.isMuted());
  flashScene(optimal);
}

/* ---- video poker ---- */
function toggleVpHold(index) {
  if (!round || round.drawn) return;
  toggleHold(round, index);
  advice = null;
  el('coachPanel').hidden = true;
  el('why').hidden = true;
  hideHoldHint();
  try { localStorage.setItem('pg_hold_hint', '1'); } catch {}
  haptics.buzz('tap', audio.isMuted());
  const cardBtn = el('zones')?.querySelector(`.card[data-seat="${index}"]`);
  if (cardBtn && round.hand[index]) {
    const held = Boolean(round.holds[index]);
    const card = round.hand[index];
    const name = `${rankLabel(card.r)} of ${SUIT_NAME[card.s]}`;
    cardBtn.dataset.held = String(held);
    cardBtn.setAttribute('aria-pressed', String(held));
    cardBtn.setAttribute('aria-label', `${name}, ${held ? 'held' : 'to be redrawn'}`);
    el('pays').textContent = `Holding ${round.holds.filter(Boolean).length} of 5 cards`;
    const drawBtn = el('btnDraw');
    if (drawBtn) drawBtn.classList.toggle('primary', !handDone && round.holds.some(Boolean));
    renderStatus();
    return;
  }
  renderBattle();
}

function doDraw() {
  if (!round || round.drawn || handDone) return;
  acted = true;
  trackDecision('draw');
  // Grade the hold against the coach's answer rather than against whatever
  // advice happens to be on screen: a hold played correctly without opening
  // the panel is still the correct hold.
  const best = vpBest();
  const optimal = best.optimal.some((pattern) => pattern.join('') === round.holds.join(''));
  const review = {
    situation: round.hand.map(cardLabel).join(' '),
    quiz: { choices: Array.from({ length: 32 }, (_, mask) => mask.toString(2).padStart(5, '0')),
      optimal: best.optimal.map(pattern => pattern.map(Number).join('')) },
    chosen: 'Hold ' + (round.hand.filter((_, i) => round.holds[i]).map(cardLabel).join(' ') || 'none'),
    correction: 'Hold ' + (round.hand.filter((_, i) => best.holds[i]).map(cardLabel).join(' ') || 'none') + `. Average return: ${returnPerDollar(best.ev)} on this pay table.`,
  };
  // Snapshot dealt hand before drawRound() replaces discarded slots so tied
  // optimal holds always explain the dealt cards that were held, not draws.
  const dealtHand = round.hand.slice();
  // The pay table lists the average return per hand. The draw result is shown
  // for learning; the decision score comes from the hold, not the payout.
  drawRound(round);
  round.holdBest = optimal;
  const keptBest = dealtHand.filter((_, i) => (optimal ? round.holds[i] : best.holds[i]));
  settleHand({
    optimal,
    difficulty: handDifficulty(round.result),
    review,
    why: `${reasonFor(keptBest, variantById(round.variantId))} Average return: ${returnPerDollar(best.ev)}.`,
    line: `Result: ${round.winLabel}.`,
  });
}

/* ---- blackjack ---- */
function bjAct(action) {
  if (handDone || !round || round.settled) return;
  if (!legalActions(round).includes(action)) return;
  acted = true;
  const before = bjBest(round); // grade against the state the player is deciding in
  const betterCopy = blackjackCorrection(before.alternatives, action);
  const review = {
    situation: `${round.hands[round.activeHand].cards.map(cardLabel).join(' ')} against ${cardLabel(round.dealerUpcard)}`,
    chosen: ACTION_LABEL[action],
    type: bjSituationType(round),
    quiz: { choices: legalActions(round), optimal: before.optimal ?? [before.action] },
    correction: betterCopy
      ? `${betterCopy} Under this gym’s rules.`
      : `${ACTION_LABEL[before.action]}. Average result: ${resultPerDollar(before.ev)} under this gym’s rules.`,
  };
  if (action === 'hit') bjHit(round);
  else if (action === 'stand') bjStand(round);
  else if (action === 'double') bjDouble(round);
  else if (action === 'split') bjSplit(round);
  else return;

  decisions.push({ action, optimal: Boolean(before.optimal?.includes(action)), review,
    why: `${ACTION_LABEL[before.action]} ${resultPerDollar(before.ev)}, the best of your choices.` });
  trackDecision(action);
  advice = null;
  el('coachPanel').hidden = true;
  el('why').hidden = true;

  if (round.settled) settleBlackjack();
  else renderBattle();
}

function settleBlackjack() {
  // Defensive fallback for a natural that slipped past the pre-deal filter
  // (for example from a malformed authored drill). A hand with no decision
  // never scores; deal again instead.
  if (!decisions.length) {
    if (drillMode || profile?.activeSession?.reelClip) {
      // Authored drills/reel hands are validated to avoid naturals. If one is
      // ever malformed, settle it without a score rather than looping forever.
      settleHand({ optimal: false, difficulty: 1, line: outcomeLabel(round) });
      return;
    }
    startHand();
    return;
  }
  const misses = decisions.filter(d => !d.optimal).map(d => d.review).filter(Boolean);
  settleHand({
    optimal: decisions.every((d) => d.optimal),
    review: misses[0],
    misses,
    why: decisions.length === 1 ? decisions[0].why : `${decisions.length} decisions, each one the best play.`,
    // handDifficulty reads a hand category, which blackjack rounds do not have
    // (round.result is a word). The difficulty here is the decision count: the
    // more places the player had to be right, the more a correct round is worth.
    difficulty: 1 + Math.min(decisions.length, 4) * 0.35,
    line: outcomeLabel(round),
  });
}

/* ---- baccarat ---- */
function renderQuizButtons() {
  const quiz = round?.quiz;
  const row = el('rowBet');
  if (!quiz) return;
  row.innerHTML = '';
  for (const option of quiz.options) {
    const button = document.createElement('button');
    button.textContent = option;
    button.dataset.quizAnswer = option;
    button.dataset.quizCorrect = option === quiz.correct ? 'true' : 'false';
    button.dataset.key = { BANKER: 'B', PLAYER: 'P', TIE: 'T' }[option] ?? String(quiz.options.indexOf(option) + 1);
    button.disabled = handDone;
    button.onclick = () => {
      audio.sfx('chip');
      bacAnswer(option);
    };
    row.appendChild(button);
  }
}

function bacAnswer(choice) {
  if (handDone || !round?.quiz) return;
  acted = true;
  trackDecision(choice);
  const quiz = round.quiz;
  const correct = choice === quiz.correct;
  settleHand({
    optimal: correct,
    difficulty: 1,
    review: {
      situation: quiz.prompt,
      chosen: choice,
      correction: quiz.reason,
      quiz: { choices: quiz.options, optimal: [quiz.correct] },
    },
    line: correct ? `Correct. ${quiz.correct}.` : `Not quite. ${choice} is not the answer. The answer is ${quiz.correct}.`,
  });
}

/* ---- hold'em ---- */
function togglePick(index) {
  if (handDone) return;
  if (picked.has(index)) picked.delete(index);
  else if (picked.size < 5) picked.add(index);
  const cards = el('zones')?.querySelectorAll('.card[data-picked]');
  const cardBtn = cards?.[index];
  const card = round?.hand7?.[index];
  if (cardBtn && card) {
    const isPicked = picked.has(index);
    const name = `${rankLabel(card.r)} of ${SUIT_NAME[card.s]}`;
    cardBtn.dataset.picked = String(isPicked);
    cardBtn.setAttribute('aria-pressed', String(isPicked));
    cardBtn.setAttribute('aria-label', `${name}, ${isPicked ? 'picked' : 'not picked'}`);
    el('pays').textContent = `Pick five of seven cards for your best hand. ${picked.size} picked.`;
    el('btnConfirm').disabled = handDone || picked.size !== 5;
    el('btnClear').disabled = handDone || picked.size === 0;
    renderStatus();
    return;
  }
  renderBattle();
}

function heConfirm() {
  if (handDone || picked.size !== 5) return;
  acted = true;
  trackDecision('confirm');
  const chosen = round.hand7.filter((_, i) => picked.has(i));
  const optimal = playsBestFive(round.hand7, chosen);
  settleHand({
    optimal,
    review: { quiz: bestFiveQuiz(round.hand7), situation: round.hand7.map(cardLabel).join(' '), chosen: chosen.map(cardLabel).join(' '), correction: `${round.result.label}: ${round.result.cards.map(cardLabel).join(' ')}. Choose five cards for the highest-ranking hand; equally ranked selections are accepted.` },
    difficulty: handDifficulty(round.result),
    line: optimal
      ? `You read the board. Your best five is ${round.result.label}.`
      : `Those five are not the best hand. The best five is ${round.result.label}.`,
  });
}

/* ---------------- coach ---------------- */
function buildAdvice() {
  return buildAdviceFor({
    gameId,
    round,
    handDone,
    vpBest,
    bjBest,
    bacBest,
    onApplyVp: (holds) => { setHolds(round, holds); renderBattle(); },
    onApplyBj: (action) => bjAct(action),
    onApplyBac: (choice) => bacAnswer(choice),
    onApplyHe: (indices) => { picked = new Set(indices); renderBattle(); },
  });
}

function showCoach() {
  if (handDone || dailyMode) return;
  advice = buildAdvice();
  if (!advice) return;
  el('advice').textContent = advice.text;
  el('why').hidden = true;
  el('btnApply').disabled = false;
  el('coachPanel').hidden = false;
  // Opening the coach reveals the answer, so this hand is a learning rep: it can
  // still teach (XP, practice record) but it can never score or count.
  coachedHand = true;
  renderStatus();
}

el('btnAsk').onclick = () => { cancelAutoAdvance(); showCoach(); };
el('btnWhy').onclick = () => {
  if (!advice) return;
  el('why').textContent = advice.why;
  el('why').hidden = false;
};
el('btnApply').onclick = () => {
  if (!advice || handDone) return;
  advice.apply();
};

/* ---------------- battle controls ---------------- */
el('btnDeal').onclick = () => { cancelAutoAdvance(); if (handDone) el('btnNext').click(); };
el('btnDraw').onclick = doDraw;
el('btnHit').onclick = () => bjAct('hit');
el('btnStand').onclick = () => bjAct('stand');
el('btnDouble').onclick = () => bjAct('double');
el('btnSplit').onclick = () => bjAct('split');
el('btnBanker').onclick = () => bacAnswer('BANKER');
el('btnPlayer').onclick = () => bacAnswer('PLAYER');
el('btnTie').onclick = () => bacAnswer('TIE');
el('btnConfirm').onclick = heConfirm;
el('btnClear').onclick = () => { if (!handDone) { picked = new Set(); renderBattle(); } };

el('btnNext').onclick = () => {
  cancelAutoAdvance();
  // Hide the row immediately so a fast second tap cannot skip or double-deal
  // the next hand while the screen is changing.
  el('battleEndRow').hidden = true;
  if (dailyMode && dailyRun) {
    if (dailyRun.finished) {
      dailyMode = false;
      dailyRun = null;
      renderMap();
      show('scr-map');
      return;
    }
    loadDailyHand();
    return;
  }
  if (awaitingBadge) {
    awaitingBadge = false;
    renderMap();
    show('scr-map');
    return;
  }
  startHand();
};

function advanceCoachDialogue() {
  // Tapping the coach card reveals the whole line at once. It never moves on:
  // "Next hand" is the one continue button, and a tap meant to read the line
  // was skipping the result (playtest 2026-11-14).
  finishTyping(el('masterLine'));
}
el('masterBox').onclick = advanceCoachDialogue;
el('masterBox').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.stopPropagation();
    advanceCoachDialogue();
  }
};

// Keyboard play (src/rpg/keys.js). A key only ever clicks a visible, enabled
// on-screen button or selects a card, so it can do nothing a click could not.
function usable(button) {
  return button && !button.disabled && button.getClientRects().length > 0 && !button.closest('[hidden]');
}
document.addEventListener('keydown', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (shouldIgnoreKey({
    key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
    targetTag: target?.tagName, targetEditable: target?.isContentEditable, targetRole: target?.getAttribute('role'),
  })) return;
  const screen = document.querySelector('.screen:not([hidden])')?.id?.replace('scr-', '');
  const promoteDaily = Boolean(el('btnDaily') && !el('btnDaily').hidden && el('btnDaily').classList.contains('primary'));
  const action = keyAction(e.key, { screen, game: gameId, handDone, promoteDaily });
  if (!action) return;
  if (action.card !== undefined) {
    if (gameId === 'videopoker') {
      if (round && !round.drawn && !handDone) { e.preventDefault(); toggleVpHold(action.card); }
      return;
    }
    const card = el('zones').querySelectorAll('.card[data-picked]')[action.card];
    if (usable(card)) { e.preventDefault(); card.click(); }
    return;
  }
  if (action.option !== undefined || action.quiz) {
    const options = [...el('rowBet').querySelectorAll('button')];
    const choice = action.quiz ? options.find(b => b.dataset.quizAnswer === action.quiz) : options[action.option];
    if (usable(choice)) { e.preventDefault(); choice.click(); }
    return;
  }
  const button = action.buttons.map(id => el(id)).find(usable);
  if (button?.id === 'btnNext' && !el('sessionSummary').hidden) return;
  if (button) { e.preventDefault(); button.click(); }
});

// Returning trainers land on their home screen; first-time visitors get dropped
// straight into a five-hand blackjack session so the first hand happens in one
// page load instead of two or three taps. The title screen (daily drill,
// choose style, etc.) is still reachable from HOME.
const returning = Boolean(profile);
let lastVisitDay = profile ? storedFlag('pg_last_visit_day') : null;
if (profile && !lastVisitDay) {
  const sessionDays = (profile.sessions ?? []).map(s => {
    try { return localDayKey(new Date(s.completedAt)); } catch { return null; }
  }).filter(Boolean);
  const dailyDays = (profile.daily?.history ?? []).map(e => e?.key).filter(k => typeof k === 'string');
  if (profile.daily?.lastKey) dailyDays.push(profile.daily.lastKey);
  const all = [...sessionDays, ...dailyDays].sort();
  // A save can exist before its first completed session or drill (someone who
  // opened the trainer and left). Without this fallback those returning visits
  // report a null gap, which is the exact shape seen on Oct 22-23. createdAt is
  // written when the save is created, so it always has a day to compare.
  let createdDay = null;
  try { createdDay = profile.createdAt ? localDayKey(new Date(profile.createdAt)) : null; } catch { createdDay = null; }
  lastVisitDay = all.length ? all[all.length - 1] : createdDay;
}
const daysSinceLastVisit = lastVisitDay ? dayGap(localDayKey(), lastVisitDay) : null;
// Write the visit day on every load, not only when a save exists. Otherwise a
// first-time visitor who comes back tomorrow still reports days_since_last_visit
// as null, and the retention report cannot measure the gap.
try { localStorage.setItem('pg_last_visit_day', localDayKey()); } catch {}

function showProRestoreUI() { return showProRestoreUIView(backupCtx()); }
const preview = document.visibilityState !== 'visible';
analytics.openTrainer({
  entry: trainerEntry,
  returning,
  days_since_last_visit: daysSinceLastVisit,
  first_screen: isFirstVisitScreen() ? 'quick_deal' : 'menu',
  ...(preview ? { preview: true } : {}),
});
// Attach the save state to the stable device id created by the loader, so
// retention and funnel reports can segment by class, level and experience.
// Everything here is game state; no name, email or device fingerprint is sent.
if (typeof window.pgIdentify === 'function') {
  window.pgIdentify({
    trainer_class: profile?.classId ?? null,
    level: profile ? levelFromXp(profile.xp).level : null,
    hands_played: profile?.handsPlayed ?? 0,
    returning,
    days_since_last_visit: daysSinceLastVisit,
  });
}
function startFromEntry() {
  const wantsDaily = Boolean(entryParams.daily);
  const wantsPractice = Boolean(requestedGym);
  if (!wantsDaily && !wantsPractice) return false;

  let started = false;
  let canceled = false;
  let timer = null;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const cleanup = () => {
    clearTimer();
    document.removeEventListener('pointerdown', onInput, true);
    document.removeEventListener('touchstart', onInput, true);
    document.removeEventListener('click', onInput, true);
    document.removeEventListener('keydown', onInput, true);
    document.removeEventListener('visibilitychange', scheduleStart);
  };
  const cancelEntry = () => {
    canceled = true;
    requestedGym = null;
    requestedDrill = null;
    requestedReel = null;
    pendingReel = null;
    cleanup();
  };
  const begin = (auto = autoScheduled) => {
    if (started || canceled) return;
    if (document.visibilityState !== 'visible') {
      // A hidden load is a preview, not a play. Wait for visibilitychange.
      clearTimer();
      return;
    }
    autoScheduled = false;
    started = true;
    autoStart = Boolean(auto);
    cleanup();
    if (!profile) {
      profile = createProfile(DEFAULT_CLASS);
      profile.createdAt = new Date().toISOString();
      save();
      applyPalette(DEFAULT_CLASS);
      identifyProfile(profile);
    }
    if (wantsDaily) {
      sharedDaily = false;
      startDaily('daily_link');
    } else {
      enterTraining();
    }
  };
  const scheduleStart = () => {
    if (started || canceled) return;
    clearTimer();
    if (document.visibilityState === 'visible') {
      autoScheduled = true;
      timer = setTimeout(begin, ENTRY_START_DELAY_MS);
    }
  };
  const isControl = target => {
    const match = target?.closest?.('button, a, input, select, textarea, summary, label, [role="button"]');
    return Boolean(match && match.id !== 'btnSound' && match.id !== 'btnHaptics');
  };
  function onInput(event) {
    if (started || canceled) return;
    if (event.type === 'keydown') {
      // Let the browser handle navigation/modifier keys and controls. A normal
      // key on the page itself is an intentional start.
      if (event.key === 'Tab' || event.key === 'Escape' || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isControl(event.target)) { cancelEntry(); return; }
    } else if (isControl(event.target)) {
      // A real button/link has its own action; do not race it with auto-start.
      cancelEntry();
      return;
    }
    if (event.target?.closest?.('#btnSound, #btnHaptics')) return;
    begin(false);
  }

  // Show the promised entry as a preview while the visibility/input gate is
  // pending. The title screen already makes the Daily or practice action clear.
  if (profile) { renderMap(); show('scr-map'); }
  else { initTitle(); }

  document.addEventListener('pointerdown', onInput, { capture: true, passive: true });
  document.addEventListener('touchstart', onInput, { capture: true, passive: true });
  document.addEventListener('click', onInput, { capture: true, passive: true });
  document.addEventListener('keydown', onInput, true);
  document.addEventListener('visibilitychange', scheduleStart);
  scheduleStart();
  return true;
}
if (wantsProRestore) {
  showProRestoreUI();
} else if (!startFromEntry()) {
  if (profile) { renderMap(); show('scr-map'); }
  else { initTitle(); }
}
