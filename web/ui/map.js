// Trainer home ("map") screen, Today card, Daily history/squares, and Daily share image.
import { CLASS_BY_ID, STAT_LABEL } from '../../src/rpg/classes.js';
import { GYMS, GYM_BY_ID, gymForClass } from '../../src/rpg/gyms.js';
import {
  canBattle, canPractice, canTrain, levelFromXp, practiceSummary, recommendedPractice,
  mistakeReviewQueue, localDayKey, beginSession, SESSION_HANDS, masteryRank, MASTERY_LABEL, dailyOf,
} from '../../src/rpg/state.js';
import {
  dailyKey, dailyPlan, dailyNumber, DAILY_HANDS, DAILY_GAME_LABEL,
  dailySummary, formatDailyCountdown,
} from '../../src/rpg/daily.js';
import { DRILL_GAMES } from '../../src/rpg/drills.js';
import { buildDailyShareText, shareUrl, newShareId } from '../../src/rpg/links.js';
import { TIP_HTML } from './battle-games.js';
import { renderReviewCard } from './review.js';

export function todayHeroTitle(daily, key, totalHands = DAILY_HANDS) {
  if (daily?.lastKey === key) {
    const correct = (daily.history?.find(entry => entry.key === key)?.results ?? []).filter(Boolean).length;
    return `You got ${correct} out of ${totalHands} today.`;
  }
  return 'Can you get 5 out of 5?';
}

export function dailyShareText(key, results, number, _unused = null, shareId = null) {
  const plan = dailyPlan(key);
  const games = [...new Set(plan.map(entry => DAILY_GAME_LABEL[entry.game]))];
  return buildDailyShareText({ number, results, total: DAILY_HANDS, games, shareId });
}

export function renderDailyImage(number, results, games) {
  const tally = results.filter(v => v).length;
  const canvas = document.createElement('canvas');
  const w = 600, h = 360;
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0a1a14';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#d4a843';
  ctx.font = 'bold 36px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Poker Gym Daily', w / 2, 56);
  ctx.fillStyle = '#e8f0e8';
  ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`#${number}  ${tally}/${results.length}`, w / 2, 100);
  const sq = 52, gap = 10;
  const gridW = results.length * (sq + gap) - gap;
  const startX = (w - gridW) / 2;
  const startY = 130;
  results.forEach((ok, i) => {
    ctx.fillStyle = ok ? '#27ae60' : '#c0392b';
    const x = startX + i * (sq + gap);
    ctx.fillRect(x, startY, sq, sq);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(ok ? '\u2713' : '\u2715', x + sq / 2, startY + sq / 2 + 10);
  });
  ctx.fillStyle = '#8fa89a';
  ctx.font = '18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText((games || []).join(' \u00b7 '), w / 2, startY + sq + 44);
  ctx.fillStyle = '#d4a843';
  ctx.font = '16px monospace';
  ctx.fillText('playpokergym.com', w / 2, h - 28);
  return canvas;
}

export async function shareDaily(ctx, text, useShare, results = null, number = null, games = null) {
  const { el } = ctx;
  const status = el('dailyShareStatus');
  const preview = el('dailySharePreview');
  const shareId = newShareId();
  const url = number ? shareUrl(number, shareId) : null;
  const textWithId = url && text ? text.replace(/https:\/\/playpokergym\.com\/web\/\?ref=share&d=\d+/, url) : text;
  if (preview && textWithId) preview.value = textWithId;
  try {
    if (useShare && typeof navigator.share === 'function') {
      if (results && number && typeof navigator.canShare === 'function') {
        try {
          const canvas = renderDailyImage(number, results, games ?? []);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
          if (blob) {
            const file = new File([blob], 'poker-gym-daily.png', { type: 'image/png' });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ title: 'Poker Gym Daily', text: textWithId, files: [file] });
              status.textContent = 'Share options closed. Delivery is handled by your chosen app.';
              window.trackEvent?.('share', { channel: 'daily', format: 'image' });
              window.trackEvent?.('share_click', { game: 'daily', channel: 'native', share_id: shareId });
              return;
            }
          }
        } catch { /* fall through to text share */ }
      }
      await navigator.share({ title: 'Poker Gym Daily', text: textWithId });
      status.textContent = 'Share options closed. Delivery is handled by your chosen app.';
      window.trackEvent?.('share', { channel: 'daily', format: 'text' });
      window.trackEvent?.('share_click', { game: 'daily', channel: 'native', share_id: shareId });
    } else {
      await navigator.clipboard.writeText(textWithId);
      status.textContent = 'Result copied. Nothing sent; paste it where you choose.';
      window.trackEvent?.('share', { channel: 'copy', surface: 'daily' });
      window.trackEvent?.('share_click', { game: 'daily', channel: 'copy', share_id: shareId });
    }
  } catch (error) {
    status.textContent = error?.name === 'AbortError'
      ? 'Sharing canceled. Nothing sent by Play Poker Gym.'
      : 'Copy unavailable. Result selected; use your device’s Copy command. Nothing sent.';
    preview.hidden = false;
    preview.focus();
    preview.select();
  }
  status.hidden = false;
}

