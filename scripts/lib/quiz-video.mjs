// Shared renderer for silent, caption-first vertical quiz videos (720x1280).
// Uses scripts/lib/chromium.mjs (free port, retry, clean teardown) and ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchChromium } from './chromium.mjs';

const esc = (t) => String(t).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function renderSlideHtml(slide, { cards = null } = {}) {
  const cardMarkup = slide.dealer && Array.isArray(cards)
    ? `<small>YOUR HAND\u3000\u3000\u3000\u3000\u3000\u3000\u3000\u3000 DEALER</small><div class="cards">${cards.map(c => `<div class="card">${esc(c)}</div>`).join('')}<div class="card dealer">${esc(slide.dealer)}</div></div>`
    : '';
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#141b25;color:#f2f5ef;font-family:Arial,sans-serif;width:720px;height:1280px;padding:72px 52px}main{height:1136px;display:flex;flex-direction:column;justify-content:center}.label{font-size:23px;letter-spacing:2px;color:#a7e4c1}h1{font-size:56px;line-height:1.12;margin:28px 0 38px}.cards{display:flex;gap:20px;align-items:center;margin:0 0 28px}.card{width:130px;height:176px;border-radius:14px;background:#fff9e9;color:#17222c;padding:18px;font-size:48px;box-shadow:0 6px 0 #06100e}.dealer{margin-left:28px;color:#ba354c}.answer{font-size:38px;font-weight:bold;color:#a7e4c1;border-top:3px solid #425c62;padding-top:24px}p{font-size:28px;line-height:1.5;white-space:pre-line}.footer{font-size:22px;color:#c5d0d7;margin-top:26px}small{font-size:20px;color:#c5d0d7}.brand{font-size:24px;color:#a7e4c1;margin-top:24px}</style><main><div class="label">${esc(slide.label)}</div><h1>${esc(slide.title)}</h1>${cardMarkup}<div class="answer">${esc(slide.answer)}</div><p>${esc(slide.body)}</p>${slide.footer ? `<div class="footer" style="white-space:pre-line">${esc(slide.footer)}</div>` : '<div class="brand">POKER GYM • CARD DECISION PRACTICE</div>'}</main>`;
}

export async function renderQuizVideo({ slides, outDir, videoName, description, cards = null }) {
  const out = path.resolve(outDir);
  await mkdir(out, { recursive: true });
  const browser = await launchChromium();
  let ws;
  try {
    ws = new WebSocket(browser.page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const next = ++id;
      pending.set(next, { resolve, reject });
      ws.send(JSON.stringify({ id: next, method, params }));
    });
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 720, height: 1280, deviceScaleFactor: 1, mobile: false });
    for (const [i, slide] of slides.entries()) {
      const html = renderSlideHtml(slide, { cards });
      await send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` });
      await sleep(150);
      const check = await send('Runtime.evaluate', {
        expression: '({overflow:document.documentElement.scrollHeight>1280 || document.documentElement.scrollWidth>720, text:document.body.innerText})',
        returnByValue: true,
      });
      if (check.result.value.overflow || !check.result.value.text.includes(slide.answer)) {
        throw new Error(`Slide ${i} layout/content failure`);
      }
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(out, `${i}.png`), Buffer.from(shot.data, 'base64'));
      await writeFile(path.join(out, `${i}.html`), html);
    }
    const list = slides.map((s, i) => `file '${i}.png'\nduration ${s.seconds}`).join('\n') + `\nfile '${slides.length - 1}.png'\n`;
    await writeFile(path.join(out, 'frames.txt'), list);
    const totalSeconds = slides.reduce((n, s) => n + s.seconds, 0);
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0',
      '-i', path.join(out, 'frames.txt'),
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
      '-t', String(totalSeconds), '-vf', 'fps=30',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart',
      path.join(out, videoName),
    ]);
    console.log(`Created original ${totalSeconds}-second caption-first ${description}, 720x1280, H.264/AAC.`);
  } finally {
    try { ws?.close(); } catch {}
    await browser.close();
    await rm(browser.profileDir, { recursive: true, force: true });
  }
}
