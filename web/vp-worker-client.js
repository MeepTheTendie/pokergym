// Off-main-thread video-poker coach client. Uses one persistent message/error
// dispatcher keyed by jobId so rapid hands, variant switches, or worker errors
// never leak event listeners or overwrite a newer round's cached result.
import { bestHold } from '../src/coach/videopoker.js';

let vpWorker = null;
let activeJobId = null;
let activeRound = null;

function getVpWorker() {
  if (vpWorker) return vpWorker;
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
  const w = getVpWorker();
  if (!w || !round) {
    if (round) round.vpBest = null;
    return;
  }
  round.vpBest = undefined; // pending
  const jobId = (round._vpJobId = Math.random().toString(36).slice(2));
  activeJobId = jobId;
  activeRound = round;
  try {
    w.postMessage({ id: jobId, hand: round.hand, variantId: round.variantId });
  } catch {
    round.vpBest = null;
  }
}

export function vpBestFor(round) {
  const cached = round?.vpBest;
  if (cached && cached.holds) return cached;
  return bestHold(round.hand, { variant: round.variantId });
}
