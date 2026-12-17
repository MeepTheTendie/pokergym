import {
  BLACKJACK_TOTAL, DEALER_STANDS, GAME, MAX_HANDS, sumHand, isBlackjack, legalActions,
} from '../games/blackjack.js';

/*
 * Exact expected-value blackjack coach.
 *
 * The shoe is decomposed into a per-rank count table (ten entries: 2-9, one
 * collapsed entry for every ten-valued card, and one for the ace) so that every
 * branch of every action is enumerated by weight rather than by shuffling.
 * There is no lookup table and no sampling.
 *
 * Returns are in units of one base bet: a win is +1, a push 0, a loss -1, and a
 * two-card natural blackjack is +1.5 (3:2). Doubling returns twice the
 * single-bet value because twice the money is now at risk.
 *
 * How the search works
 * --------------------
 * For a given dealer upcard the coach first builds the exact distribution of
 * the dealer's final hand from the pool of cards the player cannot see (the
 * live shoe plus the hole card, which is never read). Against that
 * distribution it solves, once, "hit as many times as you like, then stand"
 * for every total. That table is what makes unlimited hitting affordable.
 *
 * The table is solved over the number of cards still to be drawn rather than
 * over the total. Totals will not do: a soft hand that draws past 21 drops back
 * to a hard total ten lower, and a hard total ten lower can draw an ace and
 * return to the soft total you started from, so the dependency graph over
 * totals has a cycle. Card count cannot cycle, and the values converge long
 * before the depth cap (MAX_HITS) is reached; tests assert the convergence.
 *
 * Splitting is the only choice that forks the shoe, so it is the only place a
 * fresh dealer distribution is built for a hypothetical shoe. DOCUMENTED
 * SIMPLIFICATION: inside one such fork, further hits of that sub-hand keep the
 * fork's distribution instead of re-deriving it card by card. Removing a card
 * from a 312-card shoe shifts the weights by a few percent, so this moves EV in
 * the fourth decimal place, not the first.
 */

export const ACTION_LABEL = {
  hit: 'Hit',
  stand: 'Stand',
  double: 'Double',
  split: 'Split',
};

export const MAX_SPLIT_DEPTH = 3;
export const MAX_HITS = 10;

export const ACE = 9;
export const TEN = 8;
export const RANKS = 10;
const DIST_SIZE = 6; // index 0 = dealer bust, 1..5 = dealer stood on 17..21

export function cardIndex(rank) {
  if (rank === 14) return ACE;
  if (rank >= 10) return TEN;
  return rank - 2;
}

export function rankOf(index) {
  if (index === ACE) return 14;
  if (index === TEN) return 10;
  return index + 2;
}

export function cardValue(index) {
  return index === ACE ? 11 : index === TEN ? 10 : index + 2;
}

export function shoeCounts(cards) {
  const counts = new Int32Array(RANKS);
  for (const card of cards) counts[cardIndex(card.r)]++;
  return counts;
}

export function countsSize(counts) {
  let n = 0;
  for (let i = 0; i < RANKS; i++) n += counts[i];
  return n;
}

function copyCounts(counts) {
  return Int32Array.from(counts);
}

function idxOf(total, soft) {
  return total * 2 + (soft ? 1 : 0);
}

export function addCard(total, aces, index) {
  let nextTotal = total + cardValue(index);
  let nextAces = aces;
  if (index === ACE) nextAces++;
  while (nextTotal > BLACKJACK_TOTAL && nextAces > 0) {
    nextTotal -= 10;
    nextAces--;
  }
  return { total: nextTotal, aces: nextAces };
}

/* ---- dealer outcome distribution ---------------------------------------- */

/*
 * Memoised on the exact count vector plus the dealer's running total, which
 * together fully determine the distribution. Entries therefore stay valid as
 * the search tree walks hypothetical shoes, and sharing them across calls is
 * what keeps the search in the millisecond range.
 */
const dealerMemo = new Map();
const buildHitsMemo = new Map();
const DEALER_MEMO_LIMIT = 400000;
const BUILD_HITS_MEMO_LIMIT = 50000;
const STRATEGY_CACHE_LIMIT = 20000;

