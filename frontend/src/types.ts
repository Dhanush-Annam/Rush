export type HoldStrategy =
  | 'POSTGRES_CONDITIONAL'
  | 'POSTGRES_PESSIMISTIC'
  | 'REDIS_GATE_POSTGRES';

export type ScenarioType =
  | 'STAMPEDE_ALL_SEATS'
  | 'HOT_SEAT_CONTENTION'
  | 'PAYMENT_FAILURES'
  | 'DUPLICATE_WEBHOOKS'
  | 'CRASH_AFTER_COMMIT';

export interface EventSummary {
  id: string;
  slug: string;
  name: string;
  venue: string;
  category: string;
  startsAt: string;
  saleStartsAt: string;
  totalSeats: number;
  availableSeats: number;
  heldSeats: number;
  bookedSeats: number;
  maxSeatsPerUser: number;
}

export interface SeatView {
  id: string;
  seatCode: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  priceCents: number;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED';
  heldUntil: string | null;
  version: number;
}

export interface EventMetricsSnapshot {
  eventId: string;
  totalSeats: number;
  availableSeats: number;
  heldSeats: number;
  bookedSeats: number;
  confirmedReservations: number;
  expiredReservations: number;
  refundRequiredReservations: number;
  ticketsIssued: number;
  pendingOutboxEvents: number;
  oversoldSeats: number;
}

export interface QueueStatusResponse {
  eventId: string;
  userId: string;
  status: 'WAITING' | 'ADMITTED' | 'NOT_JOINED';
  position: number | null;
  queueSize: number;
  admittedCount: number;
  estimatedWaitSeconds: number;
  admissionToken: string | null;
  tokenExpiresAt: string | null;
}

export interface HoldSeatResponse {
  reservationId: string;
  eventId: string;
  seatId: string;
  seatCode: string;
  userId: string;
  holdToken: string;
  status: string;
  priceCents: number;
  strategy: string;
  expiresAt: string;
}

export interface PaymentWebhookResponse {
  paymentId: string;
  reservationId: string;
  providerPaymentId: string;
  paymentStatus: string;
  reservationStatus: string;
  replayed: boolean;
  processedAt: string;
}

export interface TicketView {
  id: string;
  ticketCode: string;
  reservationId: string;
  eventId: string;
  eventName: string;
  seatId: string;
  seatCode: string;
  userId: string;
  issuedAt: string;
}

export interface SimulationResult {
  runId: string;
  eventId: string;
  scenario: ScenarioType;
  strategy: HoldStrategy;
  virtualUsers: number;
  totalRequests: number;
  successfulHolds: number;
  rejectedHolds: number;
  confirmedBookings: number;
  failedPayments: number;
  refundRequiredPayments: number;
  duplicateReplays: number;
  simulatedCrashesRecovered: number;
  ticketsIssued: number;
  oversoldSeats: number;
  durationMs: number;
  requestsPerSecond: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  notes: string[];
  completedAt: string;
}
