import { deserialize, serialize, validMistakeQuiz, validMistakeBox, validMistakeDue, SESSION_HANDS, DAILY_HISTORY_CAP, count, text, game, list, dayKey, isoDate, sessionResults, isValidProField } from './state.js';
import { GYM_BY_ID } from './gyms.js';
import { validDailyGames, validDailyPlan, DAILY_HANDS } from './daily.js';

import { validDrillPlan } from './drills.js';
import { normalizeClipId } from './reel-clips.js';

const session = s => s && GYM_BY_ID[s.gymId] && count(s.played) && s.played <= SESSION_HANDS && count(s.optimal) && s.optimal <= s.played && isoDate(s.startedAt) && (s.results === undefined || sessionResults(s.results, s.played)) && (s.drill === undefined || validDrillPlan(s.drill, GYM_BY_ID[s.gymId].game)) && (s.reelClip === undefined || Boolean(normalizeClipId(s.reelClip)));
const dayResults = r => Array.isArray(r) && r.length === DAILY_HANDS && r.every(v => typeof v === 'boolean');
const daily = d => d && typeof d === 'object' && !Array.isArray(d) &&
  (d.lastKey == null || dayKey(d.lastKey)) &&
  count(d.streak) && count(d.best) && d.best >= d.streak &&
  (d.restKey == null || dayKey(d.restKey)) &&
  list(d.history, DAILY_HISTORY_CAP, e => e && typeof e === 'object' && dayKey(e.key) && dayResults(e.results) &&
    (e.games === undefined || validDailyGames(e.games))) &&
  (d.progress == null || (typeof d.progress === 'object' && !Array.isArray(d.progress) &&
    dayKey(d.progress.key) && count(d.progress.index) && d.progress.index < DAILY_HANDS &&
    Array.isArray(d.progress.results) && d.progress.results.every(v => typeof v === 'boolean') &&
    d.progress.results.length === d.progress.index &&
    (d.progress.plan === undefined || validDailyPlan(d.progress.plan))));

const nonEmptyText = (s, max) => text(s, max) && s.trim().length > 0;
const uniqueList = (xs, max, check) => list(xs, max, check) && new Set(xs).size === xs.length;

// External backups require stronger validation than legacy local saves.
export function readBackup(raw) {
  if (typeof raw !== 'string' || raw.length > 100000) throw new Error('Invalid backup');
  const p = deserialize(raw);
  if (!p || !text(p.name, 100) || !GYM_BY_ID[p.gym] ||
      !['xp', 'score', 'streak', 'bestStreak', 'handsPlayed', 'handsOptimal'].every(k => count(p[k])) || p.handsOptimal > p.handsPlayed ||
      p.bestStreak < p.streak ||
      !['focus', 'nerve', 'read'].every(k => count(p.stats?.[k])) ||
      !uniqueList(p.badges, 4, id => Boolean(GYM_BY_ID[id])) ||
      !uniqueList(p.lessonsDone, 4, game) ||
      (p.practice != null && (typeof p.practice !== 'object' || Array.isArray(p.practice) || !Object.entries(p.practice).every(([id, s]) => game(id) && count(s?.played) && count(s?.optimal) && s.optimal <= s.played && (s.recent === undefined || (Array.isArray(s.recent) && s.recent.length <= 20 && s.recent.every(v => typeof v === 'boolean')))))) ||
      (p.mistakes != null && !list(p.mistakes, 20, m => m && game(m.game) && nonEmptyText(m.situation, 600) && nonEmptyText(m.chosen, 600) && nonEmptyText(m.correction, 1200) && (m.box == null || validMistakeBox(m.box)) && (m.due == null || validMistakeDue(m.due)) && (m.mastered == null || typeof m.mastered === 'boolean') && (m.reviews == null || count(m.reviews)) && (m.quiz == null || validMistakeQuiz(m.quiz, m.game)) && (m.retries == null || (m.quiz && count(m.retries.attempted) && count(m.retries.correct) && m.retries.correct <= m.retries.attempted)))) ||
      (p.activeSession != null && (!session(p.activeSession) || p.activeSession.played >= SESSION_HANDS)) ||
      (p.daily != null && !daily(p.daily)) ||
      (p.sessions != null && !list(p.sessions, 30, s => session(s) && s.played === SESSION_HANDS && isoDate(s.completedAt))) ||
      (p.pro !== undefined && !isValidProField(p.pro))) throw new Error('Invalid backup');
  return p;
}
export function writeBackup(profile) {
  const raw = serialize(profile);
  readBackup(raw);
  return raw;
}
