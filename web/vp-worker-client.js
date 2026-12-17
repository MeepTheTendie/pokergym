// Off-main-thread video-poker coach client. Uses one persistent message/error
// dispatcher keyed by jobId so rapid hands, variant switches, or worker errors
// never leak event listeners or overwrite a newer round's cached result.
import { bestHold } from '../src/coach/videopoker.js';

let vpWorker = null;
let activeJobId = 0;
let activeRound = null;
let nextJobSeq = 0;

export function resetVpWorker() {
  if (vpWorker) {
    try { vpWorker.terminate(); } catch {}
    vpWorker = null;
  }
  activeJobId = 0;
  activeRound = null;
}

function getVpWorker() {
  if (vpWorker) return vpWorker;
  if (typeof Worker === 'undefined') return null;
  try {
    const w = new Worker(new URL('./vp-coach-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (event) => {
      const { id, result } = event.data ?? {};
      if (!id || id !== activeJobId || !activeRound || activeRound._vpJobId !== id) return;
      activeRound.vpBest = result || null;
    };
    w.onerror = () => {
      if (activeRound && activeRound._vpJobId === activeJobId) {
        activeRound.vpBest = null;
      }
      try { w.terminate(); } catch {}
      if (vpWorker === w) vpWorker = null;
    };
    vpWorker = w;
  } catch {
    vpWorker = null;
  }
  return vpWorker;
}

export function vpKickoff(round) {
  if (!round || !Array.isArray(round.hand)) return;
  const w = getVpWorker();
  if (!w) {
    round.vpBest = null;
    return;
  }
  round.vpBest = undefined; // pending
  const jobId = (round._vpJobId = ++nextJobSeq);
  activeJobId = jobId;
  activeRound = round;
  try {
    w.postMessage({ id: jobId, hand: round.hand, variantId: round.variantId });
  } catch {
    round.vpBest = null;
  }
}

export function vpBestFor(round) {
  if (!round || !Array.isArray(round.hand)) return null;
  const cached = round.vpBest;
  if (cached && cached.holds) return cached;
  const computed = bestHold(round.hand, { variant: round.variantId });
  if (computed) round.vpBest = computed;
  return computed;
}
