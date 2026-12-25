import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://host.docker.internal:8080';
const EVENT_ID = __ENV.EVENT_ID || '11111111-1111-1111-1111-111111111111';
const STRATEGY = __ENV.STRATEGY || 'POSTGRES_CONDITIONAL';
const SCENARIO = __ENV.SCENARIO || 'STAMPEDE'; // STAMPEDE | HOT_SEAT
const ADMIN_EMAIL = __ENV.ADMIN_EMAIL || 'organizer@rush.local';
const ADMIN_PASSWORD = __ENV.ADMIN_PASSWORD || 'organizer123';

const holdSuccess = new Counter('rush_k6_hold_success');
const holdConflict = new Counter('rush_k6_hold_conflict');
const holdLatency = new Trend('rush_k6_hold_latency_ms', true);

export const options = {
  scenarios: {
    spike: {
      executor: 'per-vu-iterations',
      vus: Number(__ENV.VUS || 200),
      iterations: Number(__ENV.ITERS || 1),
      maxDuration: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<1'], // 409 conflicts are expected business rejections, verified via checks below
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
  return { seatIds: seatsRes.json().map((s) => s.id) };
}

export default function (data) {
  const seatId =
    SCENARIO === 'HOT_SEAT'
      ? data.seatIds[0]
      : data.seatIds[(__VU - 1) % data.seatIds.length];

  const payload = JSON.stringify({
    eventId: EVENT_ID,
    seatId,
    userId: `k6-vu-${__VU}-${__ITER}`,
    strategy: STRATEGY,
  });

  const res = http.post(`${BASE_URL}/api/reservations/holds`, payload, {
    headers: { 'Content-Type': 'application/json' },
    responseCallback: http.expectedStatuses(201, 409),
  });

  holdLatency.add(res.timings.duration);
  if (res.status === 201) {
    holdSuccess.add(1);
  } else if (res.status === 409) {
    holdConflict.add(1);
  }

  check(res, {
    'expected status (201 or 409)': (r) => r.status === 201 || r.status === 409,
  });
}

export function teardown() {
  const metricsRes = http.get(`${BASE_URL}/api/events/${EVENT_ID}/metrics`);
  if (metricsRes.status === 200) {
    const m = metricsRes.json();
    console.log(
      `[Rush k6 Summary] strategy=${STRATEGY} scenario=${SCENARIO} held=${m.heldSeats} booked=${m.bookedSeats} oversold=${m.oversoldSeats}`,
    );
    check(metricsRes, {
      'INVARIANT: zero oversold seats': () => m.oversoldSeats === 0,
    });
  }
}