export function computeToday(ctx) {
  const { getProfile, setProfile, save, TRAINING_LABEL, startDaily, startGym, openReview } = ctx;
  const profile = getProfile();
  if (profile.activeSession) {
    const s = profile.activeSession;
    return {
      state: `You have an unfinished ${GYM_BY_ID[s.gymId].name} session: ${s.played} of ${SESSION_HANDS} hands done.`,
      label: `Resume five hands · ${s.played} of ${SESSION_HANDS}`,
      action: () => startGym(GYM_BY_ID[s.gymId], true),
    };
  }
  const key = dailyKey();
  const number = dailyNumber(key);
  const daily = dailyOf(profile);
  const progress = daily.progress;
  if (daily.lastKey !== key) {
    if (progress && progress.key === key && progress.index > 0 && progress.index < DAILY_HANDS) {
      return {
        state: `Daily Drill #${number} is in progress: ${progress.index} of ${DAILY_HANDS} hands done.`,
        label: 'Resume Daily Drill',
        action: () => startDaily('map_resume'),
      };
    }
    return {
      state: `Daily Drill #${number} is ready. Five hands across all four games, the same drill for everyone today.`,
      label: `Play Daily Drill #${number}`,
      action: () => startDaily('map'),
    };
  }
  const due = mistakeReviewQueue(profile, localDayKey()).filter(row => row.due).length;
  const countdown = formatDailyCountdown();
  if (due) {
    return {
      state: `Daily Drill #${number} is done. The next one unlocks in ${countdown}. You have ${due} mistake review${due === 1 ? '' : 's'} due now.`,
      label: `Review ${due} mistake${due === 1 ? '' : 's'}`,
      action: () => openReview(),
    };
  }
  const rec = recommendedPractice(profile);
  const gym = rec ? GYM_BY_ID[rec.gymId] : gymForClass(profile.classId);
  return {
    state: `Daily Drill #${number} is done. The next one unlocks in ${countdown}. Keep training with five hands of ${TRAINING_LABEL[gym.game]}.`,
    label: `Play five hands of ${TRAINING_LABEL[gym.game]}`,
    action: () => {
      const latest = getProfile();
      if (!latest.activeSession) setProfile(beginSession(latest, gym.id));
      save();
      startGym(gym, true);
    },
  };
}

function renderDailySquares(el, daily, key) {
  const host = el('dailySquares');
  if (!host) return;
  host.replaceChildren();
  const played = daily.lastKey === key;
  const results = played ? (daily.history.find(entry => entry.key === key)?.results ?? []) : [];
  for (let i = 0; i < DAILY_HANDS; i++) {
    const sq = document.createElement('span');
    if (played && i < results.length) {
      sq.className = 'sq ' + (results[i] ? 'sq-green' : 'sq-red');
      sq.textContent = results[i] ? '✓' : '✕';
    } else {
      sq.className = 'sq sq-empty';
    }
    host.appendChild(sq);
  }
  host.setAttribute('aria-label', played
    ? `Today's result: ${results.filter(Boolean).length} of ${results.length} correct`
    : 'Daily Drill not played yet');
}

function renderDailyHistory(el, history, key) {
  const host = el('dailyHistoryContent');
  host.replaceChildren();
  const summary = dailySummary(history, key);
  const line = text => {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    host.appendChild(p);
  };
  if (!summary.entries.length) {
    line('Finish a Daily Drill to start your record. No completed drills in the last 14 days.');
    return;
  }
  const score = row => row.hands ? `${row.correct}/${row.hands} correct (${Math.round(100 * row.correct / row.hands)}%) · ${row.sessions} drills` : 'No completed drills';
  line(`Last 7 days: ${score(summary.recent)}`);
  line(`Previous 7 days: ${score(summary.previous)}`);
  line('By game, last 7 days:');
  for (const row of summary.games) {
    line(`${DAILY_GAME_LABEL[row.game]}: ${row.hands ? `${row.correct}/${row.hands} correct` : 'no hands'}`);
  }
  line('Recent days:');
  for (const row of summary.entries) line(`${row.key} · ${row.correct}/${DAILY_HANDS} correct`);
}

