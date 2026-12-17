// The Daily Drill's first hand is dealt to a cold visitor: a shared ?daily=1
// link starts it 1.5 s after load. These tests pin the fixes for the hand-1
// leak — the hand and its decision buttons must be in the first viewport, the
// opener must be short, and the "your move" nudge must be visible where the
// player is already looking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { revealDelta, REVEAL_GAP } from '../src/ui/reveal.js';
import { battleMessage } from '../src/rpg/battle-copy.js';
import { formatDailyHandLabel } from '../web/ui/battle-games.js';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

test('reveal: a 1366x768 laptop scrolls the action row into view', () => {
  const delta = revealDelta({ cardBottom: 767, controlBottom: 839, viewportHeight: 768 });
  assert.equal(delta, 839 - (768 - REVEAL_GAP));
  assert.ok(delta > 0);
});

test('reveal: a 360x740 phone scrolls the cards clear of the pinned bar', () => {
  const delta = revealDelta({ cardBottom: 763, controlBottom: 740, viewportHeight: 740, barTop: 675 });
  assert.equal(delta, 763 - (675 - REVEAL_GAP));
});

test('reveal: 390x844 already fits and must not scroll', () => {
  const delta = revealDelta({ cardBottom: 763, controlBottom: 844, viewportHeight: 844, barTop: 779 });
  assert.equal(delta, 0);
});

test('reveal: a hand above the pinned bar keeps the page still', () => {
  const delta = revealDelta({ cardBottom: 600, controlBottom: 740, viewportHeight: 740, barTop: 675 });
  assert.equal(delta, 0);
});

test('reveal: unknown or missing boxes never move the page', () => {
  assert.equal(revealDelta({ cardBottom: NaN, controlBottom: 700, viewportHeight: 740 }), 0);
  assert.equal(revealDelta({ cardBottom: undefined, controlBottom: undefined, viewportHeight: 740 }), 0);
});

test('every dealt hand re-checks that its controls are reachable via revealDelta', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /function revealHand\(\)/);
  assert.match(app, /scheduleFirstNudge\(\);\s*\r?\n\s*revealHand\(\);/);
});

test('the Daily opener stays concise and battle label formats live and settled hands', () => {
  const intro = battleMessage('blackjack', { daily: true, dailyIntro: true });
  assert.doesNotMatch(intro, /This is the Daily Drill: five hands across all four games/);
  assert.match(intro, /^Five hands, all four games — the coach grades each one\./);
  assert.equal(formatDailyHandLabel({ number: 42, index: 0, handDone: false, total: 5 }), 'Daily Drill #42 · hand 1 of 5');
  assert.equal(formatDailyHandLabel({ number: 42, index: 1, handDone: true, total: 5 }), 'Daily Drill #42 · hand 1 of 5');
});

test('the first-hand nudge sits where the player can read it', () => {
  assert.match(html, /<div class="statusbox">[\s\S]*?id="firstNudge"[\s\S]*?id="potentialText"/);
  assert.equal((html.match(/id="firstNudge"/g) ?? []).length, 1);
});

test('reveal: hidden bar (barTop 0), off-viewport barTop, and omitted arg behave safely', () => {
  assert.equal(revealDelta(), 0);
  assert.equal(revealDelta({ cardBottom: 400, controlBottom: 450, viewportHeight: 740, barTop: 0 }), 0);
  assert.equal(revealDelta({ cardBottom: 800, controlBottom: 850, viewportHeight: 740, barTop: 900 }), 800 - (740 - REVEAL_GAP));
});
