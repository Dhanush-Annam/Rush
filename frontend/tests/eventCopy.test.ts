import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatEventCategoryLabel,
  formatEventStatusLabel,
  formatSeatCapRule,
  getConsumerEventDescription,
  getDateLockupParts,
  isKnownDemoFixture,
} from '../src/eventCopy.ts';

test('getConsumerEventDescription replaces known synthetic fixture copy without jargon', () => {
  const copy = getConsumerEventDescription({
    slug: 'city-lights-live',
    description: 'Strict per-user hold cap and virtual waiting room active during drops.',
  });
  assert.doesNotMatch(copy, /strict per-user hold cap|seat fencing|stampede|chaos/i);
  assert.equal(isKnownDemoFixture('city-lights-live'), true);

  const arena = getConsumerEventDescription({
    slug: 'rush-arena-100',
    description: 'High-contention 100-seat arena layout calibrated for 1,000-VU stampede.',
  });
  assert.doesNotMatch(arena, /1,000-VU|stampede|hot-seat|chaos/i);
  assert.match(arena, /demo fixture|sold out/i);
});

test('getConsumerEventDescription preserves organizer/user-created event copy verbatim', () => {
  const custom = 'Acoustic evening with local artists — doors open at 6 PM.';
  assert.equal(
    getConsumerEventDescription({ slug: 'custom-community-show', description: custom }),
    custom,
  );
  assert.equal(isKnownDemoFixture('custom-community-show'), false);
});

test('status, category, and seat-cap labels read naturally for consumers', () => {
  assert.equal(formatEventStatusLabel('LIVE'), 'On sale');
  assert.equal(formatEventStatusLabel('SCHEDULED'), 'Upcoming');
  assert.equal(formatEventStatusLabel('SOLD_OUT'), 'Sold out');
  assert.equal(formatEventCategoryLabel('ALL'), 'All');
  assert.equal(formatEventCategoryLabel('FESTIVAL'), 'Festival');
  assert.equal(formatSeatCapRule(1), '1 seat per checkout · up to 1 seat per account');
  assert.equal(formatSeatCapRule(4), '1 seat per checkout · up to 4 seats per account');
});

test('getDateLockupParts parses valid dates and degrades safely on invalid strings', () => {
  const valid = getDateLockupParts('2027-02-06T08:49:00Z');
  assert.equal(valid.day, '06');
  assert.equal(valid.month, 'Feb');
  assert.equal(valid.year, '2027');
  assert.ok(valid.weekday.length > 0);

  const invalid = getDateLockupParts('not-a-date');
  assert.equal(invalid.day, '--');
  assert.equal(invalid.month, '');
});
