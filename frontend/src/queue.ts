export const QUEUE_POLL_BASE_MS = 1500;
export const QUEUE_POLL_MAX_MS = 5000;
export const QUEUE_POLL_MAX_ATTEMPTS = 40;

/**
 * Bounded exponential backoff for waiting-room status polling.
 * Keeps UI responsive even if an SSE frame is dropped while preventing unbounded retries.
 */
export function nextQueuePollDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const scaled = QUEUE_POLL_BASE_MS * Math.pow(1.35, Math.min(safeAttempt, 8));
  return Math.min(QUEUE_POLL_MAX_MS, Math.round(scaled));
}

export function shouldContinueQueuePolling(
  status: 'WAITING' | 'ADMITTED' | 'NOT_JOINED' | undefined,
  attempt: number,
  terminalAuthError: boolean,
): boolean {
  if (terminalAuthError) return false;
  if (status !== 'WAITING') return false;
  return attempt < QUEUE_POLL_MAX_ATTEMPTS;
}

/**
 * Only expose direct fault-injection controls (crash-after-commit / raw webhook replay)
 * when the backend explicitly enables chaos mode AND webhook signature enforcement is off
 * (local interview sandbox only).
 */
export function canUseFaultControls(chaosEnabled: boolean, webhookSignatureEnforced: boolean): boolean {
  return chaosEnabled && !webhookSignatureEnforced;
}

export function requiresWaitingRoomAdmission(
  admissionEnforced: boolean,
  queueStatus: 'WAITING' | 'ADMITTED' | 'NOT_JOINED' | undefined,
): boolean {
  return admissionEnforced && queueStatus !== 'ADMITTED';
}
