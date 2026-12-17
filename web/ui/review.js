// Mistake notebook / spaced-recall review screen rendering.
import { GYMS } from '../../src/rpg/gyms.js';
import { ACTION_LABEL } from '../../src/coach/blackjack.js';
import {
  markMistakeReviewed, validMistakeQuiz, answerMistakeQuiz, mistakeReviewQueue, localDayKey,
} from '../../src/rpg/state.js';

let reviewQueue = [];
let reviewPos = 0;

export function mistakeTitle(entry) {
  return `${GYMS.find(g => g.game === entry.game)?.name ?? entry.game}: ${entry.situation}`;
}

export function renderReviewCard(ctx) {
  const { el, getProfile } = ctx;
  const profile = getProfile();
  const button = el('btnReview');
  if (!button || !profile) return;
  const due = mistakeReviewQueue(profile, localDayKey()).filter(row => row.due).length;
  button.textContent = due ? `Review ${due} mistake${due === 1 ? '' : 's'}` : 'All caught up';
  button.classList.toggle('primary', due > 0);
  button.disabled = !(profile.mistakes?.length);
}

export function openReview(ctx) {
  const { getProfile, show } = ctx;
  reviewQueue = mistakeReviewQueue(getProfile(), localDayKey()).filter(row => row.due);
  reviewPos = 0;
  renderReview(ctx);
  show('scr-review');
}

export function renderReview(ctx) {
  const { el, getProfile } = ctx;
  const profile = getProfile();
  const summary = el('reviewSummary');
  const card = el('reviewCard');
  card.replaceChildren();
  const queue = mistakeReviewQueue(profile, localDayKey());
  const due = queue.filter(row => row.due).length;
  const mastered = queue.filter(row => row.mastered).length;
  summary.textContent = due
    ? `${due} scored review${due === 1 ? '' : 's'} due. Recall the better play before revealing it. Correct reviews add a small decision-score bonus, but no XP.${mastered ? ` ${mastered} mastered.` : ''}`
    : `All caught up. A new missed decision is due the same day. Correct retries bring it back after 2, 4, 8, then 16 days.${mastered ? ` ${mastered} mastered.` : ''}`;
  if (reviewPos < reviewQueue.length) {
    renderReviewEntry(ctx, card, reviewQueue[reviewPos], true);
  } else if (profile.mistakes?.length) {
    const done = document.createElement('p');
    done.className = 'hint';
    done.textContent = 'All caught up for today. Scored retries return on their scheduled day; self-review entries are listed below.';
    card.append(done);
  } else {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'No saved mistakes yet. Missed decisions will appear here, due the same day.';
    card.append(empty);
  }
  for (const row of queue.filter(r => !r.scored)) {
    renderReviewEntry(ctx, card, row, false);
  }
}