function signature(counts) {
  // One char per rank instead of number concatenation: the collapsed ten-rank
  // count tops out at 96 (4 ranks x 4 suits x 6 decks) and every other rank
  // at 24, so the code points stay distinct and this runs at every node of
  // the recursion.
  let s = '';
  for (let i = 0; i < RANKS; i++) s += String.fromCharCode(counts[i]);
  return s;
}

const BUST_DIST = new Float64Array([1, 0, 0, 0, 0, 0]);
const STAND_DISTS = [17, 18, 19, 20, 21].map((t) => {
  const d = new Float64Array(DIST_SIZE);
  d[t - 16] = 1;
  return d;
});

function dealerDist(counts, total, aces, key) {
  if (total > BLACKJACK_TOTAL) return BUST_DIST;
  if (total >= DEALER_STANDS) return STAND_DISTS[total - 17];
  const memoKey = `${key}:${total}:${aces}`;
  const cached = dealerMemo.get(memoKey);
  if (cached) return cached;

  const dist = new Float64Array(DIST_SIZE);
  const n = countsSize(counts);
  let drawn = 0;
  for (let i = 0; i < RANKS; i++) {
    const c = counts[i];
    if (!c) continue;
    counts[i]--;
    const next = addCard(total, aces, i);
    const sub = dealerDist(counts, next.total, next.aces, signature(counts));
    counts[i]++;
    const w = c / n;
    for (let k = 0; k < DIST_SIZE; k++) dist[k] += w * sub[k];
    drawn += c;
  }
  if (drawn === 0) dist[0] = 1;
  if (dealerMemo.size > DEALER_MEMO_LIMIT) dealerMemo.clear();
  dealerMemo.set(memoKey, dist);
  return dist;
}

/*
 * The game settles a dealer natural before the player is offered any choice
 * (newRound ends the round on the spot). So whenever the coach is asked, the
 * dealer is known NOT to hold blackjack, and the hole card under a ten or an
 * ace cannot be the card that would complete one. The first (hole) draw skips
 * that rank and renormalises; everything after it is unconditioned. Without
 * this, splits and doubles against a 10 or an ace were charged for losing two
 * bets to a dealer natural that can never happen once you are acting, which
 * is what made the coach hit 8-8 against a 10 or an ace.
 */
export function dealerDistribution(counts, upIndex) {
  const start = addCard(0, 0, upIndex);
  const blocked = upIndex === ACE ? TEN : upIndex === TEN ? ACE : -1;
  const work = copyCounts(counts);
  if (blocked < 0) return dealerDist(work, start.total, start.aces, signature(work));
  const n = countsSize(work) - work[blocked];
  const dist = new Float64Array(DIST_SIZE);
  if (n <= 0) {
    dist[0] = 1;
    return dist;
  }
  for (let i = 0; i < RANKS; i++) {
    const c = work[i];
    if (!c || i === blocked) continue;
    work[i]--;
    const next = addCard(start.total, start.aces, i);
    const sub = dealerDist(work, next.total, next.aces, signature(work));
    work[i]++;
    const w = c / n;
    for (let k = 0; k < DIST_SIZE; k++) dist[k] += w * sub[k];
  }
  return dist;
}

export function standAgainst(dist, total) {
  if (total > BLACKJACK_TOTAL) return -1;
  let ev = dist[0];
  for (let t = DEALER_STANDS; t <= BLACKJACK_TOTAL; t++) {
    const p = dist[t - 16];
    if (!p) continue;
    if (total > t) ev += p;
    else if (total < t) ev -= p;
  }
  return ev;
}

export function standEv(counts, cards, upIndex) {
  if (isBlackjack(cards)) return 1.5;
  return standAgainst(dealerDistribution(counts, upIndex), sumHand(cards).total);
}

/* ---- "hit until you stop" table ----------------------------------------- */

const SLOTS = (BLACKJACK_TOTAL + 1) * 2;
const NEXT_IDX = (() => {
  const table = new Int16Array(SLOTS * RANKS).fill(-1);
  for (let total = 0; total <= BLACKJACK_TOTAL; total++) {
    for (let soft = 0; soft < 2; soft++) {
      const idx = idxOf(total, soft);
      for (let i = 0; i < RANKS; i++) {
        const next = addCard(total, soft, i);
        table[idx * RANKS + i] = next.total > BLACKJACK_TOTAL ? -1 : idxOf(next.total, next.aces > 0);
      }
    }
  }
  return table;
})();

