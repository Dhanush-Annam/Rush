import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPath, parseRoute } from '../src/router.ts';

const EVENT_ID = '33333333-3333-3333-3333-333333333333';

test('parseRoute resolves known routes and falls back to events', () => {
  assert.deepEqual(parseRoute('/'), { view: 'events' });
  assert.deepEqual(parseRoute('/tickets'), { view: 'tickets' });
  assert.deepEqual(parseRoute('/tickets/'), { view: 'tickets' });
  assert.deepEqual(parseRoute('/architecture'), { view: 'architecture' });
  assert.deepEqual(parseRoute('/how-it-works'), { view: 'architecture' });
  assert.deepEqual(parseRoute('/chaos'), { view: 'chaos' });
  assert.deepEqual(parseRoute('/ops'), { view: 'ops' });
  assert.deepEqual(parseRoute('/organizer'), { view: 'organizer' });
  assert.deepEqual(parseRoute(`/events/${EVENT_ID}`), { view: 'event-detail', eventId: EVENT_ID });
  assert.deepEqual(parseRoute(`/events/${EVENT_ID}/`), { view: 'event-detail', eventId: EVENT_ID });
  assert.deepEqual(parseRoute(`/events/${EVENT_ID}/book`), { view: 'booking', eventId: EVENT_ID });
  assert.deepEqual(parseRoute('/events/not-a-uuid'), { view: 'events' });
  assert.deepEqual(parseRoute('/events/not-a-uuid/book'), { view: 'events' });
  assert.deepEqual(parseRoute('/unknown/path'), { view: 'events' });
});

test('buildPath constructs canonical deep links', () => {
  assert.equal(buildPath('events'), '/');
  assert.equal(buildPath('event-detail', EVENT_ID), `/events/${EVENT_ID}`);
  assert.equal(buildPath('event-detail', 'bad-id'), '/');
  assert.equal(buildPath('booking', EVENT_ID), `/events/${EVENT_ID}/book`);
  assert.equal(buildPath('booking', 'bad-id'), '/book');
  assert.equal(buildPath('tickets'), '/tickets');
  assert.equal(buildPath('architecture'), '/architecture');
  assert.equal(buildPath('chaos'), '/chaos');
  assert.equal(buildPath('ops'), '/ops');
  assert.equal(buildPath('organizer'), '/organizer');
});
