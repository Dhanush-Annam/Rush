import type {
  AuthResponse,
  CreateEventRequest,
  EventMetricsSnapshot,
  EventSummary,
  HoldSeatResponse,
  HoldStrategy,
  IdempotencyLedgerView,
  OutboxEventView,
  PaymentLedgerView,
  PaymentWebhookResponse,
  QueueStatusResponse,
  ReservationLedgerView,
  ScenarioType,
  SeatView,
  SimulationResult,
  SystemHealthSnapshot,
  TicketView,
  UserView,
} from './types';

const TOKEN_STORAGE_KEY = 'rush_auth_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) ?? {}),
  };
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(url, { ...init, headers });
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

export function formatMoney(cents: number, currency = 'INR'): string {
  if (cents === 0) return 'Free';
  const amount = cents / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDateShort(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatTimeShort(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const api = {
  // Auth
  register: (payload: { email: string; displayName: string; password: string }) =>
    request<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  me: () => request<UserView>('/api/auth/me'),

  // Events
  listEvents: () => request<EventSummary[]>('/api/events'),
  createEvent: (payload: CreateEventRequest) =>
    request<EventSummary>('/api/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEventStatus: (eventId: string, status: string) =>
    request<EventSummary>(`/api/events/${eventId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  listSeats: (eventId: string) => request<SeatView[]>(`/api/events/${eventId}/seats`),
  getMetrics: (eventId: string) => request<EventMetricsSnapshot>(`/api/events/${eventId}/metrics`),

  // Queue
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

  // Reservations & Payments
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

  // Tickets
  getTickets: (userId: string) =>
    request<TicketView[]>(`/api/tickets?userId=${encodeURIComponent(userId)}`),

  // Chaos Lab / Simulations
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
  listSimulationHistory: (limit = 30) =>
    request<SimulationResult[]>(`/api/simulations/history?limit=${limit}`),
  resetEvent: (eventId: string) =>
    request<{ status: string }>(`/api/simulations/events/${eventId}/reset`, {
      method: 'POST',
    }),

  // Ops & Ledger
  listOutbox: (status = 'ALL', limit = 60) =>
    request<OutboxEventView[]>(`/api/ops/outbox?status=${status}&limit=${limit}`),
  replayOutbox: (id: number) =>
    request<{ replayedId: number; drained: number }>(`/api/ops/outbox/${id}/replay`, {
      method: 'POST',
    }),
  drainOutbox: () =>
    request<{ drained: number }>('/api/ops/outbox/drain', { method: 'POST' }),
  listPayments: (eventId?: string, limit = 60) =>
    request<PaymentLedgerView[]>(
      `/api/ops/payments?limit=${limit}${eventId ? `&eventId=${eventId}` : ''}`,
    ),
  listIdempotency: (limit = 60) =>
    request<IdempotencyLedgerView[]>(`/api/ops/idempotency?limit=${limit}`),
  listReservations: (status = 'ALL', limit = 120) =>
    request<ReservationLedgerView[]>(`/api/ops/reservations?status=${status}&limit=${limit}`),
  systemHealth: () => request<SystemHealthSnapshot>('/api/ops/system'),
};