/*
 * best[d] is the value of a hand with that total when at most d more cards may
 * be drawn before standing. hitVal[d] is the value of committing to exactly one
 * more card and then playing on with d - 1 left, which is the standalone value
 * of the HIT action.
 */
export function buildHits(dist, weights, maxHits = MAX_HITS) {
  const key = Array.from(dist).join(',') + '|' + signature(weights) + '|' + maxHits;
  const cached = buildHitsMemo.get(key);
  if (cached) return cached;
  const n = countsSize(weights);
  const stand = new Float64Array(SLOTS);
  for (let total = 0; total <= BLACKJACK_TOTAL; total++) {
    const ev = standAgainst(dist, total);
    stand[idxOf(total, false)] = ev;
    stand[idxOf(total, true)] = ev;
  }
  const best = [stand];
  const hitVal = [];
  if (n === 0) {
    for (let d = 1; d <= maxHits; d++) {
      best.push(Float64Array.from(stand));
      hitVal.push(new Float64Array(SLOTS).fill(-1));
    }
    const result = { best, hitVal, n };
    if (buildHitsMemo.size < BUILD_HITS_MEMO_LIMIT) buildHitsMemo.set(key, result);
    return result;
  }
  for (let d = 1; d <= maxHits; d++) {
    const prev = best[d - 1];
    const hv = new Float64Array(SLOTS);
    const row = Float64Array.from(stand);
    for (let total = 4; total <= BLACKJACK_TOTAL; total++) {
      for (let soft = 0; soft < 2; soft++) {
        if (soft === 1 && total < 12) continue;
        const idx = idxOf(total, soft);
        const base = idx * RANKS;
        let sum = 0;
        for (let i = 0; i < RANKS; i++) {
          const c = weights[i];
          if (!c) continue;
          const nextIdx = NEXT_IDX[base + i];
          sum += c * (nextIdx < 0 ? -1 : prev[nextIdx]);
        }
        const value = sum / n;
        hv[idx] = value;
        if (value > row[idx]) row[idx] = value;
      }
    }
    hitVal.push(hv);
    best.push(row);
  }
  const result = { best, hitVal, n };
  if (buildHitsMemo.size < BUILD_HITS_MEMO_LIMIT) buildHitsMemo.set(key, result);
  return result;
}

/* ---- action values ------------------------------------------------------ */

/*
 * Draw exactly one card and then stand: the value of a double before the factor
 * of two, and of a split ace, which takes one card and must stop.
 */
export function hitAndStand(counts, total, soft, dist) {
  const n = countsSize(counts);
  if (n === 0) return -1;
  let sum = 0;
  for (let i = 0; i < RANKS; i++) {
    const c = counts[i];
    if (!c) continue;
    const next = addCard(total, soft, i);
    sum += c * (next.total > BLACKJACK_TOTAL ? -1 : standAgainst(dist, next.total));
  }
  return sum / n;
}

export function doubleEv(counts, cards, upIndex) {
  const { total, soft } = sumHand(cards);
  const dist = dealerDistribution(counts, upIndex);
  return 2 * hitAndStand(counts, total, soft, dist);
}

export function hitEv(counts, cards, upIndex, hits) {
  const { total, soft } = sumHand(cards);
  return hits.hitVal[hits.hitVal.length - 1][idxOf(total, soft)];
}

/*
 * Splitting is the one action that deals twice, so it has to walk two draws
 * across the shoe: P(first card rank) then P(second rank | first). Both cards
 * are removed before the dealer distribution is built, because the dealer draws
 * from what is left. Pairs of identical cards are ordered, which double-counts
 * symmetric outcomes by exactly the right factor (P(i)P(j) + P(j)P(i)), so the
 * plain sum needs no correction.
 */
