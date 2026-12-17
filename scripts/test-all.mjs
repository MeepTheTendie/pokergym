// npm run test:all — unit + release tests, then the headless browser checks.
// CI also runs named groups in parallel; the group argument selects a subset.
// Browser checks spawn `chromium`; if only Chrome is installed we put a
// `chromium` shim on PATH. Each check runs with a timeout and the run fails
// if any step fails.
import { spawnSync, spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { findChromium } from './lib/chromium.mjs';

const steps = [
  ['unit', ['scripts/run-tests.mjs', 'test'], { browser: false }],
  ['release', ['scripts/run-tests.mjs', 'test/release', '--recursive'], { browser: false }],
  ['analytics (browser)', ['scripts/analytics-browser-test.mjs'], { serve: true }],
  ['reminder (browser)', ['scripts/reminder-browser-test.mjs']],
  ['push (browser)', ['scripts/push-browser-test.mjs']],
  ['video poker (browser)', ['scripts/videopoker-browser-test.mjs'], { serve: true }],
  ['weekly pack (browser)', ['scripts/weekly-pack-browser-test.mjs'], { serveDist: 8898 }],
  ['itch embed (browser)', ['scripts/itch-browser-test.mjs']],
  ['offline (browser)', ['scripts/itch-browser-test.mjs'], { env: { POKERGYM_OFFLINE_TEST: '1' } }],
  ['storage denied (browser)', ['scripts/itch-browser-test.mjs'], { env: { POKERGYM_STORAGE_TEST: 'denied' } }],
  ['storage quota (browser)', ['scripts/itch-browser-test.mjs'], { env: { POKERGYM_STORAGE_TEST: 'quota' } }],
];

const groups = {
  all: null,
  'unit-release': ['unit', 'release'],
  'browser-core': ['analytics (browser)', 'reminder (browser)', 'push (browser)', 'video poker (browser)'],
  'browser-offline': ['itch embed (browser)', 'offline (browser)'],
  'browser-storage': ['storage denied (browser)', 'storage quota (browser)', 'weekly pack (browser)'],
};
const group = process.argv[2] ?? 'all';
const names = groups[group];
if (names === undefined) {
  console.error(`test:all: unknown group "${group}". Use one of: ${Object.keys(groups).join(', ')}.`);
  process.exit(1);
}
const selected = names === null ? steps : steps.filter(([name]) => names.includes(name));
if (!selected.length) {
  console.error(`test:all: group "${group}" selected no steps.`);
  process.exit(1);
}

const env = { ...process.env };
const needsChromium = selected.some(([, , opts = {}]) => opts.browser !== false);
if (needsChromium) {
  const chrome = findChromium();
  if (!chrome) { console.error(`test:${group}: no chromium/chrome found; browser checks cannot run.`); process.exit(1); }
  env.CHROME_BIN = chrome;
}

const STATIC_SERVER = `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.argv[2] || '.');
const port = Number(process.argv[1]);
const MIME = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp','.woff2':'font/woff2','.webmanifest':'application/manifest+json','.xml':'application/xml','.txt':'text/plain' };
http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  let target = path.join(root, p === '/' ? 'index.html' : p);
  if (!target.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
    const data = fs.readFileSync(target);
    res.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404).end(); }
}).listen(port, '127.0.0.1');
`;

// Node 20 needs a flag for the global WebSocket the browser checks use.
const nodeFlags = typeof WebSocket === 'undefined' ? ['--experimental-websocket'] : [];
const results = [];
for (const [name, args, opts = {}] of selected) {
  let server;
  if (opts.serve) {
    server = spawn(process.execPath, ['--input-type=module', '-e', STATIC_SERVER, '8899', '.'], { stdio: 'ignore' });
    await sleep(400);
  }
  if (opts.serveDist) {
    // The weekly pack is checked as shipped: build dist, then serve it.
    execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' });
    server = spawn(process.execPath, ['--input-type=module', '-e', STATIC_SERVER, String(opts.serveDist), 'dist'], { stdio: 'ignore' });
    await sleep(400);
  }
  const t = Date.now();
  const r = spawnSync(process.execPath, [...nodeFlags, ...args], { stdio: 'inherit', env: { ...env, ...(opts.env ?? {}) }, timeout: 300_000 });
  server?.kill();
  results.push([name, r.status === 0 ? 'PASS' : `FAIL (${r.status ?? r.signal})`, ((Date.now() - t) / 1000).toFixed(1)]);
}
console.log(`\ntest:${group} summary`);
for (const [n, s, secs] of results) console.log(`  ${s.padEnd(12)} ${n} (${secs}s)`);
process.exit(results.every((r) => r[1] === 'PASS') ? 0 : 1);
