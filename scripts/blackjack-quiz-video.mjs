// Original, silent, caption-first marketing lesson. No customer/gameplay claims.
// Requires Chromium and ffmpeg. Outputs stay in ignored artifacts/.
import { fileURLToPath } from 'node:url';
import { renderQuizVideo } from './lib/quiz-video.mjs';

export const slides = [
  { seconds: 6, label: 'BLACKJACK • QUICK QUIZ', title: 'Same 16. Different move.', dealer: '6♦', answer: 'HIT OR STAND?', body: 'You have 10♠ + 6♥. Dealer shows 6.\nChoose before the answer appears.' },
  { seconds: 7, label: 'ANSWER 1 / 2', title: 'Against 6: stand.', dealer: '6♦', answer: 'STAND', body: 'Drawing can bust your 16 immediately.\nThe dealer must draw below 17\nand can bust too.' },
  { seconds: 6, label: 'CHANGE ONE CARD', title: 'Now the dealer has 10.', dealer: '10♦', answer: 'HIT OR STAND?', body: 'Your hand is still 10♠ + 6♥.\nWould you make the same move?' },
  { seconds: 8, label: 'ANSWER 2 / 2', title: 'Against 10: hit.', dealer: '10♦', answer: 'HIT', body: 'Standing loses to any dealer 17–21.\nHitting risks a bust, but has a slightly\nbetter average result in this example.\nBoth choices lose on average.' },
  { seconds: 7, label: 'DECISIONS, NOT PREDICTIONS', title: 'A good move can still lose.', answer: 'RULES MATTER', body: 'Fresh six-deck shoe. Dealer stands on\nall 17s. Surrender unavailable.\nExamples checked against Poker Gym’s\nsimulator coach; not a certified chart.' },
  { seconds: 10, label: 'POKER GYM • FREE BROWSER TRAINER', title: 'Try five hands. Review one mistake.', answer: 'playpokergym.com', body: 'No signup. No real-money wagering.\nWhich explanation needs more clarity?\nFeedback link in the description.', footer: 'Learning the best play lowers the house edge;\nit never beats it.\nBuilt by Poker Gym with AI assistance.' },
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await renderQuizVideo({
    slides,
    outDir: 'artifacts/blackjack-quiz',
    videoName: 'poker-gym-blackjack-quiz.mp4',
    description: 'blackjack quiz',
    cards: ['10♠', '6♥'],
  });
}
