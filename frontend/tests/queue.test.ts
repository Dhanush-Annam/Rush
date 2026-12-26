import assert from 'node:assert/strict';
import test from 'node:test';
import {
  QUEUE_POLL_MAX_ATTEMPTS,
  QUEUE_POLL_MAX_MS,
  canUseFaultControls,
  nextQueuePollDelayMs,
  requiresWaitingRoomAdmission,
  shouldContinueQueuePolling,
} from '../src/queue.ts';

test('nextQueuePollDelayMs grows monotonically and caps at QUEUE_POLL_MAX_MS', () => {
  const d0 = nextQueuePollDelayMs(0);
  const d2 = nextQueuePollDelayMs(2);
  const d20 = nextQueuePollDelayMs(20);
  assert.ok(d2 > d0);
  assert.equal(d20, QUEUE_POLL_MAX_MS);
});

test('shouldContinueQueuePolling stops on admission, auth failure, or max attempts', () => {
  assert.equal(shouldContinueQueuePolling('WAITING', 0, false), true);
  assert.equal(shouldContinueQueuePolling('ADMITTED', 0, false), false);
  assert.equal(shouldContinueQueuePolling('NOT_JOINED', 0, false), false);
  assert.equal(shouldContinueQueuePolling('WAITING', 0, true), false);
  assert.equal(shouldContinueQueuePolling('WAITING', QUEUE_POLL_MAX_ATTEMPTS, false), false);
});

test('canUseFaultControls is disabled whenever webhook signatures are enforced or chaos is off', () => {
  assert.equal(canUseFaultControls(true, false), true);
  assert.equal(canUseFaultControls(true, true), false);
  assert.equal(canUseFaultControls(false, false), false);
  assert.equal(canUseFaultControls(false, true), false);
});

test('requiresWaitingRoomAdmission enforces admission unless explicitly ADMITTED', () => {
  assert.equal(requiresWaitingRoomAdmission(true, undefined), true);
  assert.equal(requiresWaitingRoomAdmission(true, 'WAITING'), true);
  assert.equal(requiresWaitingRoomAdmission(true, 'NOT_JOINED'), true);
  assert.equal(requiresWaitingRoomAdmission(true, 'ADMITTED'), false);
  assert.equal(requiresWaitingRoomAdmission(false, 'NOT_JOINED'), false);
});
