import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchChromium } from './lib/chromium.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8899/web/index.html';

const browser = await launchChromium({
  extraArgs: ['--hide-scrollbars', '--force-device-scale-factor=2', '--window-size=440,820'],
});

let ws; let msgId = 0;
const pending = new Map();
const send = (method, params = {}) => {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval error');
  return r.result.value;
};

try {
  ws = new WebSocket(browser.page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');

  async function shot(name) {
    const layout = await evaluate(`({ width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, smallTargets: [...document.querySelectorAll('.screen:not([hidden]) button:not(:disabled), .topbar button:not([hidden])')].filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 44).map(b => b.id || b.textContent) })`);
    if (layout.overflow || layout.smallTargets.length) throw new Error('Mobile layout failure: ' + JSON.stringify(layout));
    const s = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(new URL(`../web/shot-${name}.png`, import.meta.url), Buffer.from(s.data, 'base64'));
    console.log('wrote web/shot-' + name + '.png');
  }

  const GYM_IDS = ['pokergym', 'countyfair', 'villaoak', 'riverstone'];
  const GAMES = ['videopoker', 'blackjack', 'baccarat', 'holdem'];
  const SHOT_NAMES = ['battle', 'battle-blackjack', 'battle-baccarat', 'battle-holdem'];

  const save = (badges) => JSON.stringify({
    version: 2, name: 'RED', classId: 'scholar', xp: 1069, score: 3288, streak: 4, bestStreak: 12,
    badges, stats: { focus: 6, nerve: 2, read: 3 }, gym: 'pokergym',
    handsPlayed: 40, handsOptimal: 39, lessonsDone: GAMES,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  async function enterGym(index) {
    await evaluate("document.getElementById('btnContinue').click();");
    await sleep(200);
    await evaluate(`document.getElementById('gymList').querySelectorAll('button')[${index}].click()`);
    await sleep(300);
    await evaluate("document.getElementById('btnAsk').click()");
    await sleep(400);
  }

  await send('Page.navigate', { url: BASE });
  await sleep(1200);
  await evaluate('document.fonts.ready');
  for (const width of [320, 360, 393, 440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 820, deviceScaleFactor: 2, mobile: true });
    const overflow = await evaluate('document.documentElement.scrollWidth > innerWidth');
    if (overflow) throw new Error('Title overflows at ' + width);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true });
  await shot('title');

  await evaluate('document.getElementById("btnNew").click()');
  await sleep(300);
  await evaluate("document.querySelectorAll('.class-card')[0].click()");
  await sleep(300);
  await shot('classselect');

  await evaluate("document.getElementById('btnBecome').click()");
  await sleep(400);
  await shot('map');

  await evaluate("document.getElementById('gymList').querySelectorAll('button')[0].click()");
  await sleep(400);
  await evaluate("document.getElementById('btnAsk').click()");
  await sleep(600);
  await shot('battle');

  for (let i = 1; i < 4; i++) {
    await evaluate(`localStorage.setItem('pokergym:save:v1', ${JSON.stringify(save(GYM_IDS.slice(0, i)))})`);
    await send('Page.navigate', { url: BASE });
    await sleep(900);
    await enterGym(i);
    await shot(SHOT_NAMES[i]);
  }
  console.log('screens captured');
} finally {
  try { ws?.close(); } catch {}
  await browser.close();
  await rm(browser.profileDir, { recursive: true, force: true });
}
