import { expect, test } from '@playwright/test';
import {
  ensureQueueAdmittedIfRequired,
  extractSeatCode,
  openFirstLiveEventBooking,
  registerViaModal,
  saveQaScreenshot,
  uniqueEmail,
} from '../helpers';

test.describe('Local box-office end-to-end flow', () => {
  test('browse, event detail, back/forward, register, CSRF/cookie hygiene, hold/release, confirmation, ticket, logout', async ({
    page,
    baseURL,
  }) => {
    const email = uniqueEmail('boxoffice');
    const csrfHeadersSeen: string[] = [];

    page.on('request', (req) => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method()) && req.url().includes('/api/')) {
        const token = req.headers()['x-csrf-token'];
        if (token) csrfHeadersSeen.push(token);
      }
    });

    // 1. Event browsing, consumer copy hygiene, filtering, empty search state & recovery
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Upcoming releases')).toBeVisible();
    // Consumer homepage must not leak engineering debugging jargon or omnipresent Console button for guests
    const catalogText = await page.locator('main').innerText();
    expect(catalogText).not.toMatch(/\b(oversold|HMAC|SSE|Chaos Lab|PostgreSQL fencing|strict per-user hold cap|seat fencing|Phase [A-G])\b/i);
    await expect(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Book seats' })).toHaveCount(0);
    await expect(page.locator('.topbar').getByRole('button', { name: 'Console' })).toHaveCount(0);
    await expect(page.locator('footer').getByRole('button', { name: 'Admin console' })).toHaveCount(0);
    await saveQaScreenshot(page, 'local-desktop-events', true);

    await page.getByPlaceholder('Search').fill('definitely-no-such-event-xyz');
    await expect(page.getByText('No matching events')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.locator('.event-card').first()).toBeVisible();

    // 1b. Read-only "How it works" engineering case study includes verified recovery & benchmark evidence & zero public fault controls
    await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'How it works' }).click();
    await expect(page).toHaveURL(/\/architecture$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/double bookings/i);
    await expect(page.getByRole('link', { name: 'Jump to recovery and benchmark results' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Real container failure recovery' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sustained mixed and hot-seat benchmarks' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Synchronized burst contention (separate test)' })).toBeVisible();
    const archText = await page.locator('main').innerText();
    expect(archText).not.toMatch(/\bPhase [A-G]\b|rush-phasef-net/i);
    await expect(page.getByText(/not production capacity/i)).toBeVisible();
    await expect(page.getByText(/5 \/ 5 scenarios passed/i)).toBeVisible();
    await expect(page.getByText(/24\.33 ms/).first()).toBeVisible();
    await expect(page.getByText(/167 vs 321/).first()).toBeVisible();
    await expect(page.getByText(/Hold attempts\/sec ≠ ticket sales/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Run scenario|Reset event|Drain outbox/i })).toHaveCount(0);
    await page.getByRole('button', { name: /Try the consumer demo/i }).first().click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Register via AuthModal & verify Escape closes modal first
    await page.locator('.account-btn').click();
    await expect(page.getByTestId('auth-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('auth-modal')).toBeHidden();

    await registerViaModal(page, {
      email,
      displayName: 'E2E Box Office User',
      password: 'TestPassword!123',
    });

    // 3. Verify cookie & CSRF security invariants (no URL tokens, no localStorage token)
    expect(page.url()).not.toMatch(/token=/i);
    const localStorageToken = await page.evaluate(() => localStorage.getItem('rush_auth_token'));
    expect(localStorageToken).toBeNull();

    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((c) => c.name === 'rush_session');
    const csrfCookie = cookies.find((c) => c.name === 'rush_csrf');
    expect(sessionCookie, 'rush_session cookie must be set').toBeTruthy();
    expect(sessionCookie!.httpOnly, 'rush_session must be HttpOnly').toBe(true);
    expect(csrfCookie, 'rush_csrf cookie must be set').toBeTruthy();
    expect(csrfCookie!.httpOnly, 'rush_csrf must be readable by SPA').toBe(false);

    const jsCookies = await page.evaluate(() => document.cookie);
    expect(jsCookies).not.toContain('rush_session=');
    expect(jsCookies).toContain('rush_csrf=');

    // Direct cookie-authenticated POST without X-CSRF-Token must be rejected (403)
    const missingCsrfRes = await page.request.post(`${baseURL}/api/auth/logout`, {
      headers: { Origin: baseURL! },
    });
    expect(missingCsrfRes.status()).toBe(403);
    const missingCsrfBody = await missingCsrfRes.json();
    expect(missingCsrfBody.code).toBe('CSRF_TOKEN_INVALID');

    // 4. Event detail -> back/forward -> booking flow
    await page.getByTestId('hero-event-cta').click();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/i);
    await expect(page.getByText(/One seat per checkout/i)).toBeVisible();
    const detailCta = page.getByTestId('event-detail-cta');
    await expect(detailCta).toHaveCount(1);
    const box1280 = await detailCta.boundingBox();
    expect(box1280, 'Primary event detail CTA must have a bounding box at 1280x800').toBeTruthy();
    expect(box1280!.y, 'Primary event detail CTA top must be >= 0 at 1280x800').toBeGreaterThanOrEqual(0);
    expect(
      box1280!.y + box1280!.height,
      'Primary event detail CTA must be fully visible above the fold at 1280x800',
    ).toBeLessThanOrEqual(800);
    await saveQaScreenshot(page, 'local-desktop-detail');

    await page.setViewportSize({ width: 1440, height: 900 });
    const box1440 = await detailCta.boundingBox();
    expect(box1440, 'Primary event detail CTA must have a bounding box at 1440x900').toBeTruthy();
    expect(box1440!.y, 'Primary event detail CTA top must be >= 0 at 1440x900').toBeGreaterThanOrEqual(0);
    expect(
      box1440!.y + box1440!.height,
      'Primary event detail CTA must be fully visible above the fold at 1440x900',
    ).toBeLessThanOrEqual(900);
    await saveQaScreenshot(page, 'local-desktop-detail-1440');
    await page.setViewportSize({ width: 1280, height: 800 });

    // Back returns to catalog, forward returns to detail
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/i);

    await page.getByTestId('event-detail-cta').click();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+\/book/i);
    const match = page.url().match(/\/events\/([0-9a-f-]+)\/book/i);
    const eventId = match![1];

    await expect(page.getByTestId('demo-disclosure')).toContainText(/no real payment or charge/i);
    const bookingMainText = await page.locator('main').innerText();
    expect(bookingMainText).not.toMatch(/\b(oversold|HMAC|SSE|PG CTE|Crash after commit|test admission)\b/i);
    await expect(page.getByTestId('admin-debug-toggle')).toHaveCount(0);
    // When queue is NOT enforced locally, consumer booking should NOT show an optional "test admission" queue banner
    await expect(page.getByTestId('queue-banner')).toHaveCount(0);
    // No redundant event switcher dropdown in consumer booking header
    await expect(page.getByLabel('Switch event')).toHaveCount(0);

    // 5. Hold a seat, verify single hold countdown + persistence across reload, then release
    const firstSeat = page.locator('.seat-btn.AVAILABLE').first();
    const releaseTargetCode = await extractSeatCode(await firstSeat.getAttribute('aria-label'));
    await firstSeat.click();
    await expect(page.getByTestId('hold-timer')).toBeVisible();
    // Never show two competing countdowns simultaneously
    await expect(page.getByTestId('admission-countdown')).toHaveCount(0);
    await expect(page.getByTestId('demo-checkout-btn')).toContainText('no charge');
    await saveQaScreenshot(page, 'local-desktop-booking-held');

    // Confirm CSRF header was attached on the mutating hold request
    expect(csrfHeadersSeen.some((t) => t === csrfCookie!.value)).toBe(true);

    // Hold persists across reload (sessionStorage)
    await page.reload();
    await expect(page.getByTestId('hold-timer')).toBeVisible();
    await expect(page.getByTestId('demo-checkout-btn')).toBeVisible();

    // Release hold and verify seat returns to AVAILABLE
    await page.getByTestId('release-hold-btn').click();
    await expect(page.getByTestId('booking-notice')).toContainText(`Released seat ${releaseTargetCode}`);
    await expect(page.getByTestId('hold-timer')).toBeHidden();
    await expect(page.locator(`.seat-btn.AVAILABLE[aria-label^="Seat ${releaseTargetCode},"]`)).toBeVisible();

    // 6. Hold another seat and complete simulated checkout -> verify confirmation card
    const buySeat = page.locator('.seat-btn.AVAILABLE').first();
    const boughtCode = await extractSeatCode(await buySeat.getAttribute('aria-label'));
    await buySeat.click();
    await expect(page.getByTestId('demo-checkout-btn')).toBeVisible();
    await page.getByTestId('demo-checkout-btn').click();

    const confirmation = page.getByTestId('booking-confirmation');
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(`Seat ${boughtCode} is yours`);
    await expect(confirmation).toContainText(/simulated, no charge/i);
    await expect(page.getByTestId('hold-timer')).toBeHidden();
    await expect(page.getByTestId('confirmation-pass-state')).toContainText(/Pass ready/i, { timeout: 15_000 });
    await expect(page.getByTestId('view-qr-ticket-btn')).toContainText('View QR ticket');
    await saveQaScreenshot(page, 'local-desktop-confirmation');

    // 7. Navigate from confirmation card to QR ticket & verify highlighted pass
    await page.getByTestId('view-qr-ticket-btn').click();
    await expect(page.locator('.boarding-pass.highlighted').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.boarding-pass.highlighted').first()).toContainText(boughtCode);
    await saveQaScreenshot(page, 'local-desktop-tickets');

    // Confirm backend metrics for this event show 0 oversold
    const metricsRes = await page.request.get(`${baseURL}/api/events/${eventId}/metrics`);
    expect(metricsRes.ok()).toBe(true);
    const metrics = await metricsRes.json();
    expect(metrics.oversoldSeats).toBe(0);

    // 8. Logout clears session cookie & server rejects /api/auth/me
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    const meAfterLogout = await page.request.get(`${baseURL}/api/auth/me`);
    expect(meAfterLogout.status()).toBe(401);

    // Also verify helper works cleanly for any remaining callers
    expect(typeof ensureQueueAdmittedIfRequired).toBe('function');
    expect(typeof openFirstLiveEventBooking).toBe('function');
  });
});
