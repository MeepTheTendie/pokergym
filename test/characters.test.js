import test from 'node:test';
import assert from 'node:assert/strict';
import { drawArt, drawTrainerBack, clearImageCache } from '../web/characters.js';

test('drawArt guards missing canvas or context and ignores stale async draws', async () => {
  const prevImage = globalThis.Image;
  const instances = [];
  class FakeImage {
    constructor() {
      this._src = '';
      this.naturalWidth = 512;
      this.naturalHeight = 512;
      instances.push(this);
    }
    set src(v) { this._src = v; }
    get src() { return this._src; }
  }
  globalThis.Image = FakeImage;
  clearImageCache();

  try {
    // Safe no-ops for missing canvas or 2d context.
    drawArt(null, 'scholar');
    drawArt({ getContext: () => null }, 'scholar');

    const drawn = [];
    const canvas = {
      width: 256,
      height: 256,
      getContext: () => ({
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        clearRect: () => {},
        drawImage: (...args) => drawn.push(args),
      }),
    };

    drawArt(canvas, 'scholar');
    drawTrainerBack(canvas, 'dealer');
    assert.equal(instances.length, 2);

    // Resolve the older image after a newer draw started: must be ignored.
    instances[0].onload();
    await Promise.resolve();
    assert.equal(drawn.length, 0);

    // Resolve the latest image: draws once.
    instances[1].onload();
    await Promise.resolve();
    assert.equal(drawn.length, 1);

    // Zero-dimension corrupt image does not divide by zero or draw.
    clearImageCache();
    drawArt(canvas, 'countess');
    const img3 = instances[2];
    img3.naturalWidth = 0;
    img3.naturalHeight = 0;
    img3.onload();
    await Promise.resolve();
    assert.equal(drawn.length, 1);
  } finally {
    clearImageCache();
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
  }
});
