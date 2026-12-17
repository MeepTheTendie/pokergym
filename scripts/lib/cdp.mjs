// Shared Chrome DevTools Protocol client and static server helpers for
// headless browser tests. Keeps all browser scripts free of copy-pasted
// WebSocket/JSON-RPC boilerplate and Python binary assumptions.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

export async function connectCdp(wsUrl, { timeoutMs = 15_000, onEvent } = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = err => reject(err instanceof Error ? err : new Error('WebSocket connection failed'));
  });
  let id = 0;
  const pending = new Map();
  const runtimeErrors = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      runtimeErrors.push(details?.exception?.description ?? details?.text ?? 'Runtime exception');
    }
    onEvent?.(message);
    if (!message.id || !pending.has(message.id)) return;
    const req = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(req.timeout);
    if (message.error) req.reject(new Error(message.error.message));
    else req.resolve(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const next = ++id;
    const timeout = setTimeout(() => {
      pending.delete(next);
      reject(new Error(`CDP timed out: ${method}`));
    }, timeoutMs);
    pending.set(next, { resolve, reject, timeout });
    ws.send(JSON.stringify(sessionId ? { id: next, method, params, sessionId } : { id: next, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Evaluation failed');
    }
    return result.result?.value;
  };
  const waitFor = async (expression, { attempts = 200, delayMs = 100 } = {}) => {
    for (let i = 0; i < attempts; i++) {
      if (await evaluate(expression)) return true;
      await sleep(delayMs);
    }
    throw new Error(`Timed out: ${expression}`);
  };
  const close = () => {
    for (const [, req] of pending) clearTimeout(req.timeout);
    pending.clear();
    try { ws.close(); } catch {}
  };
  return { ws, send, evaluate, waitFor, runtimeErrors, close };
}

export async function startStaticServer(rootDir, port = 0) {
  const root = path.resolve(rootDir);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      let target = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
      if (!target.startsWith(root)) { res.writeHead(403).end(); return; }
      const info = await stat(target).catch(() => null);
      if (info?.isDirectory()) target = path.join(target, 'index.html');
      const data = await readFile(target);
      res.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;
  return {
    port: actualPort,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
