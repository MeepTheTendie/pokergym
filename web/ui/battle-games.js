// Pure formatting, grading, status-meter, and coach-advice helpers shared
// between web/app.js and unit tests. Keeps DOM manipulation out of game logic.
import { cardLabel } from '../../src/cards.js';
import { evaluate5 } from '../../src/evaluate.js';
import { variantById } from '../../src/games/videopoker.js';
import { reasonFor } from '../../src/coach/videopoker-reason.js';
import { ACTION_LABEL } from '../../src/coach/blackjack.js';
import { tieBreakEven } from '../../src/coach/baccarat.js';
import { resultPerDollar, returnPerDollar, perDollarShort } from '../../src/ui/ev-copy.js';

// Optional tip link. Unlocks nothing; the app stays free.
export const TIP_URL = 'https://ko-fi.com/playpokergym';
export const TIP_HTML = `Play Poker Gym is free. If it helped, you can <a href="${TIP_URL}" target="_blank" rel="noopener">Support Play Poker Gym ☕</a> on Ko-fi.`;

export function gradeFor(ev) {
  if (ev >= 2.5) return { label: 'Strong hand', cls: 'high' };
  if (ev >= 1.2) return { label: 'Playable hand', cls: 'mid' };
  if (ev >= 0.6) return { label: 'Thin hand', cls: 'mid' };
  return { label: 'No paying pair', cls: 'low' };
}

export function endSentence(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

export function betterPlay(review) {
  return review?.correction
    ? `Better play: ${endSentence(review.correction)}`
    : 'The better play was different. It is saved in Review my mistakes.';
}

export function goodRead(why) {
  return why ? `Good read. ${endSentence(why)}` : 'Good read. That was the best play.';
}

export function coachVerdictCopy({ coached, coachPanelOpen, optimal, why, review }) {
  if (coached) {
    if (coachPanelOpen && optimal) {
      return 'That was the coach’s answer. The coach’s panel explains it. This hand does not count.';
    }
    return optimal
      ? `Coach used during this hand. ${goodRead(why)} This hand does not count.`
      : `${betterPlay(review)} Coach used during this hand — this hand does not count.`;
  }
  return optimal ? goodRead(why) : `Not quite. ${betterPlay(review)}`;
}

export function formatDailyHandLabel({ number, index, handDone, total }) {
  return `Daily Drill #${number} · hand ${Math.min(index + (handDone ? 0 : 1), total)} of ${total}`;
}

export function bjSituationType(round) {
  const cards = round.hands[round.activeHand].cards;
  if (cards.length === 2 && cards[0].r === cards[1].r) return 'pair';
  // Inline ace+10-cap soft check using face ranks avoids circular dep with games/blackjack sumHand.
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.r === 14) { aces += 1; total += 11; }
    else total += Math.min(c.r, 10);
  }
  while (total > 21 && aces > 0) { total -= 10; aces -= 1; }
  return aces > 0 ? 'soft' : 'hard';
}

export function coachStatusFor({
  gameId, round, handDone, coachedHand, acted, coachPanelHidden, decisions,
  vpBest, bjBest, bacBest, outcomeLabel,
}) {
  if (gameId === 'videopoker') {
    if (!handDone && !coachedHand && !acted) {
      return { grade: 'Your call', pct: 0, cls: 'mid', text: 'Choose the cards to keep, then press Draw.' };
    }
    if (!handDone) {
      const best = vpBest();
      const pct = Math.max(0, Math.min(100, (best.ev / 3) * 100));
      const g = gradeFor(best.ev);
      return {
        grade: g.label,
        pct,
        cls: g.cls,
        text: g.label === 'No paying pair'
          ? 'Nothing here pays. Even the best hold still loses on average.'
          : `Best available return: ${returnPerDollar(best.ev)} on this pay table.`,
      };
    }
    return {
      grade: round.winLabel,
      pct: Math.min(100, round.payout > 0 ? 25 + round.payout : 0),
      cls: round.payout >= 25 ? 'high' : round.payout > 0 ? 'mid' : 'low',
      text: round.payout > 0
        ? `${round.winLabel} pays ${round.payout} on this pay table.`
        : round.holdBest
          ? 'The draw made no paying hand. The hold was still the right play.'
          : 'The draw made no paying hand, and a different hold was the better play.',
    };
  }

  if (gameId === 'blackjack') {
    if (handDone) {
      const miss = (decisions ?? []).find((d) => !d.optimal);
      return {
        grade: outcomeLabel(round),
        pct: 50,
        cls: 'mid',
        text: miss ? `Better play: ${miss.review.correction}` : 'Every decision this hand was the best play.',
      };
    }
    if (!coachedHand || coachPanelHidden) {
      return { grade: 'Your call', pct: 0, cls: 'mid', text: 'Choose your answer.' };
    }
    const best = bjBest(round);
    return {
      grade: best.action ? ACTION_LABEL[best.action] : 'Deal',
      pct: (best.ev + 1) * 40,
      cls: best.ev >= 0.1 ? 'high' : best.ev >= -0.1 ? 'mid' : 'low',
      text: best.action
        ? `Best play: ${ACTION_LABEL[best.action]} · ${resultPerDollar(best.ev)}`
        : 'Natural. There is no decision left to make.',
    };
  }

  if (gameId === 'baccarat') {
    if (!handDone && !coachedHand && !acted) {
      return { grade: 'Your call', pct: 0, cls: 'mid', text: 'Choose your answer.' };
    }
    const p = bacBest().probabilities;
    const quiz = round?.quiz;
    if (quiz?.type === 'commission') {
      return { grade: '0.95:1', pct: 50, cls: 'mid', text: 'Banker wins pay 0.95:1 because of the 5% commission.' };
    }
    if (quiz?.type === 'tieodds') {
      return {
        grade: `~${tieBreakEven().toFixed(1)}:1`,
        pct: 50,
        cls: 'mid',
        text: 'The tie bet breaks even at that payout. Below it, the bet loses.',
      };
    }
    if (quiz && quiz.type !== 'select') {
      return {
        grade: quiz.correct,
        pct: 50,
        cls: 'mid',
        text: quiz.reason || 'Read the tableau rules to answer.',
      };
    }
    return {
      grade: 'Banker',
      pct: p.banker * 100,
      cls: 'mid',
      text: `Banker wins ${(p.banker * 100).toFixed(1)}% of the time and has the lowest house edge.`,
    };
  }

  // hold'em
  if (!handDone && !coachedHand && !acted) {
    return { grade: 'Your call', pct: 0, cls: 'mid', text: 'Choose your answer.' };
  }
  const cat = round.result.category;
  return {
    grade: round.result.label,
    pct: (cat / 9) * 100,
    cls: cat >= 5 ? 'high' : cat >= 3 ? 'mid' : 'low',
    text: 'This is the best five-card hand these seven cards can make.',
  };
}

