// Generates the scenario pages that pair one search question with one drill.
// Each page answers in the first sentence, shows the reasoning, and links to
// the exact authored hand (?drill=) or the five-hand practice (?practice=).
// Run: node scripts/build-scenarios.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const BASE = 'https://playpokergym.com';
const UPDATED = '2026-11-04';

import { scenarios } from './scenarios.mjs';



import { HEAD_ASSETS, header, footer } from './site-chrome.mjs';
import { DRILL_PACKS, HUBS, familyOf, hubSections, relatedSlugs } from './guide-families.mjs';

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function gameName(slug) {
  if (slug.startsWith('blackjack-')) return 'Blackjack';
  if (slug.startsWith('video-poker-')) return 'Video poker';
  if (slug.startsWith('baccarat-')) return 'Baccarat';
  if (slug.startsWith('holdem-')) return 'Hold\u2019em';
  return 'Free trainers';
}

// Search-shaped title: game name first, "vs" instead of "against", plus the
// year, so the title starts with the words people actually type.
const GAME_WORD = [['blackjack-', 'Blackjack'], ['video-poker-', 'Video poker'], ['holdem-', 'Hold\u2019em'], ['baccarat-', 'Baccarat']];
export function seoTitle(s) {
  if (s.seoTitle) return s.seoTitle;
  let t = s.title.replace(/ against (?:a |an )?(?:dealer )?/i, ' vs ');
  const game = GAME_WORD.find(([prefix]) => s.slug.startsWith(prefix));
  const lower = t.toLowerCase();
  if (game && !lower.includes(game[1].toLowerCase().slice(0, 6)) && !lower.includes('jacks or better')) {
    t = `${game[1]} ${/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t}`;
  }
  return `${t} (2026)`;
}

// Search results cut titles at roughly 60–65 characters, so the brand suffix
// shrinks or drops before the search words do. The page's own words always
// come first; Google shows the site name separately anyway.
export const TITLE_MAX = 65;
export function pageTitle(t) {
  for (const suffix of [' \u2014 Play Poker Gym', ' | Poker Gym', '']) {
    if (t.length + suffix.length <= TITLE_MAX) return t + suffix;
  }
  return t;
}

// Questions every learner asks about a hand, appended when a page has fewer than three.
const GAME_FAQ = {
  'blackjack-': ['Which blackjack rules is this answer for?', 'Six decks, dealer stands on soft 17, double after split allowed, no surrender. The free trainer grades with those exact rules and shows the expected value of each option.'],
  'video-poker-': ['Which pay table is this hold for?', 'Full-pay 9/6 Jacks or Better (9 for a full house, 6 for a flush), which returns about 99.54% with perfect play. The free trainer scores every hold against that table.'],
  'baccarat-': ['Is there a baccarat strategy that beats the house?', 'No. The draws are fixed by the tableau, so the only choice is the bet. Banker at about 1.06% is the cheapest; Tie at 8:1 is the most expensive at about 14.4%.'],
  'holdem-': ['How do I turn outs into odds quickly?', 'Use the rule of 4 and 2: multiply your outs by 4 on the flop (two cards to come) or by 2 on the turn. Nine flush outs is about 36% on the flop and 18% on the turn.'],
  'free-': ['Do I need an account or money to practice?', 'No. Play Poker Gym runs in the browser with no signup, no download and no real money; progress is saved on your device.'],
};

// Optional depth sections (scenarios.mjs: chart, changes, quiz). The rules line
// matches the trainer (src/games/blackjack.js GAME) and GAME_FAQ above.
export const BJ_RULES = 'Six decks, blackjack pays 3:2, dealer stands on soft 17, double on any first two cards, double after split allowed, split up to four hands, split aces get one card each and can\u2019t be resplit, no surrender, and the dealer checks for blackjack before you act, so a dealer blackjack never takes a double or split bet. These are the rules the free trainer deals and grades with.';
export const UPCARDS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];
export const PLAY = { S: 'Stand', H: 'Hit', D: 'Double', P: 'Split' };
// Optional chart.ev: { split|hit|double|stand: [10 values] }, the coach
// engine's expected value per 1-unit bet (test/scenarios.test.js checks them).
const EV_ACTIONS = new Set(['split', 'hit', 'double', 'stand']);
export function fmtEv(v) {
  const r = Math.round(v * 100) / 100;
  if (r === 0) return '0.00';
  return `${r > 0 ? '+' : '\u2212'}${Math.abs(r).toFixed(2)}`;
}

