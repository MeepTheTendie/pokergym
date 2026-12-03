// Why the coach likes a video-poker hold. Pure so a browser hand and a unit
// test read the same words. The order matters: wild holds are handled first,
// then made 5-card hands, then partial pairs/trips/quads, then suited draws
// (royal before straight flush before plain flush), then straight draws.
export function reasonFor(kept, variant) {
  if (!Array.isArray(kept) || kept.length === 0) {
    return 'No strong draw or paying pair here; redraw all five cards.';
  }

  if (variant?.wild) {
    const wildReason = wildReasonFor(kept, variant.wild);
    if (wildReason) return wildReason;
  }

  const minPairRank = variant?.minPairRank ?? 11;
  const pairPays = minPairRank <= 14;
  const counts = {};
  for (const c of kept) counts[c.r] = (counts[c.r] ?? 0) + 1;
  const groups = Object.values(counts).sort((a, b) => b - a);
  const pairs = groups.filter((n) => n === 2).length;

  if (groups[0] === 4) {
    return kept.length === 5
      ? 'Four of a kind already pays, so keep all five cards.'
      : 'Four of a kind already pays; drop the fifth card to chase a better kicker.';
  }
  if (groups[0] === 3 && groups[1] === 2) {
    return 'Full house already pays, so keep all five cards.';
  }
  if (groups[0] === 3) return 'Three of a kind. Keep the trips and draw two.';
  if (!pairPays && pairs > 0) return 'That pair does not pay, but it is still the best draw.';
  if (pairs === 2) return 'Two pair. Keep both pairs for four shots at a full house.';
  if (pairs === 1) {
    const r = Number(Object.keys(counts).find((k) => counts[k] === 2));
    return r >= minPairRank
      ? 'Jacks or better pays, so build on the pair.'
      : 'The pair is below jacks, so it pays nothing. It is still the best hold.';
  }

  if (kept.length >= 3 && new Set(kept.map((c) => c.s)).size === 1) {
    const ranks = kept.map((c) => c.r);
    const made = kept.length === 5;
    if (ranks.every((r) => r >= 10)) {
      return made ? 'That is a royal flush. Keep all five cards.' : `${kept.length} cards to a royal flush.`;
    }
    if (isSuitedRun(ranks)) {
      return made ? 'That is a straight flush. Keep all five cards.' : `${kept.length} cards to a straight flush.`;
    }
    return made ? 'That is a flush. Keep all five cards.' : `${kept.length} cards to a flush.`;
  }

  if (kept.length === 5) return 'This hand already pays, so keep all five cards.';
  if (kept.length === 4) {
    const outs = straightDrawOuts(kept.map((c) => c.r));
    if (outs === 8) return 'Four cards to an outside straight draw, with eight outs.';
    if (outs === 4) return 'Four cards to an inside straight draw, with four outs.';
  }
  return 'This is the best chance of a paying hand from these cards.';
}

function wildReasonFor(kept, wildRank) {
  const wilds = kept.filter((c) => c.r === wildRank).length;
  if (wilds === 0) return null;
  const naturals = kept.filter((c) => c.r !== wildRank);
  if (wilds === 4) {
    return kept.length === 5
      ? 'Four deuces already pays big. Keep all five cards.'
      : 'Four deuces already pays big. Hold all four deuces.';
  }
  if (kept.length === wilds) {
    if (wilds === 1) return 'Hold the wild deuce and draw four.';
    if (wilds === 2) return 'Hold both wild deuces and draw three.';
    return 'Hold all three wild deuces and draw two.';
  }
  const natRanks = naturals.map((c) => c.r);
  const allSameNatRank = natRanks.every((r) => r === natRanks[0]);
  const allSameNatSuit = new Set(naturals.map((c) => c.s)).size === 1;
  if (kept.length === 5) {
    if (allSameNatRank) return 'Five of a kind already pays, so keep all five cards.';
    if (allSameNatSuit && natRanks.every((r) => r >= 10) && new Set(natRanks).size === natRanks.length) {
      return 'That is a wild royal flush. Keep all five cards.';
    }
    return 'This wild hand already pays, so keep all five cards.';
  }
  if (kept.length === 4 && allSameNatRank) {
    return 'Four of a kind with wilds. Keep them and draw one.';
  }
  if (kept.length >= 3 && allSameNatSuit && new Set(natRanks).size === natRanks.length) {
    if (natRanks.every((r) => r >= 10)) return `${kept.length} cards to a wild royal flush.`;
    if (canCompleteStraightWithWilds(natRanks, wilds)) return `${kept.length} cards to a straight flush with wilds.`;
  }
  return wilds === 1
    ? 'Keep the wild deuce with this draw for the best return.'
    : 'Keep the wild deuces with this draw for the best return.';
}

// Consecutive ranks with no pair, allowing the ace to play low (A-2-3).
function isSuitedRun(ranks) {
  const unique = [...new Set(ranks)].sort((a, b) => a - b);
  if (unique.length !== ranks.length) return false;
  const run = (values) => values.every((r, i) => i === 0 || r === values[i - 1] + 1);
  if (run(unique)) return true;
  if (!unique.includes(14)) return false;
  return run([1, ...unique.filter((r) => r !== 14)]);
}

function isFiveCardStraight(ranks) {
  const sorted = [...ranks].sort((a, b) => a - b);
  if (sorted.every((r, i) => i === 0 || r === sorted[i - 1] + 1)) return true;
  return sorted[0] === 2 && sorted[1] === 3 && sorted[2] === 4 && sorted[3] === 5 && sorted[4] === 14;
}

// Counts card outs (4 per completing rank) for a 4-card straight draw.
function straightDrawOuts(ranks) {
  const unique = new Set(ranks);
  if (unique.size !== 4) return 0;
  let completingRanks = 0;
  for (let r = 2; r <= 14; r++) {
    if (unique.has(r)) continue;
    if (isFiveCardStraight([...unique, r])) completingRanks++;
  }
  return completingRanks * 4;
}

function canCompleteStraightWithWilds(natRanks, wilds) {
  const unique = new Set(natRanks);
  if (unique.size !== natRanks.length) return false;
  // Check every 5-card straight window (A-2-3-4-5 through 10-J-Q-K-A).
  for (let low = 1; low <= 10; low++) {
    let covered = 0;
    for (const r of unique) {
      const val = r === 14 && low === 1 ? 1 : r;
      if (val >= low && val < low + 5) covered++;
    }
    if (covered === unique.size && unique.size + wilds <= 5) return true;
  }
  return false;
}
