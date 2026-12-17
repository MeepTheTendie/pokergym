import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  coachStatusFor, buildAdviceFor, goodRead, betterPlay, coachVerdictCopy,
} from '../web/ui/battle-games.js';
import { variantById, DEFAULT_VARIANT } from '../src/games/videopoker.js';
import { bestHold } from '../src/coach/videopoker.js';
import { newRound as newBjRound, outcomeLabel } from '../src/games/blackjack.js';
import { bestAction as bjBest } from '../src/coach/blackjack.js';
import { bestBet as bacBest } from '../src/coach/baccarat.js';
import { newRound as newHeRound } from '../src/games/holdem.js';
import { seededRng } from '../src/cards.js';

const vpRound = (variantId = DEFAULT_VARIANT.id) => ({
  game: 'videopoker',
  variantId,
  hand: [
    { r: 14, s: 0 }, { r: 13, s: 0 }, { r: 12, s: 0 }, { r: 7, s: 1 }, { r: 2, s: 2 },
  ],
  holds: [false, false, false, false, false],
  drawn: false,
  winLabel: 'Nothing',
  payout: 0,
  holdBest: false,
});

const bjRoundForTest = (p1, p2, up) => {
  const r = newBjRound(seededRng(10), {
    player: [{ r: p1, s: 0 }, { r: p2, s: 1 }],
    dealer: [{ r: up, s: 2 }, { r: 6, s: 3 }],
  });
  return r;
};

test('coach meter stays neutral before an action or coach request across all four games', () => {
  for (const [gameId, round] of [
    ['videopoker', vpRound()],
    ['blackjack', bjRoundForTest(10, 6, 10)],
    ['baccarat', { quiz: { type: 'select', options: ['BANKER', 'PLAYER', 'TIE'], correct: 'BANKER', deal: true } }],
    ['holdem', newHeRound(seededRng(1))],
  ]) {
    const status = coachStatusFor({
      gameId,
      round,
      handDone: false,
      coachedHand: false,
      acted: false,
      coachPanelHidden: true,
      decisions: [],
      vpBest: () => bestHold(round.hand, { variant: variantById(round.variantId) }),
      bjBest,
      bacBest,
      outcomeLabel,
    });
    assert.equal(status.grade, 'Your call', `${gameId} neutral grade`);
    assert.equal(status.pct, 0, `${gameId} neutral gauge`);
  }
});

test('blackjack coach meter does not spoil post-hit decisions when coach panel is hidden', () => {
  const round = bjRoundForTest(10, 2, 6);
  const hidden = coachStatusFor({
    gameId: 'blackjack',
    round,
    handDone: false,
    coachedHand: true,
    acted: true,
    coachPanelHidden: true,
    decisions: [],
    bjBest,
    outcomeLabel,
  });
  assert.equal(hidden.grade, 'Your call');
  assert.equal(hidden.text, 'Choose your answer.');

  const revealed = coachStatusFor({
    gameId: 'blackjack',
    round,
    handDone: false,
    coachedHand: true,
    acted: true,
    coachPanelHidden: false,
    decisions: [],
    bjBest,
    outcomeLabel,
  });
  assert.notEqual(revealed.grade, 'Your call');
  assert.match(revealed.text, /^Best play:/);
});

test("hold'em grade reads Your call before Confirm five and reveals best five afterwards", () => {
  const round = newHeRound(seededRng(7));
  const before = coachStatusFor({
    gameId: 'holdem',
    round,
    handDone: false,
    coachedHand: false,
    acted: false,
    coachPanelHidden: true,
    decisions: [],
  });
  assert.equal(before.grade, 'Your call');

  const after = coachStatusFor({
    gameId: 'holdem',
    round,
    handDone: true,
    coachedHand: false,
    acted: true,
    coachPanelHidden: true,
    decisions: [],
  });
  assert.equal(after.grade, round.result.label);
});

test('baccarat third-card rule quiz shows its own answer instead of Banker default', () => {
  const round = {
    quiz: { type: 'rule', options: ['DRAW', 'STAND'], correct: 'STAND', reason: 'Banker 6 stands on a 5.', deal: true },
  };
  const status = coachStatusFor({
    gameId: 'baccarat',
    round,
    handDone: false,
    coachedHand: true,
    acted: false,
    coachPanelHidden: false,
    bacBest,
  });
  assert.equal(status.grade, 'STAND');
  assert.equal(status.text, 'Banker 6 stands on a 5.');

  const advice = buildAdviceFor({
    gameId: 'baccarat',
    round,
    handDone: false,
    bacBest,
    onApplyBac: () => {},
  });
  assert.equal(advice.text, 'STAND.');
  assert.equal(advice.why, 'Banker 6 stands on a 5.');
});

test('baccarat odds panel highlights best side only after the hand settles', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /const on = handDone && alt\.side === best\.side;/);
});

test('a missed hand names the better play and distinguishes right vs wrong VP holds', () => {
  const rightDraw = coachStatusFor({
    gameId: 'videopoker',
    round: { ...vpRound(), drawn: true, winLabel: 'Nothing', payout: 0, holdBest: true },
    handDone: true,
    decisions: [],
  });
  assert.equal(rightDraw.text, 'The draw made no paying hand. The hold was still the right play.');

  const wrongDraw = coachStatusFor({
    gameId: 'videopoker',
    round: { ...vpRound(), drawn: true, winLabel: 'Nothing', payout: 0, holdBest: false },
    handDone: true,
    decisions: [],
  });
  assert.equal(wrongDraw.text, 'The draw made no paying hand, and a different hold was the better play.');

  const miss = coachVerdictCopy({
    coached: false,
    coachPanelOpen: false,
    optimal: false,
    review: { correction: 'Hold A K Q' },
  });
  assert.equal(miss, 'Not quite. Better play: Hold A K Q.');
  assert.doesNotMatch(miss, /here is why/);
});

test('Ask coach names the cards to keep in cents per dollar and never leaks bare decimals', () => {
  const round = vpRound();
  const advice = buildAdviceFor({
    gameId: 'videopoker',
    round,
    handDone: false,
    vpBest: () => bestHold(round.hand, { variant: variantById(round.variantId) }),
    onApplyVp: () => {},
  });
  assert.match(advice.text, /^Keep A♠ K♠ Q♠\./);
  assert.match(advice.why, /¢/);

  const trash = {
    ...vpRound(),
    hand: [{ r: 9, s: 0 }, { r: 7, s: 1 }, { r: 5, s: 2 }, { r: 3, s: 3 }, { r: 2, s: 0 }],
  };
  const discardAdvice = buildAdviceFor({
    gameId: 'videopoker',
    round: trash,
    handDone: false,
    vpBest: () => bestHold(trash.hand, { variant: variantById(trash.variantId) }),
    onApplyVp: () => {},
  });
  assert.match(discardAdvice.text, /^Draw five new cards\./);
});

test('a correct play includes its reason via goodRead and betterPlay formats corrections', () => {
  assert.equal(goodRead('Splitting escapes 16'), 'Good read. Splitting escapes 16.');
  assert.equal(betterPlay({ correction: 'Split 8s' }), 'Better play: Split 8s.');
  assert.match(betterPlay(null), /Review my mistakes/);
});