export function buildAdviceFor({
  gameId, round, handDone, vpBest, bjBest, bacBest,
  onApplyVp, onApplyBj, onApplyBac, onApplyHe,
}) {
  if (handDone) return null;

  if (gameId === 'videopoker') {
    const best = vpBest();
    const kept = round.hand.filter((_, i) => best.holds[i]);
    const holdText = (holds) => {
      const cards = round.hand.filter((_, i) => holds[i]).map(cardLabel);
      return cards.length ? `Keep ${cards.join(' ')}` : 'Draw five new cards';
    };
    return {
      holds: best.holds,
      text: `${holdText(best.holds)}. ${reasonFor(kept, variantById(round.variantId))} Average return: ${returnPerDollar(best.ev)}.`,
      why: `Top holds by return per $1 bet: ${best.options.slice(0, 3)
        .map((o) => `${holdText(o.holds)} (${Math.round(o.ev * 100)}¢)`)
        .join('; ')}.`,
      apply: () => onApplyVp(best.holds),
    };
  }

  if (gameId === 'blackjack') {
    const best = bjBest(round);
    if (best.natural) {
      return { text: 'Natural twenty-one. There is nothing left to decide.', why: 'Two cards. No decision.', apply: () => onApplyBj('stand') };
    }
    if (!best.action) return null;
    return {
      text: `${ACTION_LABEL[best.action]}. On average it ${resultPerDollar(best.ev)}.`,
      why: `Per $1 bet: ${best.alternatives.map((o) => `${o.label} ${perDollarShort(o.ev)}`).join(' · ')}.`,
      apply: () => onApplyBj(best.action),
    };
  }

  if (gameId === 'baccarat') {
    const quiz = round?.quiz;
    if (quiz && quiz.type !== 'select') {
      return { text: `${quiz.correct}.`, why: quiz.reason, apply: () => onApplyBac(quiz.correct) };
    }
    const best = bacBest();
    const p = best.probabilities;
    return {
      text: `Banker has the lowest house edge. Average result: ${(best.ev * 100).toFixed(2)}% per hand. ${best.alternatives
        .map((o) => `${o.side} ${o.ev >= 0 ? '+' : ''}${(o.ev * 100).toFixed(2)}%`)
        .join('  ')}.`,
      why: `Win rates: Banker ${(p.banker * 100).toFixed(1)}% · Player ${(p.player * 100).toFixed(1)}% · Tie ${(p.tie * 100).toFixed(1)}%.`,
      apply: () => onApplyBac(best.side.toUpperCase()),
    };
  }

  const best = round.result;
  if (!best) return null;
  const labels = best.cards.map(cardLabel).join(' ');
  const board = evaluate5(round.community);
  const indices = best.cards.map((card) => round.hand7.indexOf(card));
  return {
    text: `Your best five is ${best.label}: ${labels}.`,
    why: `Pick ${labels}. The board alone makes ${board.label}.`,
    apply: () => onApplyHe(indices),
  };
}
