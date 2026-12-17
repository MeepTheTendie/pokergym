import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfile, defaultDaily, DAILY_HISTORY_CAP, beginSession, scoreSession, recordMistake, applyResult } from '../src/rpg/state.js';
import { readBackup, writeBackup } from '../src/rpg/backup.js';

test('backups round-trip legacy profiles, practice, active sessions and notebooks', () => {
  let p = createProfile('scholar');
  assert.deepEqual(readBackup(writeBackup(p)), p);
  p = beginSession(p, 'pokergym');
  p = applyResult(p, { optimal: false, game: 'videopoker' }).profile;
  p = scoreSession(p, false);
  p = recordMistake(p, { game: 'videopoker', situation: 'J pair', chosen: 'Discard', correction: 'Hold pair' });
  assert.deepEqual(readBackup(writeBackup(p)), p);
  for (let i = 0; i < 4; i++) p = scoreSession(p, true);
  assert.deepEqual(readBackup(writeBackup(p)), p);
});
test('malformed external saves are rejected before changing local progress', () => {
  const p = createProfile('scholar');
  for (const patch of [{ stats: null }, { xp: -1 }, { score: -1 }, { streak: -1 }, { bestStreak: -1 }, { streak: 2, bestStreak: 1 }, { badges: ['missing'] }, { lessonsDone: null }, { mistakes: [null] }, { sessions: [{}] }, { activeSession: { gymId: 'missing' } }, { practice: { bad: {} } }, { practice: { videopoker: { played: 2, optimal: 1, recent: 'x' } } }, { practice: { videopoker: { played: 2, optimal: 1, recent: [1, 0] } } }, { practice: { videopoker: { played: 21, optimal: 1, recent: Array(21).fill(true) } } }, { handsOptimal: 99 }, { version: 99 }]) {
    assert.throws(() => readBackup(JSON.stringify({ ...p, ...patch })));
  }
  for (const raw of ['oops', 'null', 'x'.repeat(100001)]) assert.throws(() => readBackup(raw));
});

test('a version 1 backup is migrated and accepted instead of rejected', () => {
  const v1 = JSON.stringify({
    version: 1, name: 'RED', classId: 'scholar', xp: 500, chips: 900,
    badges: [], stats: { focus: 4, nerve: 1, read: 1 }, gym: 'pokergym',
    handsPlayed: 10, handsOptimal: 8, lessonsDone: ['videopoker'],
  });
  const migrated = readBackup(v1);
  assert.equal(migrated.score, 80);
  assert.equal(migrated.streak, 0);
  assert.equal(migrated.bestStreak, 0);
  assert.equal(migrated.xp, 500);
});

test('a daily round that claims a finished score is rejected as a backup', () => {
  const p = createProfile('scholar');
  p.daily = { ...p.daily, progress: { key: '2026-01-01', index: 5, results: [true, true, true, true, true] } };
  assert.throws(() => writeBackup(p), /Invalid backup/);
});

test('fresh daily state and external backup cap follow the same definitions', () => {
  const profile = createProfile('scholar');
  assert.deepEqual(profile.daily, defaultDaily());
  const row = { key: '2026-01-01', results: [true, false, true, false, true] };
  profile.daily.history = Array.from({ length: DAILY_HISTORY_CAP }, () => ({
    ...row,
    results: [...row.results],
  }));
  assert.equal(readBackup(writeBackup(profile)).daily.history.length, DAILY_HISTORY_CAP);
  profile.daily.history.push({ ...row });
  assert.throws(() => writeBackup(profile), /Invalid backup/);
});

test('prototype-chain keys, corrupt daily fields, duplicates, invalid dates, and blank mistakes are rejected or sanitized', async () => {
  const { createProfile, deserialize, sanitizeProfile } = await import('../src/rpg/state.js');
  const { readBackup, writeBackup } = await import('../src/rpg/backup.js');

  const protoPoison = { ...createProfile('scholar'), classId: 'toString', gym: 'constructor', badges: ['valueOf'] };
  assert.equal(deserialize(JSON.stringify(protoPoison)), null);
  assert.throws(() => readBackup(JSON.stringify(protoPoison)), /Invalid backup/);
  assert.equal(sanitizeProfile(protoPoison), null);

  // sanitizeProfile must always produce a daily object that writeBackup accepts.
  const corruptDaily = {
    ...createProfile('scholar'),
    daily: { lastKey: 'not-a-date', streak: 5, best: 2, restKey: '2026-02-30', history: [{ bad: true }, 'nope'] },
  };
  const clean = sanitizeProfile(corruptDaily);
  assert.equal(clean.daily.lastKey, null);
  assert.equal(clean.daily.restKey, null);
  assert.equal(clean.daily.best, 5);
  assert.deepEqual(clean.daily.history, []);
  assert.doesNotThrow(() => writeBackup(clean));

  // Duplicate badges/lessons, blank mistakes, invalid calendar dates, bad lifetime exp rejected.
  const base = createProfile('scholar');
  assert.throws(() => readBackup(JSON.stringify({ ...base, badges: ['pokergym', 'pokergym'] })), /Invalid backup/);
  assert.throws(() => readBackup(JSON.stringify({ ...base, lessonsDone: ['blackjack', 'blackjack'] })), /Invalid backup/);
  assert.throws(() => readBackup(JSON.stringify({ ...base, mistakes: [{ game: 'blackjack', situation: '   ', chosen: 'hit', correction: 'stand' }] })), /Invalid backup/);
  assert.throws(() => readBackup(JSON.stringify({ ...base, daily: { ...base.daily, lastKey: '2026-02-30' } })), /Invalid backup/);
  assert.throws(() => readBackup(JSON.stringify({ ...base, pro: { tier: 'lifetime', exp: 999 } })), /Invalid backup/);

  // Malformed completedAt / startedAt strings must be rejected by readBackup and dropped by sanitizeProfile.
  assert.throws(() => readBackup(JSON.stringify({
    ...base,
    sessions: [{ gymId: 'pokergym', played: 5, optimal: 3, startedAt: '2026-01-01T00:00:00Z', completedAt: 'not-a-date' }],
  })), /Invalid backup/);
  const partialSessionProfile = {
    ...base,
    sessions: [{ gymId: 'pokergym', played: 2, optimal: 1, startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z' }],
  };
  const sanitizedPartial = sanitizeProfile(partialSessionProfile);
  assert.deepEqual(sanitizedPartial.sessions, []);
  assert.doesNotThrow(() => writeBackup(sanitizedPartial));
});
