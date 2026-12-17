import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProfile, applyResult, sanitizeProfile, setDailyProgress, completeDaily, dailyCompleted,
} from '../src/rpg/state.js';
import { readBackup, writeBackup } from '../src/rpg/backup.js';
import { dailySession, dailyPlan } from '../src/rpg/daily.js';
import { newRound as newBjRound, legalActions } from '../src/games/blackjack.js';
import { coachVerdictCopy } from '../web/ui/battle-games.js';
import { seededRng } from '../src/cards.js';

test('the Daily Drill owns its seeded plan independently of any active drill session', () => {
  const key = '2026-11-20';
  const expected = dailyPlan(key);
  const { plan, index, results } = dailySession(key, null);
  assert.deepEqual(plan, expected);
  assert.equal(index, 0);
  assert.deepEqual(results, []);
});

test('a coached hand earns XP cleanly and never awards score or streak credit', () => {
  const base = createProfile('dealer');
  const { profile, points, gained } = applyResult(base, {
    optimal: true, difficulty: 1, game: 'blackjack', coached: true,
  });
  assert.equal(points, 0);
  assert.ok(gained > 0);
  assert.equal(profile.score, 0);
  assert.equal(profile.streak, 0);
});

test('daily progress persists cleanly and never overwrites completion on replay', () => {
  const key = '2026-11-20';
  let p = createProfile('dealer');
  p = setDailyProgress(p, { key, plan: dailyPlan(key), index: 2, results: [true, false] });
  assert.equal(p.daily.progress.index, 2);
  p = completeDaily(p, key, [true, false, true, true, true], ['blackjack', 'videopoker', 'baccarat', 'holdem', 'blackjack']);
  assert.equal(dailyCompleted(p, key), true);
  assert.equal(p.daily.progress, null);
  p = completeDaily(p, key, [false, false, false, false, false], ['blackjack', 'videopoker', 'baccarat', 'holdem', 'blackjack']);
  assert.deepEqual(p.daily.history[0].results, [true, false, true, true, true]);
  assert.equal(p.daily.streak, 1);
});

test('natural blackjack settles immediately with zero legal player actions', () => {
  const natural = newBjRound(seededRng(1), {
    player: [{ r: 14, s: 0 }, { r: 13, s: 1 }],
    dealer: [{ r: 6, s: 2 }, { r: 9, s: 3 }],
  });
  assert.equal(natural.settled, true);
  assert.deepEqual(legalActions(natural), []);
});

test('backup restore sanitizes fields cleanly and coach verdict explains panel state', () => {
  const base = createProfile('scholar');
  const roundTrip = sanitizeProfile(readBackup(writeBackup(base)));
  assert.equal(roundTrip.classId, 'scholar');
  assert.equal(sanitizeProfile({ classId: 'invalid' }), null);

  assert.match(
    coachVerdictCopy({ coached: true, coachPanelOpen: false, optimal: false, review: { correction: 'Stand' } }),
    /Better play: Stand\. Coach used during this hand/,
  );
});
