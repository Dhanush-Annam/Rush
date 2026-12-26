export const SSE_RECONNECT_BASE_MS = 1000;
export const SSE_RECONNECT_MAX_MS = 30_000;
export const SSE_RECONNECT_MAX_ATTEMPTS = 12;

/**
 * Bounded exponential backoff with +-25% jitter for best-effort SSE reconnection.
 * Prevents synchronized reconnect storms after backend restarts, rate limits, or network blips.
 */
export function nextSseReconnectDelayMs(
  attempt: number,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const raw = Math.min(SSE_RECONNECT_MAX_MS, SSE_RECONNECT_BASE_MS * Math.pow(2, Math.min(safeAttempt, 6)));
  const jitterFactor = 0.75 + Math.max(0, Math.min(1, randomFn())) * 0.5;
  return Math.min(SSE_RECONNECT_MAX_MS, Math.max(250, Math.round(raw * jitterFactor)));
}

export function shouldReconnectSse(attempt: number, documentHidden: boolean): boolean {
  if (documentHidden) return false;
  return attempt < SSE_RECONNECT_MAX_ATTEMPTS;
}