export function renderReviewEntry(ctx, container, row, scoredDue) {
  const { getProfile, setProfile, save } = ctx;
  const entry = row.entry;
  const hasQuiz = validMistakeQuiz(entry.quiz, entry.game);
  const block = document.createElement('div');
  block.className = 'review-entry';
  const heading = document.createElement('h3');
  heading.textContent = mistakeTitle(entry);
  block.append(heading);

  const status = document.createElement('p');
  status.className = 'hint';
  if (entry.mastered) status.textContent = 'Mastered · answered correctly at the final step.';
  else if (scoredDue && hasQuiz) status.textContent = 'Due now · recall the better play before revealing it.';
  else if (hasQuiz) status.textContent = `Next due ${entry.due ?? 'later'} · early practice does not change the schedule.`;
  else status.textContent = 'Self review · no scored answer key.';
  block.append(status);

  const play = document.createElement('p');
  play.textContent = `Your play: ${entry.chosen}`;
  block.append(play);

  const answer = document.createElement('p');
  answer.className = 'mistake-answer';
  answer.textContent = `Coach: ${entry.correction}`;
  answer.hidden = true;
  const reviewed = document.createElement('button');
  reviewed.type = 'button';
  reviewed.textContent = 'Mark self-reviewed';
  reviewed.hidden = true;
  reviewed.onclick = () => {
    setProfile(markMistakeReviewed(getProfile(), row.index));
    save();
    reviewed.disabled = true;
    reviewed.textContent = 'Self-reviewed';
    renderReviewCard(ctx);
  };

  if (hasQuiz && scoredDue) {
    const bestFive = entry.game === 'holdem';
    let holdPattern = bestFive ? '0000000' : '00000';
    let answered = false;
    const choices = document.createElement('div');
    choices.className = 'mistake-choices';
    const result = document.createElement('p');
    result.setAttribute('aria-live', 'polite');
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'primary';
    next.textContent = 'Next review';
    next.hidden = true;
    next.onclick = () => { reviewPos += 1; renderReview(ctx); renderReviewCard(ctx); };
    const submit = (action) => {
      if (answered) return;
      answered = true;
      const correct = entry.quiz.optimal.includes(action);
      const updatedProfile = answerMistakeQuiz(getProfile(), row.index, action, localDayKey());
      setProfile(updatedProfile);
      save();
      const updated = updatedProfile.mistakes[row.index];
      for (const child of choices.children) child.disabled = true;
      answer.hidden = false;
      reviewed.hidden = false;
      result.textContent = correct
        ? (updated.mastered ? 'Correct · mastered. This one leaves the due queue.'
          : `Correct · moved to step ${updated.box} · next review ${updated.due}. +5 decision score.`)
        : 'Missed · back to the first step · due tomorrow.';
      next.hidden = false;
    };
    if (['videopoker', 'holdem'].includes(entry.game)) {
      entry.situation.split(/\s+/).slice(0, bestFive ? 7 : 5).forEach((label, position) => {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.textContent = `${position + 1}: ${label}`;
        toggle.setAttribute('aria-pressed', 'false');
        toggle.dataset.retryCard = position;
        toggle.onclick = () => {
          if (answered) return;
          const pattern = holdPattern.split('');
          pattern[position] = pattern[position] === '1' ? '0' : '1';
          holdPattern = pattern.join('');
          toggle.setAttribute('aria-pressed', pattern[position] === '1' ? 'true' : 'false');
          toggle.textContent = `${position + 1}: ${label}${pattern[position] === '1' ? (bestFive ? ' · Picked' : ' · Held') : ''}`;
        };
        choices.append(toggle);
      });
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'primary';
      check.textContent = bestFive ? 'Check best five' : 'Check hold';
      check.dataset.retryAction = bestFive ? 'bestfive' : 'hold';
      check.onclick = () => {
        if (bestFive && [...holdPattern].filter(bit => bit === '1').length !== 5) {
          result.textContent = 'Select exactly five cards.';
          return;
        }
        submit(holdPattern);
      };
      choices.append(check);
    } else {
      for (const action of entry.quiz.choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = ACTION_LABEL[action] ?? action;
        button.dataset.retryAction = action;
        button.onclick = () => submit(action);
        choices.append(button);
      }
    }
    const revealAnswer = document.createElement('button');
    revealAnswer.type = 'button';
    revealAnswer.textContent = 'Reveal answer';
    revealAnswer.onclick = () => {
      if (answered) return;
      answered = true;
      for (const child of choices.children) child.disabled = true;
      answer.hidden = false;
      reviewed.hidden = false;
      result.textContent = 'Answer revealed · no score for this review.';
      next.hidden = false;
    };
    block.append(choices, revealAnswer, result, answer, reviewed, next);
  } else {
    const revealAnswer = document.createElement('button');
    revealAnswer.type = 'button';
    revealAnswer.textContent = 'Reveal answer';
    revealAnswer.onclick = () => { answer.hidden = false; reviewed.hidden = false; };
    block.append(revealAnswer, answer, reviewed);
  }
  container.append(block);
}
