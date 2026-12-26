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

export type AppView =
  | 'events'
  | 'event-detail'
  | 'booking'
  | 'tickets'
  | 'architecture'
  | 'chaos'
  | 'ops'
  | 'organizer';

export interface UserView {
  id: string;
  email: string;
  displayName: string;
  role: 'USER' | 'ADMIN';
}

export interface AuthResponse {
  token: string;
  user: UserView;
}

export interface EventSummary {
  id: string;
  slug: string;
  name: string;
  venue: string;
  category: string;
  description: string;
  organizer: string;
  status: 'DRAFT' | 'SCHEDULED' | 'LIVE' | 'SOLD_OUT' | 'ENDED';
  currency: string;
  startsAt: string;
  saleStartsAt: string;
  totalSeats: number;
  availableSeats: number;
  heldSeats: number;
  bookedSeats: number;
  maxSeatsPerUser: number;
  minPriceCents: number;
  maxPriceCents: number;
}

export interface CreateEventRequest {
  name: string;
  venue: string;
  category: string;
  description: string;
  organizer: string;
  rows: number;
  cols: number;
  maxSeatsPerUser: number;
  vipPriceCents: number;
  goldPriceCents: number;
  silverPriceCents: number;
  status: string;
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

export interface DemoCheckoutResponse extends PaymentWebhookResponse {
  simulated: boolean;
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

export interface OutboxEventView {
  id: number;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  status: 'PENDING' | 'PUBLISHED' | 'FAILED';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  payload: string;
  createdAt: string;
  publishedAt: string | null;
}

export interface PaymentLedgerView {
  id: string;
  reservationId: string;
  eventId: string;
  seatCode: string;
  userId: string;
  providerPaymentId: string;
  amountCents: number;
  status: 'SUCCEEDED' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED';
  failureReason: string | null;
  createdAt: string;
}

export interface IdempotencyLedgerView {
  scope: string;
  idempotencyKey: string;
  requestHashPrefix: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  responseStatus: number | null;
  createdAt: string;
}

export interface ReservationLedgerView {
  id: string;
  eventId: string;
  seatCode: string;
  userId: string;
  status: string;
  priceCents: number;
  strategy: string;
  expiresAt: string;
  confirmedAt: string | null;
  releasedAt: string | null;
  createdAt: string;
}

export interface AuditLogView {
  id: number;
  actorId: string | null;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: string;
  createdAt: string;
}

export interface PlatformOverview {
  totalEvents: number;
  liveEvents: number;
  totalSeats: number;
  availableSeats: number;
  confirmedReservations: number;
  ticketsIssued: number;
  oversoldSeats: number;
  idempotencyEntries: number;
  simulationRuns: number;
  peakRps: number | null;
  bestHotSeatP95Ms: number | null;
  totalDuplicateReplays: number;
  totalCrashesRecovered: number;
  holdTtlSeconds: number;
  virtualThreadsEnabled: boolean;
  chaosEnabled: boolean;
  demoUsersSeeded: boolean;
  enforceAuth: boolean;
  admissionEnforced: boolean;
  webhookSignatureEnforced: boolean;
  demoCheckoutEnabled: boolean;
  computedAt: string;
}

export interface SystemHealthSnapshot {
  postgresVersion: string;
  redisUp: boolean;
  redisPingMs: number;
  hikariActive: number;
  hikariIdle: number;
  hikariPending: number;
  hikariMax: number;
  heapUsedMb: number;
  heapMaxMb: number;
  totalReservations: number;
  totalPayments: number;
  totalTickets: number;
  pendingOutbox: number;
  failedOutbox: number;
  idempotencyEntries: number;
  javaVersion: string;
  virtualThreadsEnabled: boolean;
  timestamp: string;
}