function splitEvWithBudget(counts, cards, upIndex, splitsLeft, sharedDist) {
  const n = countsSize(counts);
  if (n < 2) return { ev: -2, usedProbs: [1] };
  const isAces = cards[0].r === 14;
  const rem = Math.max(0, splitsLeft - 1);

  const isTenRank = cards[0].r >= 10 && cards[0].r <= 13;
  const nonMatchingTen = cards[0].r === 10 ? 11 : 10;

  // Evaluate one split sub-hand given remaining table-wide split budget.
  // Returns { ev, usedProbs } where usedProbs[u] is P(this sub-hand uses u splits).
  const evalSubHand = (pool, baseCard, drawnRank, dist, hits, flipped, budget) => {
    if (isAces) {
      const pair = flipped ? [{ r: drawnRank, s: 0 }, baseCard] : [baseCard, { r: drawnRank, s: 0 }];
      return { ev: standAgainst(dist, sumHand(pair).total), usedProbs: [1] };
    }
    const evalPair = (pair) => {
      const opts = twoCardOptionsWithBudget(pool, pair, upIndex, dist, hits, budget, true);
      const best = opts.reduce((a, b) => (b.ev > a.ev ? b : a));
      return { ev: best.ev, usedProbs: best.usedProbs ?? [1] };
    };
    if (isTenRank && drawnRank === 10 && budget > 0) {
      const matchCard = { r: baseCard.r, s: 0 };
      const diffCard = { r: nonMatchingTen, s: 0 };
      const matchPair = flipped ? [matchCard, baseCard] : [baseCard, matchCard];
      const diffPair = flipped ? [diffCard, baseCard] : [baseCard, diffCard];
      const m = evalPair(matchPair);
      const d = evalPair(diffPair);
      const len = Math.max(m.usedProbs.length, d.usedProbs.length);
      const usedProbs = new Array(len).fill(0);
      for (let u = 0; u < len; u++) {
        usedProbs[u] = 0.25 * (m.usedProbs[u] ?? 0) + 0.75 * (d.usedProbs[u] ?? 0);
      }
      return { ev: 0.25 * m.ev + 0.75 * d.ev, usedProbs };
    }
    const drawnCard = { r: drawnRank === 10 && isTenRank ? nonMatchingTen : drawnRank, s: 0 };
    const pair = flipped ? [drawnCard, baseCard] : [baseCard, drawnCard];
    return evalPair(pair);
  };

  // Value of one concrete pair of cards, i and j, already dealt to the hands.
  // Hand A plays first and consumes u splits; Hand B receives (rem - u) splits.
  const deal = (pool, rankA, rankB) => {
    const dist = sharedDist ?? dealerDistribution(pool, upIndex);
    const hits = buildHits(dist, pool);
    const a = evalSubHand(pool, cards[0], rankA, dist, hits, false, rem);
    let bEv = 0;
    const combined = new Array(rem + 1).fill(0);
    for (let u = 0; u < a.usedProbs.length; u++) {
      const pa = a.usedProbs[u];
      if (!pa) continue;
      const b = evalSubHand(pool, cards[1], rankB, dist, hits, true, Math.max(0, rem - u));
      bEv += pa * b.ev;
      for (let v = 0; v < b.usedProbs.length; v++) {
        const idx = Math.min(rem, u + v);
        combined[idx] += pa * b.usedProbs[v];
      }
    }
    return { ev: a.ev + bEv, usedProbs: combined };
  };

  let total = 0;
  const usedProbs = new Array(rem + 1).fill(0);
  const norm = n * (n - 1);
  for (let i = 0; i < RANKS; i++) {
    if (!counts[i]) continue;
    if (counts[i] >= 2) {
      const pool = copyCounts(counts);
      pool[i] -= 2;
      const w = counts[i] * (counts[i] - 1);
      const r = deal(pool, rankOf(i), rankOf(i));
      total += w * r.ev;
      for (let u = 0; u < r.usedProbs.length; u++) usedProbs[u] += (w / norm) * r.usedProbs[u];
    }
    for (let j = i + 1; j < RANKS; j++) {
      if (!counts[j]) continue;
      const pool = copyCounts(counts);
      pool[i]--;
      pool[j]--;
      const w = 2 * counts[i] * counts[j];
      const r = deal(pool, rankOf(i), rankOf(j));
      total += w * r.ev;
      for (let u = 0; u < r.usedProbs.length; u++) usedProbs[u] += (w / norm) * r.usedProbs[u];
    }
  }
  return { ev: total / norm, usedProbs };
}

export function splitEv(counts, cards, upIndex, depth = 0, sharedDist) {
  const splitsLeft = Math.max(1, MAX_SPLIT_DEPTH - depth);
  return splitEvWithBudget(counts, cards, upIndex, splitsLeft, sharedDist).ev;
}

