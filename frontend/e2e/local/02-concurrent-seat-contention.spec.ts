import { expect, test } from '@playwright/test';
import {
  ensureQueueAdmittedIfRequired,
  extractSeatCode,
  openFirstLiveEventBooking,
  registerViaModal,
  uniqueEmail,
} from '../helpers';

test.describe('Concurrent browser seat contention', () => {
  test('two browsers competing for one seat yield one hold, one ticket, and idempotent replay', async ({
    browser,
    baseURL,
  }) => {
    const ctxA = await browser.newContext({ baseURL });
    const ctxB = await browser.newContext({ baseURL });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      const emailA = uniqueEmail('racer-a');
      const emailB = uniqueEmail('racer-b');

      await Promise.all([
        (async () => {
          await pageA.goto('/');
          await registerViaModal(pageA, { email: emailA, displayName: 'Racer A', password: 'TestPassword!123' });
        })(),
        (async () => {
          await pageB.goto('/');
          await registerViaModal(pageB, { email: emailB, displayName: 'Racer B', password: 'TestPassword!123' });
        })(),
      ]);

      const eventId = await openFirstLiveEventBooking(pageA);
      await pageB.goto(`/events/${eventId}/book`);
      await expect(pageB.locator('.seat-btn.AVAILABLE').first()).toBeVisible();

      await Promise.all([
        ensureQueueAdmittedIfRequired(pageA),
        ensureQueueAdmittedIfRequired(pageB),
      ]);

      // Target the exact same available seat in both browsers
      const targetSeatA = pageA.locator('.seat-btn.AVAILABLE').first();
      const targetCode = await extractSeatCode(await targetSeatA.getAttribute('aria-label'));
      const targetSeatB = pageB.locator(`.seat-btn.AVAILABLE[aria-label^="Seat ${targetCode},"]`);
      await expect(targetSeatB).toBeVisible();

      // Fire both hold clicks concurrently and capture backend HTTP statuses
      const holdStatus = async (page: typeof pageA, btn: typeof targetSeatA): Promise<number> => {
        const respPromise = page.waitForResponse(
          (r) => r.url().includes('/api/reservations/holds') && r.request().method() === 'POST',
        );
        await btn.click();
        const resp = await respPromise;
        return resp.status();
      };

      const [statusA, statusB] = await Promise.all([
        holdStatus(pageA, targetSeatA),
        holdStatus(pageB, targetSeatB),
      ]);

      const statuses = [statusA, statusB].sort((a, b) => a - b);
      expect(statuses[0], `Expected exactly one 200/201 winner, got ${statuses}`).toBeLessThan(300);
      expect(statuses[1], `Expected exactly one 409 loser, got ${statuses}`).toBe(409);

      const winnerPage = statusA < 300 ? pageA : pageB;
      const loserPage = statusA < 300 ? pageB : pageA;
      const winnerEmail = statusA < 300 ? emailA : emailB;
      const loserEmail = statusA < 300 ? emailB : emailA;

      await expect(winnerPage.getByTestId('demo-checkout-btn')).toBeVisible();
      await expect(loserPage.getByTestId('booking-notice')).toBeVisible();
      await expect(loserPage.getByTestId('hold-timer')).toBeHidden();

      // Winner completes simulated checkout and capture Idempotency-Key + request payload
      const checkoutRespPromise = winnerPage.waitForResponse(
        (r) => r.url().includes('/api/demo/checkout') && r.request().method() === 'POST',
      );

      await winnerPage.getByTestId('demo-checkout-btn').click();
      const checkoutResp = await checkoutRespPromise;
      expect(checkoutResp.ok()).toBe(true);
      const capturedReq = checkoutResp.request();
      const capturedIdemKey = capturedReq.headers()['idempotency-key'];
      const capturedBody = capturedReq.postDataJSON() as Record<string, unknown>;
      expect(capturedIdemKey, 'Idempotency-Key must be sent on demo checkout').toBeTruthy();
      const checkoutData = await checkoutResp.json();
      expect(checkoutData.reservationStatus).toBe('CONFIRMED');
      expect(checkoutData.replayed).toBe(false);
      expect(checkoutData.simulated).toBe(true);

      // Replay exact same simulated checkout with same Idempotency-Key -> must return replayed=true, no duplicate payment
      const csrfVal = (await winnerPage.context().cookies()).find((c) => c.name === 'rush_csrf')!.value;
      const replayResp = await winnerPage.request.post(`${baseURL}/api/demo/checkout`, {
        headers: {
          Origin: baseURL!,
          'X-CSRF-Token': csrfVal,
          'Idempotency-Key': capturedIdemKey!,
        },
        data: capturedBody,
      });
      expect(replayResp.ok()).toBe(true);
      const replayData = await replayResp.json();
      expect(replayData.replayed).toBe(true);
      expect(replayData.paymentId).toBe(checkoutData.paymentId);

      // Verify ticket invariant: winner has exactly 1 ticket for targetCode, loser has 0
      await expect
        .poll(async () => {
          const r = await winnerPage.request.get(`${baseURL}/api/tickets?userId=${encodeURIComponent(winnerEmail)}`);
          const list = (await r.json()) as { seatCode: string }[];
          return list.filter((t) => t.seatCode === targetCode).length;
        })
        .toBe(1);

      const loserTicketsResp = await loserPage.request.get(
        `${baseURL}/api/tickets?userId=${encodeURIComponent(loserEmail)}`,
      );
      const loserTickets = (await loserTicketsResp.json()) as { seatCode: string }[];
      expect(loserTickets.filter((t) => t.seatCode === targetCode)).toHaveLength(0);

      // Verify backend oversold invariant remains strictly 0
      const metricsRes = await winnerPage.request.get(`${baseURL}/api/events/${eventId}/metrics`);
      const metrics = await metricsRes.json();
      expect(metrics.oversoldSeats).toBe(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