// Escapes, then turns [label](/path/) into a link. Only site-relative paths.
function inline(text) {
  return esc(text).replace(/\[([^\]]+)\]\((\/[^)\s]+)\)/g, (_, label, href) => `<a href="${href}">${label}</a>`);
}

function evRows(s) {
  if (!s.chart.ev) return '';
  return Object.entries(s.chart.ev).map(([action, values]) => {
    if (!EV_ACTIONS.has(action) || values.length !== UPCARDS.length) throw new Error(`${s.slug}: bad chart.ev ${action}`);
    return `\n<tr class="ev"><th scope="row">EV if you ${action}</th>${values.map(v => `<td>${fmtEv(v)}</td>`).join('')}</tr>`;
  }).join('');
}

function depth(s) {
  if (!s.chart && !s.changes) return '';
  const out = [];
  if (s.chart) {
    const { label, up, cells, note } = s.chart;
    if (cells.length !== UPCARDS.length) throw new Error(`${s.slug}: chart needs ${UPCARDS.length} cells`);
    const td = [...cells].map((c, i) => {
      const play = PLAY[c];
      if (!play) throw new Error(`${s.slug}: unknown chart cell ${c}`);
      return UPCARDS[i] === up ? `<td><strong>${play}</strong></td>` : `<td>${play}</td>`;
    }).join('');
    out.push(`<h2>${esc(label)} against every dealer upcard</h2>
<div class="table-scroll"><table class="chart-row"><caption>Basic strategy for ${esc(label)}: six decks, dealer stands on soft 17${s.chart.ev ? '. EV rows: expected return per 1-unit bet from a full shoe, from the trainer\u2019s coach engine' : ''}</caption>
<thead><tr><th scope="col">Dealer shows</th>${UPCARDS.map(u => `<th scope="col">${u}</th>`).join('')}</tr></thead>
<tbody><tr><th scope="row">${esc(label)}</th>${td}</tr>${evRows(s)}</tbody></table></div>${note ? `\n<p class="note">${inline(note)}</p>` : ''}`);
  }
  out.push(`<h2>Rules this answer assumes</h2>\n<p>${esc(BJ_RULES)}</p>`);
  if (s.changes) out.push(`<h2>What changes the answer</h2>\n<ul>\n${s.changes.map(c => `<li>${inline(c)}</li>`).join('\n')}\n</ul>`);
  if (s.quiz) out.push(`<h2>Check yourself</h2>\n<p>Answer each one in your head, then open it. Each links to a hand you can play in the free trainer.</p>\n<ol class="quiz">\n${s.quiz.map(qz => `<li><p><strong>${esc(qz.q)}</strong></p>\n<details><summary>Show the answer</summary><p>${inline(qz.a)} <a href="${esc(qz.href)}">${esc(qz.link)} \u2192</a></p></details></li>`).join('\n')}\n</ol>`);
  const drill = s.cta[1].includes('drill=') ? ` or <a href="${esc(s.cta[1])}">replay this exact hand</a>` : '';
  out.push(`<h2>Practice it</h2>\n<p>Reading the answer is the easy part. <a href="/web/?practice=blackjack&amp;ref=guide">Play five blackjack hands in the free trainer</a>${drill}: you make the call first, then the coach grades it and shows the value of every option. Missed hands come back for review. For the whole chart, see the <a href="/guides/blackjack-basic-strategy-trainer/">basic strategy trainer guide</a>.</p>`);
  return `\n${out.join('\n')}`;
}

function enrich(s, all) {
  const prefix = Object.keys(GAME_FAQ).find(p => s.slug.startsWith(p));
  const faq = [...s.faq];
  if (faq.length < 3 && prefix && !faq.some(([q]) => q === GAME_FAQ[prefix][0])) faq.push(GAME_FAQ[prefix]);
  // Related decisions: same game and hand family first (guide-families.mjs).
  // A hand-picked label wins over the target's title; both are the question.
  const curated = new Map(s.related.map(([slug, label]) => [slug, label]));
  const related = relatedSlugs(s.slug, [...curated.keys()], all)
    .map(slug => [slug, curated.get(slug) ?? all.find(o => o.slug === slug).title]);
  return { ...s, faq, related, title: seoTitle(s), h1: s.title };
}

