import assert from 'node:assert/strict';
import test from 'node:test';
import { readCookieValue, shouldAttachCsrfHeader } from '../src/api.ts';
import {
  SSE_RECONNECT_MAX_ATTEMPTS,
  SSE_RECONNECT_MAX_MS,
  nextSseReconnectDelayMs,
  shouldReconnectSse,
} from '../src/sse.ts';

test('nextSseReconnectDelayMs grows exponentially with bounded cap and jitter', () => {
  const low0 = nextSseReconnectDelayMs(0, () => 0);
  const high0 = nextSseReconnectDelayMs(0, () => 1);
  assert.equal(low0, 750);
  assert.equal(high0, 1250);

  const mid = nextSseReconnectDelayMs(3, () => 0.5);
  assert.equal(mid, 8000);

  const capped = nextSseReconnectDelayMs(20, () => 1);
  assert.equal(capped, SSE_RECONNECT_MAX_MS);
});

test('shouldReconnectSse pauses when hidden and stops after max attempts', () => {
  assert.equal(shouldReconnectSse(0, false), true);
  assert.equal(shouldReconnectSse(0, true), false);
  assert.equal(shouldReconnectSse(SSE_RECONNECT_MAX_ATTEMPTS - 1, false), true);
  assert.equal(shouldReconnectSse(SSE_RECONNECT_MAX_ATTEMPTS, false), false);
});

test('readCookieValue and shouldAttachCsrfHeader handle CSRF cookie extraction safely', () => {
  assert.equal(readCookieValue('a=1; rush_csrf=abc%20123; b=2', 'rush_csrf'), 'abc 123');
  assert.equal(readCookieValue('a=1; other=2', 'rush_csrf'), null);
  assert.equal(readCookieValue('', 'rush_csrf'), null);

  assert.equal(shouldAttachCsrfHeader('GET'), false);
  assert.equal(shouldAttachCsrfHeader('HEAD'), false);
  assert.equal(shouldAttachCsrfHeader('POST'), true);
  assert.equal(shouldAttachCsrfHeader('patch'), true);
  assert.equal(shouldAttachCsrfHeader('DELETE'), true);
});
