import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentQuotaUsage, jobSuccessRate } from './status.js';

const now = new Date('2026-08-02T12:00:00Z');

test('quota counters expire independently in UTC', () => {
  const quota = {
    last_reset: '2026-08-02',
    last_updated: '2026-08-02T11:59:30Z',
    calls_today: 12,
    calls_this_min: 3,
  };
  assert.deepEqual(currentQuotaUsage(quota, now), { daily: 12, minute: 3 });
  assert.deepEqual(currentQuotaUsage({ ...quota, last_updated: '2026-08-02T11:59:00Z' }, now), { daily: 12, minute: 0 });
  assert.deepEqual(currentQuotaUsage({ ...quota, last_reset: '2026-08-01', last_updated: '2026-08-01T23:59:30Z' }, now), { daily: 0, minute: 0 });
});

test('success rate excludes incomplete and failed runs and handles missing history', () => {
  assert.equal(jobSuccessRate([]), null);
  assert.equal(jobSuccessRate([{ status: 'ok' }, { status: 'partial' }, { status: 'error' }]), 33);
  assert.equal(jobSuccessRate([{ status: 'partial' }]), 0);
});
