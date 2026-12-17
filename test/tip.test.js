import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TIP_URL, TIP_HTML } from '../web/ui/battle-games.js';

const EXPECTED_URL = 'https://ko-fi.com/playpokergym';
const read = f => readFileSync(new globalThis.URL(`../${f}`, import.meta.url), 'utf8');

test('Ko-fi tip link, service-worker exclusion and landing footer (no personal name or pricing)', () => {
  {
    const index = read('web/index.html');
    const landing = read('web/landing.html');
    const map = read('web/ui/map.js');
    const recap = read('web/ui/recap.js');
    for (const html of [index, landing]) {
      assert.ok(html.includes(`<a href="${EXPECTED_URL}" target="_blank" rel="noopener">Support Play Poker Gym ☕</a>`));
    }
    assert.equal(TIP_URL, EXPECTED_URL);
    assert.ok(TIP_HTML.includes(`href="${EXPECTED_URL}" target="_blank" rel="noopener">Support Play Poker Gym ☕</a>`));
    assert.ok(map.includes('tip.innerHTML = TIP_HTML;'), 'daily summary tip');
    assert.ok(recap.includes('tip.innerHTML = TIP_HTML;'), 'session summary tip');
    assert.match(index, /Play Poker Gym is free\. If it helped, you can tip on Ko-fi/);
  }
  {
    const swBuild = read('scripts/build.mjs');
    assert.ok(!swBuild.includes('ko-fi'));
  }
  {
    const landing = read('web/landing.html');
    const footer = landing.slice(landing.indexOf('<footer>'), landing.indexOf('</footer>'));
    for (const href of ['/web/', '/web/?daily=1', '#games-heading', 'mailto:meep@mail.grokbot.com', '/web/privacy', EXPECTED_URL]) {
      assert.ok(footer.includes(`href="${href}`), `footer links ${href}`);
    }
    assert.match(footer.replace(/<[^>]+>/g, ''), /Free, education only\. No real-money gambling\. Built with AI assistance\./);
    assert.doesNotMatch(footer, /wes|pennock|\$\d|subscri|per month|\/mo\b|pricing/i);
  }
});