export function renderToday(ctx) {
  const { el, getProfile, startDaily } = ctx;
  const profile = getProfile();
  const state = el('todayState');
  const actions = el('todayActions');
  if (!state || !actions || !profile) return;
  actions.replaceChildren();
  el('dailySharePreview').hidden = true;
  el('dailySharePreview').value = '';
  el('dailyShareStatus').hidden = true;

  const today = computeToday(ctx);
  state.textContent = today.state;
  const primary = document.createElement('button');
  primary.className = 'primary';
  primary.textContent = today.label;
  primary.onclick = today.action;
  actions.appendChild(primary);

  const key = dailyKey();
  const daily = dailyOf(profile);
  renderDailyHistory(el, daily.history, key);
  renderDailySquares(el, daily, key);
  const title = el('todayTitle');
  if (title) title.textContent = todayHeroTitle(daily, key, DAILY_HANDS);
  if (daily.lastKey === key) {
    const results = daily.history.find(entry => entry.key === key)?.results ?? [];
    const text = dailyShareText(key, results, dailyNumber(key));
    const number = dailyNumber(key);
    const games = [...new Set(dailyPlan(key).map(entry => DAILY_GAME_LABEL[entry.game]))];
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = 'Replay Daily Drill';
    again.onclick = () => startDaily('replay');
    actions.appendChild(again);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy Daily result';
    copy.onclick = () => shareDaily(ctx, text, false, results, number, games);
    actions.appendChild(copy);
    el('dailySharePreview').value = text;
    const fb = document.createElement('p');
    fb.className = 'hint';
    fb.innerHTML = 'Feedback? <a href="mailto:meep@mail.grokbot.com?subject=Poker%20Gym%20feedback">Email</a> · <a href="https://github.com/MeepTheTendie/pokergym/issues/1" target="_blank" rel="noopener noreferrer">GitHub</a>';
    actions.appendChild(fb);
    const tip = document.createElement('p');
    tip.className = 'hint tip-link';
    tip.innerHTML = TIP_HTML;
    actions.appendChild(tip);
  }
}

