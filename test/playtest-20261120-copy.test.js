import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todayHeroTitle } from '../web/ui/map.js';
import { coachVerdictCopy, buildAdviceFor } from '../web/ui/battle-games.js';
import { battleMessage } from '../src/rpg/battle-copy.js';
import { bestAction as bjBest } from '../src/coach/blackjack.js';
import { newRound as newBjRound } from '../src/games/blackjack.js';
import { seededRng } from '../src/cards.js';
import { blackjackCorrection } from '../src/ui/ev-copy.js';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

test('a finished Daily Drill stops asking "Can you get 5 out of 5?"', () => {
  assert.match(html, /<p class="today-hero-title" id="todayTitle">Can you get 5 out of 5\?<\/p>/);
  const key = '2026-11-20';
  assert.equal(todayHeroTitle({ lastKey: null, history: [] }, key, 5), 'Can you get 5 out of 5?');
  assert.equal(
    todayHeroTitle({ lastKey: key, history: [{ key, results: [true, false, true, true, true] }] }, key, 5),
    'You got 4 out of 5 today.',
  );
});

test('the trainer card names the best run, not a second streak', () => {
  assert.match(html, /<span class="trainer-streak-badge"><small>Best run of correct plays<\/small>/);
  assert.doesNotMatch(html, /Best streak/);
  assert.doesNotMatch(html, /class="streak-flame"/);
});

test('the coach does not repeat the gym leader name inside the verdict copy', () => {
  const verdict = coachVerdictCopy({
    coached: false,
    coachPanelOpen: false,
    optimal: false,
    review: { correction: 'Stand' },
  });
  assert.doesNotMatch(verdict, /Baron|Royale|Oracle|Sage/);
});

test('the baccarat deal line knows which quiz it is introducing', () => {
  const commission = battleMessage('baccarat', { quizType: 'commission' });
  const tie = battleMessage('baccarat', { quizType: 'tieodds' });
  assert.notEqual(commission, tie);
});

test('a blackjack miss names both actions and their cents per $1 bet without bare decimals', () => {
  const r = newBjRound(seededRng(5), {
    player: [{ r: 10, s: 0 }, { r: 6, s: 1 }],
    dealer: [{ r: 10, s: 2 }, { r: 7, s: 3 }],
  });
  const best = bjBest(r);
  const copy = blackjackCorrection(best.alternatives, 'stand');
  assert.match(copy, /Hit/);
  assert.match(copy, /Stand/);
  assert.match(copy, /¢/);

  const advice = buildAdviceFor({
    gameId: 'blackjack',
    round: r,
    handDone: false,
    bjBest,
    onApplyBj: () => {},
  });
  assert.match(advice.text, /¢ per \$1 bet/);
  assert.doesNotMatch(advice.text, /\b-0\.\d{2}\b/);
});
