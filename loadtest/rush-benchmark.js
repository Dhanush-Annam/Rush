import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://host.docker.internal:8080';
const EVENT_ID = __ENV.EVENT_ID || '11111111-1111-1111-1111-111111111111';
const STRATEGY = __ENV.STRATEGY || 'POSTGRES_CONDITIONAL';
const SCENARIO = __ENV.SCENARIO || 'STAMPEDE'; // STAMPEDE | HOT_SEAT
const VUS = Number(__ENV.VUS || 100);
const ITERS = Number(__ENV.ITERS || 1);
const CONFIRM_PAYMENTS = String(__ENV.CONFIRM_PAYMENTS || 'false').toLowerCase() === 'true';
const DUPLICATE_WEBHOOKS = Math.max(1, Number(__ENV.DUPLICATE_WEBHOOKS || 1));
const ADMIN_EMAIL = __ENV.ADMIN_EMAIL || 'organizer@rush.local';
const ADMIN_PASSWORD = __ENV.ADMIN_PASSWORD || 'organizer123';
const SUMMARY_OUT = __ENV.SUMMARY_OUT || '';

const holdAccepted = new Counter('rush_k6_hold_accepted');
const holdConflict = new Counter('rush_k6_hold_conflict');
const holdRateLimited = new Counter('rush_k6_hold_rate_limited');
const holdUnexpectedError = new Counter('rush_k6_hold_unexpected_error');
const holdLatency = new Trend('rush_k6_hold_latency_ms', true);

const confirmAccepted = new Counter('rush_k6_confirm_accepted');
const confirmReplayed = new Counter('rush_k6_confirm_replayed');
const confirmUnexpectedError = new Counter('rush_k6_confirm_unexpected_error');

const startedAt = new Date().toISOString();

export const options = {
  scenarios: {
    spike: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: ITERS,
      maxDuration: __ENV.MAX_DURATION || '30s',
    },
  },
  summaryTrendStats: ['min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    rush_k6_hold_unexpected_error: ['count==0'],
    rush_k6_confirm_unexpected_error: ['count==0'],
  },
};

export function setup() {
  let token = __ENV.ADMIN_TOKEN || '';
  if (!token) {
    const loginRes = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
      { headers: { 'Content-Type': 'application/json' } },
    );
    if (loginRes.status === 200) {
      token = loginRes.json().token || '';
    }
  }

  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  const resetRes = http.post(`${BASE_URL}/api/simulations/events/${EVENT_ID}/reset`, null, {
    headers: authHeaders,
  });
  check(resetRes, { 'event reset 200': (r) => r.status === 200 });

  const seatsRes = http.get(`${BASE_URL}/api/events/${EVENT_ID}/seats`);
  check(seatsRes, { 'seats loaded 200': (r) => r.status === 200 });
  const seats = seatsRes.json();
  if (!Array.isArray(seats) || seats.length === 0) {
    throw new Error(`No seats available for event ${EVENT_ID}`);
  }
  return {
    seatIds: seats.map((s) => s.id),
    runTag: `${Date.now()}`,
  };
}

export default function (data) {
  const seatId =
    SCENARIO === 'HOT_SEAT'
      ? data.seatIds[0]
      : data.seatIds[(__VU - 1) % data.seatIds.length];
  const userId = `k6-${data.runTag}-vu-${__VU}-iter-${__ITER}`;

  const payload = JSON.stringify({
    eventId: EVENT_ID,
    seatId,
    userId,
    strategy: STRATEGY,
  });

  const res = http.post(`${BASE_URL}/api/reservations/holds`, payload, {
    headers: { 'Content-Type': 'application/json' },
    responseCallback: http.expectedStatuses(201, 409),
  });

  holdLatency.add(res.timings.duration);
  if (res.status === 201) {
    holdAccepted.add(1);
  } else if (res.status === 409) {
    holdConflict.add(1);
  } else if (res.status === 429) {
    holdRateLimited.add(1);
  } else {
    holdUnexpectedError.add(1);
  }

  check(res, {
    'expected hold status (201 or 409)': (r) => r.status === 201 || r.status === 409,
  });

  if (CONFIRM_PAYMENTS && res.status === 201) {
    const hold = res.json();
    const idempotencyKey = `k6-pay-${hold.reservationId}`;
    const body = JSON.stringify({
      reservationId: hold.reservationId,
      holdToken: hold.holdToken,
      userId,
      providerPaymentId: idempotencyKey,
      succeed: true,
      crashAfterCommit: false,
    });
    const requests = [];
    for (let i = 0; i < DUPLICATE_WEBHOOKS; i++) {
      requests.push([
        'POST',
        `${BASE_URL}/api/payments/webhook`,
        body,
        {
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
        },
      ]);
    }
    const responses = http.batch(requests);
    for (const payRes of responses) {
      if (payRes.status === 200) {
        if (payRes.json().replayed) {
          confirmReplayed.add(1);
        } else {
          confirmAccepted.add(1);
        }
      } else {
        confirmUnexpectedError.add(1);
      }
    }
  }
}

