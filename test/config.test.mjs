import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRelease, shanghaiDateParts, targetDate } from '../src/config.mjs';

test('formats the target day in Asia/Shanghai', () => {
  const now = new Date('2026-10-18T16:30:00.000Z');
  assert.equal(targetDate({ target_date: 'today' }, now), '2026-10-19');
});

test('keeps a fixed target date', () => {
  assert.equal(targetDate({ target_date: '2026-10-26' }), '2026-10-26');
});

test('computes 08:00 Shanghai release as UTC midnight', () => {
  const now = new Date('2026-10-18T18:00:00.000Z');
  const release = nextRelease({ release_time: '08:00:00' }, now);
  assert.equal(release.toISOString(), '2026-10-19T00:00:00.000Z');
  assert.equal(shanghaiDateParts(release).hour, '08');
});
