// End-of-session and end-of-daily recap card, streak calculation, push/calendar
// reminders, and session summary actions.
import { GYM_BY_ID } from '../../src/rpg/gyms.js';
import {
  localDayKey, addDays, beginSession, dailyCompleted, SESSION_HANDS,
} from '../../src/rpg/state.js';
import {
  dailyKey, dailyNumber, DAILY_HANDS, dayGap, formatDailyCountdown,
} from '../../src/rpg/daily.js';
import { shareUrl, newShareId } from '../../src/rpg/links.js';
import { pushSupported, currentSubscription, enablePush, disablePush } from '../push.js';
import { TIP_HTML } from './battle-games.js';

export function sessionStreak(profile, todayKey = localDayKey()) {
  const days = new Set();
  const isDayKey = (key) => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key);
  for (const s of (profile?.sessions ?? [])) {
    if (!s?.completedAt) continue;
    const dt = new Date(s.completedAt);
    if (!Number.isNaN(dt.getTime())) days.add(localDayKey(dt));
  }
  const daily = profile?.daily;
  if (isDayKey(daily?.lastKey)) days.add(daily.lastKey);
  for (const entry of (daily?.history ?? [])) {
    if (isDayKey(entry?.key)) days.add(entry.key);
  }
  if (!days.size) return 0;
  const sorted = [...days].sort();
  const latest = sorted[sorted.length - 1];
  const gap = dayGap(todayKey, latest);
  if (!Number.isFinite(gap) || gap < 0 || gap > 1) return 0;
  let streak = 0;
  let cursor = latest;
  while (days.has(cursor) && streak < days.size) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export function nextReminderLabel(now = new Date()) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 14, 0, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  try {
    return next.toLocaleString(undefined, {
      weekday: 'long', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
  } catch {
    return 'tomorrow morning';
  }
}

export function buildRecapReturnCopy({ daily, dailyDone, countdown }) {
  if (daily) return null;
  return dailyDone
    ? `Come back tomorrow for a fresh Daily Drill. The next one unlocks in ${countdown}.`
    : 'Come back tomorrow for a fresh Daily Drill.';
}

let appInstalledListenerAttached = false;

export function renderSessionSummary(ctx, session, daily = null) {
  const {
    el, getProfile, setProfile, save, gymId, sessionToken, sessionResults,
    sessionBest, sessionMistakes, analytics, openReview, startDaily, startGym,
    clearDailyRun, dailyShareText, getRecapInstallListener, setRecapInstallListener,
  } = ctx;
  const profile = getProfile();
  const box = el('sessionSummary');
  if (!box || (!session && !daily)) return;
  const results = daily ? daily.results : (session.results ?? sessionResults);
  const total = daily ? DAILY_HANDS : SESSION_HANDS;
  const correct = daily ? results.filter(Boolean).length : session.optimal;
  const missed = results.length ? results.filter(ok => !ok).length : Math.max(0, total - correct);
  const recapRunId = daily ? daily.token : sessionToken;
  const recapKind = daily ? 'daily' : 'session';
  const bestStreak = daily ? (profile?.daily?.streak ?? 0) : sessionBest;
  box.replaceChildren();
  const head = document.createElement('h2');
  head.textContent = daily ? `Daily Drill #${daily.number} complete` : 'Five hands complete';
  box.appendChild(head);

  const explain = document.createElement('p');
  explain.className = 'hint';
  explain.textContent = daily
    ? 'You played five hands from across the four games. Green squares are decisions you got right; red squares are the ones worth reviewing.'
    : 'You played five hands. Green squares are decisions you got right; red squares are the ones worth reviewing.';
  box.appendChild(explain);

  if (results.length > 0) {
    const grid = document.createElement('p');
    grid.className = 'session-grid';
    grid.setAttribute('role', 'img');
    grid.setAttribute('aria-label', `${correct} of ${results.length} decisions correct`);
    grid.textContent = results.map(ok => ok ? '🟩' : '🟥').join('');
    box.appendChild(grid);
  }
  const score = document.createElement('p');
  score.className = 'hint';
  score.textContent = daily
    ? `You got ${correct} of ${total} decisions right · ${bestStreak}-day Daily streak`
    : `You got ${correct} of ${total} decisions right · best streak ${bestStreak}`;
  box.appendChild(score);
  if (correct === total - 1) {
    const near = document.createElement('p');
    near.className = 'hint';
    near.textContent = daily
      ? 'So close — one more correct would have been a perfect drill. Try again tomorrow?'
      : 'So close — one more correct would have been a perfect run. Play again?';
    box.appendChild(near);
  }
  if (!daily) analytics.sessionComplete(sessionToken, { correct: session.optimal, hands: SESSION_HANDS });
  const miss = daily ? null : sessionMistakes[0];
  if (miss) {
    const detail = document.createElement('p');
    detail.className = 'hint';
    detail.textContent = `Worth another look: ${miss.situation} — ${miss.correction}`;
    box.appendChild(detail);
  }
  const dailyDone = daily ? true : Boolean(profile && dailyCompleted(profile, dailyKey()));
  const todayNum = dailyNumber(dailyKey());
  analytics.recapView({ daily_done: dailyDone, missed, run_id: recapRunId, run_kind: recapKind });

  const actions = document.createElement('div');
  actions.className = 'row';
  if (missed > 0 && profile?.mistakes?.length) {
    const review = document.createElement('button');
    review.type = 'button';
    review.textContent = 'Review my mistakes';
    review.onclick = () => {
      analytics.recapTap({ button: 'review_mistakes', run_id: recapRunId });
      openReview();
    };
    actions.appendChild(review);
  }
  if (!daily && !dailyDone) {
    const dailyBtn = document.createElement('button');
    dailyBtn.type = 'button';
    dailyBtn.className = 'primary';
    dailyBtn.textContent = `Play Daily Drill #${todayNum}`;
    dailyBtn.onclick = () => {
      analytics.recapTap({ button: 'daily_drill', run_id: recapRunId });
      analytics.returnPromptClicked({ daily_done: dailyDone, run_id: recapRunId });
      startDaily('recap');
    };
    actions.appendChild(dailyBtn);
  }

  const again = document.createElement('button');
  again.type = 'button';
  again.className = daily || dailyDone ? 'primary' : '';
  again.textContent = daily ? 'Replay this drill' : 'Play another five hands';
  again.onclick = () => {
    analytics.recapTap({ button: daily ? 'replay_daily' : 'play_again', run_id: recapRunId });
    box.hidden = true;
    if (daily) {
      clearDailyRun();
      startDaily('replay');
      return;
    }
    const gym = gymId ? GYM_BY_ID[gymId] : null;
    const latestProfile = getProfile();
    if (!gym || !latestProfile) return;
    setProfile(beginSession(latestProfile, gym.id));
    save();
    startGym(gym, true);
  };
  actions.appendChild(again);

  const challenge = document.createElement('button');
  challenge.type = 'button';
  challenge.textContent = 'Challenge a friend';
  challenge.onclick = async () => {
    const dayNum = dailyNumber(dailyKey());
    const shareId = newShareId();
    const text = daily
      ? dailyShareText(daily.key, daily.results, daily.number, null, shareId)
      : `Play Poker Gym: ${correct}/${SESSION_HANDS} correct in ${GYM_BY_ID[gymId]?.name ?? 'training'}. Beat my score on Daily Drill #${dayNum}: ${shareUrl(dayNum, shareId)}`;
    const flashLabel = (msg) => {
      challenge.textContent = msg;
      setTimeout(() => { if (challenge.isConnected) challenge.textContent = 'Challenge a friend'; }, 2000);
    };
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: 'Play Poker Gym Challenge', text });
        window.trackEvent?.('share', { channel: 'native', surface: daily ? 'recap_daily' : 'recap' });
        window.trackEvent?.('share_click', { game: daily ? 'daily' : (GYM_BY_ID[gymId]?.game ?? 'session'), channel: 'native', share_id: shareId });
      } else {
        await navigator.clipboard.writeText(text);
        window.trackEvent?.('share', { channel: 'copy', surface: daily ? 'recap_daily' : 'recap' });
        window.trackEvent?.('share_click', { game: daily ? 'daily' : (GYM_BY_ID[gymId]?.game ?? 'session'), channel: 'copy', share_id: shareId });
        flashLabel('Challenge copied!');
      }
      analytics.recapTap({ button: 'challenge', run_id: recapRunId });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(text);
        window.trackEvent?.('share', { channel: 'copy', surface: daily ? 'recap_daily' : 'recap' });
        window.trackEvent?.('share_click', { game: daily ? 'daily' : (GYM_BY_ID[gymId]?.game ?? 'session'), channel: 'copy', share_id: shareId });
        analytics.recapTap({ button: 'challenge', run_id: recapRunId });
        flashLabel('Challenge copied!');
      } catch {
        flashLabel('Copy unavailable');
      }
    }
  };
  actions.appendChild(challenge);
  box.appendChild(actions);

  const returnCopy = buildRecapReturnCopy({ daily, dailyDone, countdown: formatDailyCountdown() });
  if (returnCopy) {
    const returnLine = document.createElement('p');
    returnLine.className = 'hint';
    returnLine.textContent = returnCopy;
    box.appendChild(returnLine);
    analytics.returnPromptShown({ daily_done: dailyDone, run_id: recapRunId });
  }

  const reminders = document.createElement('section');
  reminders.className = 'recap-reminders';
  const remindHead = document.createElement('h3');
  remindHead.textContent = 'Want a reminder for tomorrow?';
  reminders.appendChild(remindHead);
  const remindIntro = document.createElement('p');
  remindIntro.className = 'hint';
  remindIntro.textContent = 'These two options do different things. Pick the one that matches what you want.';
  reminders.appendChild(remindIntro);

  if (pushSupported()) {
    window.trackEvent?.('push_prompt_shown', { surface: 'recap' });
    const pushBox = document.createElement('div');
    pushBox.className = 'reminder-option reminder-push';
    const pushTitle = document.createElement('h4');
    pushTitle.textContent = 'Browser notification';
    const pushCopy = document.createElement('p');
    pushCopy.className = 'hint';
    pushCopy.textContent = 'Sends a notification to this browser tomorrow morning. It works on this device only. No email, no account.';
    const remind = document.createElement('button');
    remind.type = 'button';
    remind.className = 'primary reminder-push-button';
    remind.textContent = 'Turn on browser reminder';
    const pushStatus = document.createElement('p');
    pushStatus.className = 'reminder-status';
    pushStatus.setAttribute('role', 'status');
    pushStatus.hidden = true;
    const setPushState = (on, message, tone = '') => {
      remind.textContent = on ? 'Turn off browser reminders' : 'Turn on browser reminder';
      remind.classList.toggle('is-on', on);
      pushStatus.hidden = !message;
      pushStatus.textContent = message;
      pushStatus.className = `reminder-status${message ? ' is-visible' : ''}${tone ? ` ${tone}` : ''}`;
    };
    let pushInteracted = false;
    remind.onclick = async () => {
      pushInteracted = true;
      const wasOn = remind.classList.contains('is-on');
      remind.disabled = true;
      let result = 'error';
      try {
        const existing = await currentSubscription();
        result = existing ? await disablePush() : await enablePush();
      } finally {
        remind.disabled = false;
      }
      window.trackEvent?.('push_opt_in', { result, surface: 'recap' });
      if (result === 'subscribed') {
        setPushState(true, `Reminders are on. Your next one arrives ${nextReminderLabel()}.`, 'is-on');
      } else if (result === 'unsubscribed') {
        setPushState(false, 'Reminders are off. You can turn them back on any time.');
      } else if (result === 'denied') {
        setPushState(false, 'Notifications are blocked for this site. Allow them in your browser settings, then try again.', 'is-error');
      } else if (result === 'dismissed') {
        setPushState(wasOn, 'No permission was given, so reminders did not change.');
      } else {
        setPushState(wasOn, 'Reminder change failed. Check your connection and try again.', 'is-error');
      }
    };
    currentSubscription().then(sub => {
      if (sub && !pushInteracted && remind.isConnected) {
        setPushState(true, `Reminders are on. Your next one arrives ${nextReminderLabel()}.`, 'is-on');
      }
    });
    pushBox.append(pushTitle, pushCopy, remind, pushStatus);
    reminders.appendChild(pushBox);
  } else {
    const unsupported = document.createElement('p');
    unsupported.className = 'hint';
    unsupported.textContent = 'This browser can’t send notifications here. Add to Home Screen to get reminders. You can still download a calendar reminder below.';
    reminders.appendChild(unsupported);
  }

  const calBox = document.createElement('div');
  calBox.className = 'reminder-option reminder-calendar';
  const calTitle = document.createElement('h4');
  calTitle.textContent = 'Calendar file';
  const calCopy = document.createElement('p');
  calCopy.className = 'hint';
  calCopy.textContent = 'Downloads a calendar file (.ics) that you can open in your calendar app. It does not send a browser notification.';
  const calLink = document.createElement('a');
  calLink.className = 'calendar-download';
  calLink.textContent = 'Download calendar reminder (.ics)';
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const end = new Date(tomorrow.getTime() + 15 * 60 * 1000);
  const toStamp = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const uid = `poker-gym-${tomorrow.toISOString().slice(0, 10)}@playpokergym.com`;
  const dtstamp = toStamp(new Date());
  const url = 'https://playpokergym.com/web/?daily=1&ref=ics';
  const body = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Poker Gym//Daily Drill//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${toStamp(tomorrow)}`,
    `DTEND:${toStamp(end)}`,
    'SUMMARY:Poker Gym Daily Drill',
    `DESCRIPTION:${url}`,
    `URL:${url}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  calLink.href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(body);
  calLink.download = 'poker-gym-reminder.ics';
  calLink.onclick = () => {
    window.trackEvent?.('calendar_reminder', { surface: 'recap' });
    analytics.recapTap({ button: 'calendar_reminder', run_id: recapRunId });
  };
  calBox.append(calTitle, calCopy, calLink);
  reminders.appendChild(calBox);
  box.appendChild(reminders);

  if (missed > 0) {
    const handWord = missed === 1 ? 'hand' : 'hands';
    const line = document.createElement('p');
    line.className = 'hint';
    line.textContent = `${missed} missed ${handWord}. Review my mistakes opens your saved notebook. The next Daily Drill unlocks in ${formatDailyCountdown()}.`;
    box.appendChild(line);
  }

  const streak = daily ? bestStreak : sessionStreak(profile);
  if (streak > 0) {
    const streakLine = document.createElement('p');
    streakLine.textContent = `🔥 ${streak}-day streak — play tomorrow to make it ${streak + 1}`;
    box.appendChild(streakLine);
  }

  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent || '') && !window.MSStream;
  if (!standalone) {
    if (isIOS) {
      const installNote = document.createElement('p');
      installNote.className = 'hint';
      installNote.textContent = 'On iPhone, tap Share, then Add to Home Screen.';
      box.appendChild(installNote);
    } else {
      const existing = document.getElementById('btnInstall');
      const installBtn = document.createElement('button');
      installBtn.type = 'button';
      installBtn.className = 'recap-install-btn';
      installBtn.textContent = 'Install app / add to home screen';
      installBtn.hidden = !existing || existing.hidden;
      installBtn.onclick = () => {
        analytics.recapTap({ button: 'install', run_id: recapRunId });
        installBtn.hidden = true;
        if (existing && !existing.hidden) existing.click();
      };
      box.appendChild(installBtn);
      const prevListener = getRecapInstallListener();
      if (prevListener) {
        window.removeEventListener('beforeinstallprompt', prevListener);
      }
      const syncInstall = () => { installBtn.hidden = !existing || existing.hidden; };
      setRecapInstallListener(syncInstall);
      window.addEventListener('beforeinstallprompt', syncInstall, { once: false });
    }
    if (!appInstalledListenerAttached) {
      appInstalledListenerAttached = true;
      window.addEventListener('appinstalled', () => {
        for (const btn of document.querySelectorAll('.recap-install-btn')) btn.hidden = true;
        window.trackEvent?.('a2hs_installed', { display_mode: window.__pgAttribution?.display_mode || 'browser' });
      });
    }
  }

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Close recap';
  dismiss.onclick = () => { box.hidden = true; };
  box.appendChild(dismiss);
  const fb = document.createElement('p');
  fb.className = 'hint';
  fb.innerHTML = 'Feedback? <a href="mailto:meep@mail.grokbot.com?subject=Poker%20Gym%20feedback">Email</a> · <a href="https://github.com/MeepTheTendie/pokergym/issues/1" target="_blank" rel="noopener noreferrer">GitHub</a>';
  box.appendChild(fb);
  const tip = document.createElement('p');
  tip.className = 'hint tip-link';
  tip.innerHTML = TIP_HTML;
  box.appendChild(tip);
  box.hidden = false;
}