function twoCardOptionsWithBudget(counts, cards, upIndex, dist, hits, splitsLeft, fromSplit = false) {
  const { total, soft } = sumHand(cards);
  const idx = idxOf(total, soft);
  const options = [
    { action: 'stand', ev: standAgainst(dist, total) },
    { action: 'hit', ev: hits.hitVal[hits.hitVal.length - 1][idx] },
  ];
  if (cards.length === 2) {
    if (!fromSplit || GAME.doubleAfterSplit) {
      options.push({ action: 'double', ev: 2 * hitAndStand(counts, total, soft, dist) });
    }
    if (cards[0].r === cards[1].r && splitsLeft > 0 && !(cards[0].r === 14 && fromSplit && !GAME.resplitAces)) {
      const sp = splitEvWithBudget(counts, cards, upIndex, splitsLeft, fromSplit ? dist : undefined);
      // Splitting consumes 1 split itself plus whatever deeper splits the sub-hands use.
      const usedProbs = [0, ...sp.usedProbs];
      options.push({ action: 'split', ev: sp.ev, usedProbs });
    }
  }
  return options;
}

/* ---- public API ---------------------------------------------------------- */

const STRATEGY_CACHE = new Map();

export function clearCache() {
  STRATEGY_CACHE.clear();
  dealerMemo.clear();
  buildHitsMemo.clear();
}

/*
 * The pool the dealer will actually draw from, from the player's point of view:
 * everything still in the shoe plus the hole card, which stays unknown. The
 * player's own cards and the upcard are known, so they are excluded.
 */
export function unknownPool(round) {
  return shoeCounts([...round.deck, round.dealerHand[1]]);
}

/*
 * The coach's answer depends on the player's ranks, the dealer's upcard, and the
 * full composition of the unseen pool. Keying on deck.length alone was wrong:
 * two rounds with the same hand and upcard but a differently composed shoe are
 * different problems, and the shoe is walked without replacement, so the ranks
 * that are left genuinely move the answer.
 */
function roundKey(round, counts, available, remainingSplits) {
  const hand = round.hands[round.activeHand];
  if (!hand) return null;
  const ranks = hand.cards.map((card) => card.r).sort((a, b) => b - a).join('.');
  const pool = [];
  for (let i = 0; i < RANKS; i++) pool.push(counts[i]);
  return `${ranks}|${round.dealerUpcard.r}|${available.join(',')}|${remainingSplits}|${hand.fromSplit ? 1 : 0}|${pool.join(',')}`;
}

export function bestAction(round) {
  if (!round || round.settled) return { action: null, ev: 0, alternatives: [], available: [] };
  const hand = round.hands[round.activeHand];
  if (!hand || hand.status !== 'open') return { action: null, ev: 0, alternatives: [], available: [] };
  if (hand.natural) return { action: null, ev: 1.5, alternatives: [], available: [], natural: true };

  const available = legalActions(round);
  const remainingSplits = Math.max(0, MAX_HANDS - round.hands.length);
  const counts = unknownPool(round);
  const key = roundKey(round, counts, available, remainingSplits);
  if (key && STRATEGY_CACHE.has(key)) return STRATEGY_CACHE.get(key);

  const upIndex = cardIndex(round.dealerUpcard.r);
  const dist = dealerDistribution(counts, upIndex);
  const options = twoCardOptionsWithBudget(counts, hand.cards, upIndex, dist, buildHits(dist, counts), remainingSplits, hand.fromSplit)
    .filter((o) => available.includes(o.action))
    .map(({ action, ev }) => ({ action, ev, label: ACTION_LABEL[action] ?? action }));

  options.sort((a, b) => b.ev - a.ev);
  const top = options[0].ev;
  const optimal = options.filter((o) => o.ev >= top - 1e-9).map((o) => o.action);

  const result = {
    action: options[0].action,
    ev: top,
    alternatives: options,
    optimal,
    available,
    exact: true,
  };
  if (key) {
    if (STRATEGY_CACHE.size >= STRATEGY_CACHE_LIMIT) STRATEGY_CACHE.clear();
    STRATEGY_CACHE.set(key, result);
  }
  return result;
}

export { isBlackjack };
