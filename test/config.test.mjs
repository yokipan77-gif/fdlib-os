import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRelease, shanghaiDateParts, targetDate } from '../src/config.mjs';
import { AreaFullError, parseAvailability } from '../src/availability.mjs';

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

test('reads free and total seat counts from an area card', () => {
  assert.deepEqual(parseAvailability('研习空间(203) 空余：0 总数：46'), {
    free: 0,
    total: 46,
  });
});

test('reads counts from the list-mode room card', () => {
  assert.deepEqual(parseAvailability('座 位 46 空闲 0'), {
    free: 0,
    total: 46,
  });
});

test('formats a full-area exit message', () => {
  const error = new AreaFullError('研习空间(203)', 0, 46);
  assert.equal(error.nonRetryable, true);
  assert.match(error.message, /已满.*空闲 0 \/ 总数 46.*程序退出/);
});
