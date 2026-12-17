import test from 'node:test';
import assert from 'node:assert/strict';
import { vpKickoff, vpBestFor, resetVpWorker } from '../web/vp-worker-client.js';

function makeHand() {
  return [
    { r: 14, s: 0 },
    { r: 13, s: 0 },
    { r: 12, s: 0 },
    { r: 7, s: 1 },
    { r: 2, s: 2 },
  ];
}

test('vp-worker-client falls back to synchronous bestHold when Worker is unavailable and caches result', () => {
  const prevWorker = globalThis.Worker;
  delete globalThis.Worker;
  resetVpWorker();
  try {
    const round = { hand: makeHand(), variantId: 'jacks-or-better' };
    vpKickoff(round);
    assert.equal(round.vpBest, null);
    const best = vpBestFor(round);
    assert.ok(best && Array.isArray(best.holds));
    assert.equal(round.vpBest, best, 'caches computed bestHold on round');
  } finally {
    resetVpWorker();
    if (prevWorker !== undefined) globalThis.Worker = prevWorker;
  }
});

test('vp-worker-client ignores stale worker responses from superseded rounds and recovers on error', () => {
  const prevWorker = globalThis.Worker;
  const workers = [];
  class FakeWorker {
    constructor() {
      this.terminated = false;
      this.posted = [];
      workers.push(this);
    }
    postMessage(msg) { this.posted.push(msg); }
    terminate() { this.terminated = true; }
  }
  globalThis.Worker = FakeWorker;
  resetVpWorker();
  try {
    const r1 = { hand: makeHand(), variantId: 'jacks-or-better' };
    const r2 = { hand: makeHand(), variantId: 'bonus-poker' };
    vpKickoff(r1);
    const id1 = workers[0].posted[0].id;
    vpKickoff(r2);
    const id2 = workers[0].posted[1].id;
    assert.notEqual(id1, id2);

    // Late message for r1 must not populate r1 or r2.
    workers[0].onmessage({ data: { id: id1, result: { holds: [true, true, true, true, true] } } });
    assert.equal(r1.vpBest, undefined);
    assert.equal(r2.vpBest, undefined);

    // Current message populates r2.
    const res2 = { holds: [true, true, true, false, false] };
    workers[0].onmessage({ data: { id: id2, result: res2 } });
    assert.equal(r2.vpBest, res2);
    assert.equal(vpBestFor(r2), res2);

    // Worker error clears pending state and terminates the broken worker.
    const r3 = { hand: makeHand(), variantId: 'jacks-or-better' };
    vpKickoff(r3);
    workers[0].onerror(new Error('worker crashed'));
    assert.equal(r3.vpBest, null);
    assert.equal(workers[0].terminated, true);
  } finally {
    resetVpWorker();
    if (prevWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = prevWorker;
  }
});
