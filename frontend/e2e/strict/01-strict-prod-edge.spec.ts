import { expect, test } from '@playwright/test';
import {
  extractSeatCode,
  registerViaModal,
  saveQaScreenshot,
  uniqueEmail,
} from '../helpers';

test.describe('Strict-mode edge (Caddy TLS -> Nginx -> prod backend)', () => {
  test('enforces prod flags, edge headers, webhook HMAC, chaos restrictions, Secure cookies, and demo checkout', async ({
    page,
    baseURL,
  }) => {
    // 1. Verify HTML security headers through Caddy -> Nginx
    const rootResp = await page.goto('/');
    expect(rootResp).not.toBeNull();
    const headers = rootResp!.headers();
    expect(headers['strict-transport-security']).toContain('max-age=');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['server']).toBeUndefined();

    // 2. Verify /actuator/health public, /actuator/prometheus blocked at edge
    const healthResp = await page.request.get(`${baseURL}/actuator/health`);
    expect(healthResp.status()).toBe(200);
    const promResp = await page.request.get(`${baseURL}/actuator/prometheus`);
    expect(promResp.status()).toBe(403);

    // 3. Verify strict runtime flags reported honestly by backend
    const overviewResp = await page.request.get(`${baseURL}/api/stats/overview`);
    expect(overviewResp.ok()).toBe(true);
    const overview = await overviewResp.json();
    expect(overview.enforceAuth).toBe(true);
    expect(overview.admissionEnforced).toBe(true);
    expect(overview.webhookSignatureEnforced).toBe(true);
    expect(overview.chaosEnabled).toBe(false);
    expect(overview.demoUsersSeeded).toBe(false);
    expect(overview.demoCheckoutEnabled).toBe(true);

    // 4. Verify unauthenticated access restricted on webhook, simulations, ops, tickets
    const rawWebhook = await page.request.post(`${baseURL}/api/payments/webhook`, {
      data: {
        reservationId: '00000000-0000-0000-0000-000000000001',
        holdToken: '00000000-0000-0000-0000-000000000002',
        userId: 'attacker@rush.test',
        providerPaymentId: 'fake',
        succeed: true,
        crashAfterCommit: false,
      },
    });
    expect([401, 403]).toContain(rawWebhook.status());

    const unauthSim = await page.request.post(`${baseURL}/api/simulations/run`, {
      data: {
        eventId: '00000000-0000-0000-0000-000000000001',
        scenario: 'STAMPEDE_ALL_SEATS',
        strategy: 'REDIS_GATE_POSTGRES',
        virtualUsers: 5,
        paymentFailurePercent: 0,
        duplicateWebhookFactor: 1,
        resetBeforeRun: false,
      },
    });
    expect(unauthSim.status()).toBe(403);
    expect((await unauthSim.json()).code).toBe('CHAOS_DISABLED');

    const unauthHistory = await page.request.get(`${baseURL}/api/simulations/history`);
    expect(unauthHistory.status()).toBe(401);

    const unauthTickets = await page.request.get(`${baseURL}/api/tickets?userId=someone@rush.test`);
    expect(unauthTickets.status()).toBe(401);

    // 5. Dev sandbox login quick-buttons must NOT appear in strict mode
    await page.locator('.account-btn').click();
    await expect(page.getByTestId('auth-modal')).toBeVisible();
    await expect(page.getByText('organizer@rush.local')).toBeHidden();
    await expect(page.getByText('attendee@rush.local')).toBeHidden();
    await page.keyboard.press('Escape');

    // 6. Verify guest footer hides Admin console; unauthenticated event detail prompts sign-in & direct booking URL shows waiting-room requirement
    await page.goto('/');
    await expect(page.locator('footer').getByRole('button', { name: 'Admin console' })).toHaveCount(0);
    await page.getByTestId('hero-event-cta').click();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/i);
    const eventId = page.url().match(/\/events\/([0-9a-f-]+)$/i)![1];
    await expect(page.getByTestId('event-detail-cta')).toContainText(/Sign in to pick a seat/i);
    const strictCtaBox = await page.getByTestId('event-detail-cta').boundingBox();
    expect(strictCtaBox && strictCtaBox.y + strictCtaBox.height <= 800, 'Strict auth CTA must be above fold at 1280x800').toBe(true);
    await page.getByTestId('event-detail-cta').click();
    await expect(page.getByTestId('auth-modal')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.goto(`/events/${eventId}/book`);
    await expect(page.getByTestId('queue-banner')).toContainText(/Sign in/i);

    // Verify unauthenticated My tickets shows clean auth gate (no error flash)
    await page.getByRole('button', { name: 'My tickets' }).first().click();
    await expect(page.getByRole('heading', { name: 'Digital tickets' })).toBeVisible();
    await expect(page.getByRole('alert')).toBeHidden();

    // 7. Register new user over HTTPS -> verify HttpOnly + Secure cookies
    const email = uniqueEmail('strict');
    await registerViaModal(page, {
      email,
      displayName: 'Strict Mode Visitor',
      password: 'StrictPassword!123',
    });

    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((c) => c.name === 'rush_session');
    const csrfCookie = cookies.find((c) => c.name === 'rush_csrf');
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.secure).toBe(true);
    expect(sessionCookie?.sameSite).toBe('Lax');
    expect(csrfCookie?.secure).toBe(true);
    expect(csrfCookie?.sameSite).toBe('Lax');

    // 8. Verify regular USER is denied simulations & ops endpoints
    const simResp = await page.request.post(`${baseURL}/api/simulations/run`, {
      headers: { Origin: baseURL!, 'X-CSRF-Token': csrfCookie!.value },
      data: {
        eventId,
        scenario: 'STAMPEDE_ALL_SEATS',
        strategy: 'REDIS_GATE_POSTGRES',
        virtualUsers: 5,
        paymentFailurePercent: 0,
        duplicateWebhookFactor: 1,
        resetBeforeRun: false,
      },
    });
    expect(simResp.status()).toBe(403);

    const opsResp = await page.request.get(`${baseURL}/api/ops/system`);
    expect(opsResp.status()).toBe(403);

    // 9. Verify cross-origin CSRF rejection through Caddy -> Nginx -> backend
    const crossOriginResp = await page.request.post(`${baseURL}/api/auth/logout`, {
      headers: { Origin: 'https://evil.invalid', 'X-CSRF-Token': csrfCookie!.value },
    });
    expect(crossOriginResp.status()).toBe(403);

    // 10. Full strict-mode browser booking flow: join queue -> admitted -> hold -> demo checkout -> QR ticket
    await page.goto(`/events/${eventId}/book`);
    await expect(page.getByTestId('sse-status')).toContainText('Live', { timeout: 15_000 });
    await page.getByTestId('join-queue-btn').click();
    await expect(page.getByTestId('queue-banner')).toContainText('Waiting room admission active', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('admission-countdown')).toBeVisible();

    const seat = page.locator('.seat-btn.AVAILABLE').first();
    const seatCode = await extractSeatCode(await seat.getAttribute('aria-label'));
    await seat.click();
    await expect(page.getByTestId('hold-timer')).toBeVisible();
    // Queue banner & admission countdown must hide once a seat is held so only one countdown shows
    await expect(page.getByTestId('admission-countdown')).toHaveCount(0);
    await expect(page.getByTestId('demo-disclosure')).toBeVisible();
    await saveQaScreenshot(page, 'strict-desktop-booking-held');

    await page.getByTestId('demo-checkout-btn').click();
    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page.getByTestId('booking-confirmation')).toContainText(`Seat ${seatCode} is yours`);

    await page.getByTestId('view-qr-ticket-btn').click();
    await expect(page.locator('.boarding-pass').first()).toContainText(seatCode, { timeout: 15_000 });
    await saveQaScreenshot(page, 'strict-desktop-tickets');

    // 11. Verify SSE stream responds with connected event without buffering
    const sseProbe = await page.evaluate(async (eid) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(`/api/events/${eid}/stream`, {
          credentials: 'same-origin',
          signal: ctrl.signal,
        });
        const reader = res.body!.getReader();
        const chunk = await reader.read();
        const text = new TextDecoder().decode(chunk.value);
        ctrl.abort();
        return {
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          accelBuffering: res.headers.get('x-accel-buffering') || '',
          hasConnected: text.includes('event:connected') || text.includes('connected'),
        };
      } finally {
        clearTimeout(timer);
      }
    }, eventId);
    expect(sseProbe.status).toBe(200);
    expect(sseProbe.contentType).toContain('text/event-stream');
    expect(sseProbe.hasConnected).toBe(true);

    // 12. Verify guest/regular USER footer hides Admin console; direct route still enforces gate
    await expect(page.locator('footer').getByRole('button', { name: 'Admin console' })).toHaveCount(0);
    await page.goto('/chaos');
    await expect(page.getByText(/require an ADMIN account/i)).toBeVisible();

    // 13. Sign out clears cookies cleanly
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('.account-btn')).toContainText('Sign in');
    const meAfter = await page.request.get(`${baseURL}/api/auth/me`);
    expect(meAfter.status()).toBe(401);
  });
});
