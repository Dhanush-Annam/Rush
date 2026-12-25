import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, formatMoney } from '../src/api.ts';

test('ApiError formats displayMessage with correlation requestId when present', () => {
  const errWithRef = new ApiError(500, 'INTERNAL_ERROR', 'Boom', '12345678-aaaa-bbbb-cccc-000000000000');
  assert.equal(errWithRef.displayMessage, 'Boom (ref: 12345678)');

  const errPlain = new ApiError(409, 'SEAT_UNAVAILABLE', 'Seat is held');
  assert.equal(errPlain.displayMessage, 'Seat is held');
});

test('formatMoney formats INR currency and free events cleanly', () => {
  assert.equal(formatMoney(0), 'Free');
  assert.equal(formatMoney(199900, 'INR'), '₹1,999');
  assert.equal(formatMoney(80000, 'INR'), '₹800');
});