// Every decision guide links up to its game hub, and to the game's
// strategy-trainer page when it is not that page itself.
function upLinks(slug) {
  const hub = HUBS[familyOf(slug).game];
  if (!hub) return '';
  const out = [`<p class="note"><a href="${hub.href}">${esc(hub.label)}</a></p>`];
  if (hub.chart && hub.chart[0] !== slug) out.push(`<p class="note"><a href="/guides/${hub.chart[0]}/">${esc(hub.chart[1])}</a></p>`);
  for (const [href, label, slugs] of DRILL_PACKS) if (slugs.includes(slug)) out.push(`<p class="note"><a href="${href}">${esc(label)}</a></p>`);
  return `${out.join('\n')}\n`;
}

function page(s) {
  const url = `${BASE}/guides/${s.slug}/`;
  const faqSchema = {
    '@type': 'FAQPage',
    mainEntity: s.faq.map(([q, a]) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
  const article = {
    '@type': 'Article',
    headline: s.title,
    description: s.description,
    datePublished: UPDATED,
    dateModified: s.updated || UPDATED,
    author: { '@type': 'Organization', name: 'Play Poker Gym', url: `${BASE}/about/` },
    publisher: { '@type': 'Organization', '@id': `${BASE}/#organization`, name: 'Play Poker Gym', url: `${BASE}/` },
    mainEntityOfPage: url,
  };
  const crumbs = {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Play Poker Gym', item: `${BASE}/` },
      { '@type': 'ListItem', position: 2, name: 'Guides', item: `${BASE}/guides/` },
      { '@type': 'ListItem', position: 3, name: s.title, item: url },
    ],
  };
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(pageTitle(s.title))}</title>
<meta name="description" content="${esc(s.description)}">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${esc(s.title)}">
<meta property="og:description" content="${esc(s.description)}">
<meta property="og:type" content="article"><meta property="og:url" content="${url}">
<meta property="og:image" content="${BASE}/og.png"><meta property="og:site_name" content="Play Poker Gym">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/web/icon.svg" type="image/svg+xml">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">
<link rel="sitemap" type="application/xml" href="/sitemap.xml">
${HEAD_ASSETS}
<script type="application/ld+json">
${JSON.stringify({ '@context': 'https://schema.org', '@graph': [article, faqSchema, crumbs] }, null, 2)}
</script>
</head><body>
${header('guides')}
<main id="main" class="wrap">
<p class="crumbs"><a href="/guides/">Guides</a> / ${esc(gameName(s.slug))}</p>
<div class="article-grid">
<article>
<p class="kicker">${esc(gameName(s.slug))} \u00b7 free practice, no signup</p>
<h1>${esc(s.h1 || s.title)}</h1>
<div class="felt answer-card">
<p class="kicker">The answer</p>
<p class="answer">${esc(s.answer)}</p>
</div>
<div class="play-row"><a class="cta" href="${esc(s.cta[1])}">${esc(s.cta[0])} \u2192</a><span class="note">The coach grades your call and explains it. Free, no signup.</span></div>
<h2>Why</h2>
${s.why.map(p => `<p>${esc(p)}</p>`).join('\n')}${depth(s)}
<p class="note">The trainer grades every decision against basic strategy, 9/6 Jacks or Better, or the standard baccarat tableau \u2014 the same answer you just read.</p>
<section class="faq">
<h2>Questions</h2>
${s.faq.map(([q, a]) => `<h3>${esc(q)}</h3>\n<p>${esc(a)}</p>`).join('\n')}
</section>
</article>
<aside>
<div class="box">
<h2>Related decisions</h2>
<ul class="links">
${s.related.map(([slug, label]) => `<li><a href="/guides/${slug}/">${esc(label)}</a></li>`).join('\n')}
</ul>
${upLinks(s.slug)}<p class="note"><a href="/guides/">All guides</a></p>
</div>
</aside>
</div>
</main>
${footer()}
<script src="/web/posthog-loader.js"></script></body></html>
`;
}

for (const scenario of scenarios) {
  const dir = path.join(root, 'public', 'guides', scenario.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), page(enrich(scenario, scenarios)));
  console.log('wrote', path.relative(root, path.join(dir, 'index.html')));
}


// Hub page: one crawlable index so the scenario pages are not orphans even
// before the existing guides link to them.
// Each hub section opens with a short, original intro (what the guides answer
// and the rules they assume), so /guides/ is more than a bare link list.
const GROUPS = [
  ['Blackjack', slug => slug.startsWith('blackjack-'),
    'When to hit, stand, double or split with a specific hand against each dealer upcard. Every answer assumes six decks, the dealer standing on soft 17 and double after split, the same rules the free trainer deals and grades.'],
  ['Video poker', slug => slug.startsWith('video-poker-'),
    'Which cards to hold in full-pay 9/6 Jacks or Better, the version that pays 9 for a full house and 6 for a flush. Most guides settle a hold that looks close, like a low pair against four to a flush.'],
  ['Baccarat', slug => slug.startsWith('baccarat-'),
    'Baccarat has no playing decisions, so these guides explain the third-card rules and what each bet costs you. Banker carries the lowest house edge, even after the 5% commission.'],
  ["Hold'em", slug => slug.startsWith('holdem-'),
    'Drawing odds and preflop matchups: how often a flush draw, straight draw or pocket pair comes in, and who is ahead when AK meets a pocket pair. Every answer counts only the cards you can see.'],
  ['Free trainers', slug => slug.startsWith('free-'),
    'What the free trainer covers for each game and how it compares with charts and other apps. Everything runs in the browser with no signup, no download and no real money.'],
];
const EXISTING = [
  ['Blackjack decisions', '/guides/blackjack/', 'Hard 16, soft 18 and a split decision.'],
  ['Jacks or Better hands', '/guides/jacks-or-better/', 'A high pair, a low pair and four to a royal.'],
  ['Baccarat odds', '/guides/baccarat/', 'House edge, commission and the tie payout.'],
  ["Hold'em best five", '/guides/holdem-best-five/', 'Playing the board, kickers and ace-low straights.'],
  ['Drill pack 01', '/guides/weekly-01/', 'Five blackjack decisions with a return-practice routine.'],
];

const HUB_TITLE = 'Casino Strategy Guides: Blackjack, Video Poker & Baccarat';

// CollectionPage + ItemList (every guide on the hub, in page order) +
// BreadcrumbList, so search engines read the hub as the index of the guides.
function hubSchema() {
  const items = [
    ...GROUPS.flatMap(([, match]) => scenarios.filter(s => match(s.slug)).map(s => [`${BASE}/guides/${s.slug}/`, s.title])),
    ...EXISTING.map(([name, href]) => [`${BASE}${href}`, name]),
  ];
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: HUB_TITLE,
        url: `${BASE}/guides/`,
        isPartOf: { '@type': 'WebSite', name: 'Play Poker Gym', url: `${BASE}/` },
        mainEntity: {
          '@type': 'ItemList',
          name: HUB_TITLE,
          numberOfItems: items.length,
          itemListElement: items.map(([url, name], i) => ({ '@type': 'ListItem', position: i + 1, url, name })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Play Poker Gym', item: `${BASE}/` },
          { '@type': 'ListItem', position: 2, name: 'Guides', item: `${BASE}/guides/` },
        ],
      },
    ],
  };
}

function hub() {
  const sections = GROUPS.map(([name, match, intro]) => {
    const rows = scenarios.filter(s => match(s.slug));
    if (!rows.length) return '';
    return `<section class="game-card"><h2>${esc(name)}</h2><p class="count">${rows.length} guide${rows.length === 1 ? '' : 's'}</p>\n<p class="intro">${esc(intro)}</p>\n<ul class="links">\n${rows.map(s => `<li><a href="/guides/${s.slug}/">${esc(s.title)}</a></li>`).join('\n')}\n</ul></section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(HUB_TITLE)}</title>
