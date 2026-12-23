import type {
  EventMetricsSnapshot,
  EventSummary,
  HoldSeatResponse,
  HoldStrategy,
  PaymentWebhookResponse,
  QueueStatusResponse,
  ScenarioType,
  SeatView,
  SimulationResult,
  TicketView,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      message = err.detail || err.title || message;
    } catch {
      // fall through
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  listEvents: () => request<EventSummary[]>('/api/events'),
  listSeats: (eventId: string) => request<SeatView[]>(`/api/events/${eventId}/seats`),
  getMetrics: (eventId: string) => request<EventMetricsSnapshot>(`/api/events/${eventId}/metrics`),

  joinQueue: (eventId: string, userId: string) =>
    request<QueueStatusResponse>(`/api/events/${eventId}/queue/join`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),
  getQueueStatus: (eventId: string, userId: string) =>
    request<QueueStatusResponse>(
      `/api/events/${eventId}/queue/status?userId=${encodeURIComponent(userId)}`,
    ),
  promoteQueue: (eventId: string, count = 20) =>
    request<{ promotedCount: number; remainingWaiting: number }>(
      `/api/events/${eventId}/queue/promote?count=${count}`,
      { method: 'POST' },
    ),

  holdSeat: (
    payload: { eventId: string; seatId: string; userId: string; strategy: HoldStrategy },
    admissionToken?: string | null,
  ) =>
    request<HoldSeatResponse>('/api/reservations/holds', {
      method: 'POST',
      headers: admissionToken ? { 'X-Admission-Token': admissionToken } : undefined,
      body: JSON.stringify(payload),
    }),

  releaseHold: (reservationId: string, userId: string, holdToken: string) =>
    request(`/api/reservations/${reservationId}/release`, {
      method: 'POST',
      body: JSON.stringify({ userId, holdToken }),
    }),

  submitPayment: (
    idempotencyKey: string,
    payload: {
      reservationId: string;
      holdToken: string;
      userId: string;
      providerPaymentId: string;
      succeed: boolean;
      failureReason?: string;
      crashAfterCommit: boolean;
    },
  ) =>
    request<PaymentWebhookResponse>('/api/payments/webhook', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),

  getTickets: (userId: string) =>
    request<TicketView[]>(`/api/tickets?userId=${encodeURIComponent(userId)}`),

  runSimulation: (payload: {
    eventId: string;
    scenario: ScenarioType;
    strategy: HoldStrategy;
    virtualUsers: number;
    paymentFailurePercent: number;
    duplicateWebhookFactor: number;
    resetBeforeRun: boolean;
  }) =>
    request<SimulationResult>('/api/simulations/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetEvent: (eventId: string) =>
    request<{ status: string }>(`/api/simulations/events/${eventId}/reset`, {
      method: 'POST',
    }),
};