export function renderMap(ctx) {
  const { el, fmt, getProfile, setProfile, save, renderSprite, startGym, TRAINING_LABEL } = ctx;
  const profile = getProfile();
  renderToday(ctx);
  const cls = CLASS_BY_ID[profile.classId];
  const lvl = levelFromXp(profile.xp);
  renderSprite(profile);

  el('trainerLine').textContent = `${cls.name} · Level ${lvl.level}`;
  el('trainerStats').textContent =
    `${STAT_LABEL.focus} ${profile.stats.focus}  ${STAT_LABEL.nerve} ${profile.stats.nerve}  ${STAT_LABEL.read} ${profile.stats.read}`;
  el('xpBar').style.width = `${Math.round((lvl.into / lvl.needed) * 100)}%`;
  el('xpLine').textContent = `${fmt(lvl.into)} / ${fmt(lvl.needed)} XP`;
  el('scoreCount').textContent = fmt(profile.score);
  el('bestStreak').textContent = fmt(profile.bestStreak);
  const practice = el('practiceSummary');
  if (practice) {
    practice.replaceChildren();
    const summaryRows = practiceSummary(profile);
    for (const row of summaryRows) {
      const tier = masteryRank(profile, row.game);
      const result = document.createElement('p');
      result.className = 'hint';
      result.textContent = `${row.name}${tier ? ` · ${MASTERY_LABEL[tier]}` : ''} · ${
        row.played ? `${row.accuracy}% correct · ${row.optimal}/${row.played}` : 'No hands yet'}`;
      practice.appendChild(result);
    }
    if (summaryRows.some(row => masteryRank(profile, row.game))) {
      const legend = document.createElement('p');
      legend.className = 'hint';
      legend.textContent = 'Ranks track your last 20 un-hinted hands: 70% Bronze, 80% Silver, 90% Gold. A rank unlocks that game’s Master Drill.';
      practice.appendChild(legend);
    }
  }

  const sessions = el('shortSessions');
  sessions.replaceChildren();
  if (profile.activeSession) {
    const resume = document.createElement('button');
    resume.id = 'btnResumeSession';
    resume.textContent = `Resume five hands · ${profile.activeSession.played} of ${SESSION_HANDS} done`;
    resume.onclick = () => startGym(GYM_BY_ID[profile.activeSession.gymId], true);
    sessions.append(resume);
  } else {
    const recommendation = recommendedPractice(profile);
    if (recommendation) {
      const reason = document.createElement('p');
      reason.id = 'practiceRecommendation';
      reason.className = 'hint';
      reason.textContent = `Suggested next: ${TRAINING_LABEL[recommendation.game]} · ${recommendation.optimal}/${recommendation.played} correct. This is the game where your recent accuracy is lowest, among games with at least five hands. Hinted plays count too; it is a practice suggestion, not a skill rating.`;
      sessions.append(reason);
    }
    for (const gym of GYMS.filter(g => canTrain(profile, g.id))) {
      const button = document.createElement('button');
      button.dataset.sessionGym = gym.id;
      button.textContent = `${gym.id === recommendation?.gymId ? 'Suggested · ' : ''}Five hands · ${TRAINING_LABEL[gym.game]}`;
      button.onclick = () => { setProfile(beginSession(getProfile(), gym.id)); save(); startGym(gym, true); };
      sessions.append(button);
    }
    for (const game of DRILL_GAMES) {
      const rank = masteryRank(profile, game);
      if (!rank) continue;
      const gym = GYMS.find(g => g.game === game);
      const button = document.createElement('button');
      button.dataset.drillGym = gym.id;
      button.dataset.drillMode = 'master';
      button.textContent = `Master Drill · ${MASTERY_LABEL[rank]} · ${TRAINING_LABEL[game]}`;
      button.onclick = () => { setProfile(beginSession(getProfile(), gym.id)); save(); startGym(gym, true, 'master'); };
      sessions.append(button);
    }
    if ((profile.mistakes ?? []).some(m => m.game === 'blackjack')) {
      const gym = GYMS.find(g => g.game === 'blackjack');
      const button = document.createElement('button');
      button.dataset.drillGym = gym.id;
      button.dataset.drillMode = 'weak';
      button.textContent = 'Weak-spot drill · Blackjack';
      button.onclick = () => { setProfile(beginSession(getProfile(), gym.id)); save(); startGym(gym, true, 'weak'); };
      sessions.append(button);
    }
  }
  for (const session of (profile.sessions ?? []).slice(0, 7)) {
    const result = document.createElement('p');
    result.className = 'hint';
    result.textContent = `${session.completedAt.slice(0, 10)} · ${GYM_BY_ID[session.gymId].name} · ${session.optimal}/${SESSION_HANDS} correct`;
    sessions.append(result);
  }

  el('playerFeedback').hidden = !(profile.sessions?.length);
  el('playerShare').hidden = !(profile.sessions?.length);

  renderReviewCard(ctx);

  const badges = el('badgeList');
  badges.innerHTML = '';
  for (const gym of GYMS) {
    const d = document.createElement('img');
    const owned = profile.badges.includes(gym.id);
    d.className = `badge${owned ? '' : ' locked'}`;
    d.src = `assets/badge-${{ videopoker: 'spade', blackjack: 'diamond', baccarat: 'heart', holdem: 'club' }[gym.game]}.png`;
    d.alt = owned ? `${gym.badge} badge` : `${gym.badge} (locked)`;
    d.width = 32;
    d.height = 32;
    d.style.opacity = owned ? '1' : '0.35';
    d.title = owned ? gym.badge : 'Locked';
    badges.appendChild(d);
  }

  const list = el('gymList');
  list.innerHTML = '';
  for (const gym of GYMS) {
    const cleared = profile.badges.includes(gym.id);
    const open = canBattle(profile, gym.id) || canPractice(profile, gym.id);
    if (!open) {
      const a = document.createElement('a');
      a.className = 'gym-link locked';
      a.href = `?practice=${gym.game}`;
      a.dataset.gym = gym.id;
      const nameSpan = document.createElement('span'); nameSpan.textContent = gym.name;
      const labelSmall = document.createElement('small'); labelSmall.textContent = TRAINING_LABEL[gym.game];
      const statusSmall = document.createElement('small'); statusSmall.textContent = '🔒 Gym locked · Free practice →';
      a.title = "Earn the previous gym's badge to unlock the full gym track. Free practice is always available.";
      a.append(nameSpan, labelSmall, statusSmall);
      list.appendChild(a);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = open ? 'primary' : '';
    btn.dataset.gym = gym.id;
    btn.disabled = !open;
    const nameSpan = document.createElement('span'); nameSpan.textContent = gym.name;
    const labelSmall = document.createElement('small'); labelSmall.textContent = TRAINING_LABEL[gym.game];
    const statusSmall = document.createElement('small'); statusSmall.textContent = cleared ? '✓ Badge earned · practice' : open ? '▶ Enter gym' : 'Locked';
    btn.append(nameSpan, labelSmall, statusSmall);
    btn.onclick = () => startGym(gym);
    list.appendChild(btn);
  }
}