<meta name="description" content="Free casino strategy guides: blackjack basic strategy, Jacks or Better video poker holds, baccarat and Hold'em odds. Each with a free drill. No signup.">
<link rel="canonical" href="${BASE}/guides/">
<meta property="og:title" content="${esc(HUB_TITLE)}">
<meta property="og:description" content="One question, one answer, one drill. Free practice with no signup.">
<meta property="og:type" content="website"><meta property="og:url" content="${BASE}/guides/">
<meta property="og:image" content="${BASE}/og.png"><meta property="og:site_name" content="Play Poker Gym">
<link rel="icon" href="/web/icon.svg" type="image/svg+xml">
<meta name="robots" content="index,follow,max-image-preview:large">
<link rel="sitemap" type="application/xml" href="/sitemap.xml">
${HEAD_ASSETS}
<script type="application/ld+json">
${JSON.stringify(hubSchema(), null, 2)}
</script>
</head><body>
${header('guides')}
<main id="main">
<div class="wrap hub-head">
<p class="kicker">Guides \u00b7 ${scenarios.length} decisions</p>
<h1>${esc(HUB_TITLE)}</h1>
<p class="lede">Free basic strategy for blackjack, 9/6 Jacks or Better video poker, baccarat and Hold\u2019em odds. Each guide answers one question in its first sentence, shows the reasoning, then deals you that exact hand to practice.</p>
<div class="game-grid">
${sections}
</div>
<div class="box" style="margin-top:16px">
<h2>Longer guides</h2>
<ul class="links">
${EXISTING.map(([name, href, note]) => `<li><a href="${href}">${esc(name)}</a> <span class="note">${esc(note)}</span></li>`).join('\n')}
</ul>
</div>
</div>
<section class="felt drill-band" style="border-radius:0">
<div class="wrap">
<div><p class="kicker">The Daily Drill</p><h2>Five hands. Same for everyone. New every midnight.</h2><p>Finish, share your grid without spoilers, come back tomorrow.</p></div>
<a class="cta" href="/web/?ref=guide">Open the free trainer \u2192</a>
</div>
</section>
</main>
${footer()}
<script src="/web/posthog-loader.js"></script></body></html>
`;
}

mkdirSync(path.join(root, 'public', 'guides'), { recursive: true });
writeFileSync(path.join(root, 'public', 'guides', 'index.html'), hub());
console.log('wrote public/guides/index.html');

// Game hubs (hand-written long guides) get a generated list of every guide in
// their game, between markers so each build replaces it in place. The anchor is
// the guide's question. The portable itch bundle strips this block
// (portable-links.mjs), because it does not ship the one-question guides.
export const HUB_START = '<!-- guide-index:start (generated by scripts/build-scenarios.mjs) -->';
export const HUB_END = '<!-- guide-index:end -->';
for (const [game, hub] of Object.entries(HUBS)) {
  const file = path.join(root, hub.file);
  let html = readFileSync(file, 'utf8');
  const sections = hubSections(game, scenarios).map(({ heading, slugs }) =>
    `<h3>${esc(heading)}</h3>\n<ul class="links">\n${slugs.map(slug => `<li><a href="/guides/${slug}/">${esc(scenarios.find(o => o.slug === slug).title)}</a></li>`).join('\n')}\n</ul>`).join('\n');
  const block = `${HUB_START}\n<section class="box hub-guides" id="all-guides">\n<h2>${esc(hub.heading)}</h2>\n<p>${esc(hub.intro)}</p>\n${sections}\n<p class="note"><a href="/guides/">All strategy guides for every game</a></p>\n</section>\n${HUB_END}`;
  const start = html.indexOf(HUB_START);
  if (start >= 0) {
    const end = html.indexOf(HUB_END, start);
    if (end < 0) throw new Error(`${hub.file}: guide index end marker missing`);
    html = html.slice(0, start) + block + html.slice(end + HUB_END.length);
  } else {
    // First run: place it above the closing "Written with AI assistance" note.
    const at = html.lastIndexOf('<p class="note">Written');
    if (at < 0) throw new Error(`${hub.file}: no closing note to place the guide index above`);
    html = html.slice(0, at) + block + '\n' + html.slice(at);
  }
  writeFileSync(file, html);
  console.log('wrote guide index into', hub.file);
}