export function teardown() {
  if (CONFIRM_PAYMENTS) {
    // Allow outbox worker (500ms default poll) to issue tickets before final snapshot.
    for (let i = 0; i < 20; i++) {
      const checkRes = http.get(`${BASE_URL}/api/events/${EVENT_ID}/metrics`);
      if (checkRes.status === 200 && checkRes.json().pendingOutboxEvents === 0) {
        break;
      }
      sleep(0.25);
    }
  }

  const metricsRes = http.get(`${BASE_URL}/api/events/${EVENT_ID}/metrics`);
  if (metricsRes.status === 200) {
    const m = metricsRes.json();
    console.log(
      `[Rush k6 Summary] strategy=${STRATEGY} scenario=${SCENARIO} vus=${VUS} held=${m.heldSeats} booked=${m.bookedSeats} confirmed=${m.confirmedReservations} tickets=${m.ticketsIssued} pendingOutbox=${m.pendingOutboxEvents} oversold=${m.oversoldSeats}`,
    );
    check(metricsRes, {
      'INVARIANT: zero oversold seats': () => m.oversoldSeats === 0,
    });
  }
}

export function handleSummary(data) {
  const metricCount = (name) => data.metrics[name]?.values?.count ?? 0;
  const lat = data.metrics.rush_k6_hold_latency_ms?.values ?? {};
  const summary = {
    runner: 'k6',
    startedAt,
    completedAt: new Date().toISOString(),
    config: {
      eventId: EVENT_ID,
      strategy: STRATEGY,
      scenario: SCENARIO,
      vus: VUS,
      iterationsPerVu: ITERS,
      confirmPayments: CONFIRM_PAYMENTS,
      duplicateWebhooks: CONFIRM_PAYMENTS ? DUPLICATE_WEBHOOKS : 0,
    },
    counts: {
      attempted: metricCount('rush_k6_hold_accepted') + metricCount('rush_k6_hold_conflict') + metricCount('rush_k6_hold_rate_limited') + metricCount('rush_k6_hold_unexpected_error'),
      accepted: metricCount('rush_k6_hold_accepted'),
      rejectedConflict: metricCount('rush_k6_hold_conflict'),
      rateLimited: metricCount('rush_k6_hold_rate_limited'),
      unexpectedErrors: metricCount('rush_k6_hold_unexpected_error'),
      confirmAccepted: metricCount('rush_k6_confirm_accepted'),
      confirmReplayed: metricCount('rush_k6_confirm_replayed'),
      confirmUnexpectedErrors: metricCount('rush_k6_confirm_unexpected_error'),
    },
    latencyMs: {
      min: lat.min ?? null,
      avg: lat.avg ?? null,
      p50: lat.med ?? null,
      p90: lat['p(90)'] ?? null,
      p95: lat['p(95)'] ?? null,
      p99: lat['p(99)'] ?? null,
      max: lat.max ?? null,
    },
    httpReqRate: data.metrics.http_reqs?.values?.rate ?? null,
    checksPassed: data.metrics.checks?.values?.passes ?? 0,
    checksFailed: data.metrics.checks?.values?.fails ?? 0,
  };
  const out = { stdout: `${JSON.stringify(summary, null, 2)}\n` };
  if (SUMMARY_OUT) {
    out[SUMMARY_OUT] = JSON.stringify(summary, null, 2);
  }
  return out;
}
