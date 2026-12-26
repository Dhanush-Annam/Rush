import { expect, test } from '@playwright/test';
import {
  ensureQueueAdmittedIfRequired,
  loginViaModal,
  openFirstLiveEventBooking,
  registerViaModal,
  saveQaScreenshot,
  uniqueEmail,
} from '../helpers';

test.describe('Resilience, error/retry, expiry UI, and admin console UX', () => {
  test('catalog error shows retry banner and recovers cleanly', async ({ page }) => {
    let failOnce = true;
    await page.route('**/api/events', async (route) => {
      if (failOnce && route.request().method() === 'GET') {
        failOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            title: 'SERVICE_UNAVAILABLE',
            status: 503,
            detail: 'Simulated transient catalog outage',
            code: 'SERVICE_UNAVAILABLE',
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Simulated transient catalog outage');
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('alert')).toBeHidden();
    await expect(page.getByTestId('hero-event-cta')).toBeVisible();
  });

  test('hold expiry UI warns cleanly when countdown reaches zero, SSE uses no URL token', async ({
    page,
    baseURL,
  }) => {
    await page.clock.install();
    const email = uniqueEmail('expiry');
    await page.goto('/');
    await registerViaModal(page, { email, displayName: 'Expiry Tester', password: 'TestPassword!123' });

    const sseUrls: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/stream')) sseUrls.push(req.url());
    });

    await openFirstLiveEventBooking(page);
    await ensureQueueAdmittedIfRequired(page);
    await expect(page.getByTestId('sse-status')).toContainText(/Live|Syncing/);

    const holdRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/reservations/holds') && r.request().method() === 'POST',
    );
    await page.locator('.seat-btn.AVAILABLE').first().click();
    const holdResp = await holdRespPromise;
    expect(holdResp.ok()).toBe(true);
    const holdData = (await holdResp.json()) as {
      reservationId: string;
      holdToken: string;
      seatCode: string;
      userId: string;
    };

    await expect(page.getByTestId('hold-timer')).toBeVisible();
    // Advance client clock past typical TTL (5 min) to verify expiry transition deterministically
    await page.clock.fastForward(310_000);
    await expect(page.getByTestId('booking-notice')).toContainText(
      `Hold on seat ${holdData.seatCode} expired and was returned to inventory.`,
    );
    await expect(page.getByTestId('hold-timer')).toBeHidden();

    // Ensure SSE URL never carries an auth token query parameter
    expect(sseUrls.length).toBeGreaterThan(0);
    for (const url of sseUrls) {
      expect(url).not.toMatch(/token=|bearer|session=/i);
    }

    // Cleanly release the server-side hold so test leaves inventory clean
    const csrfVal = (await page.context().cookies()).find((c) => c.name === 'rush_csrf')!.value;
    await page.request.post(`${baseURL}/api/reservations/${holdData.reservationId}/release`, {
      headers: { Origin: baseURL!, 'X-CSRF-Token': csrfVal },
      data: { userId: holdData.userId, holdToken: holdData.holdToken },
    });
  });

  test('regular USER sees truthful RBAC gate; local ADMIN can inspect console views', async ({ page }) => {
    const email = uniqueEmail('rbactest');
    await page.goto('/');
    await expect(page.locator('footer').getByRole('button', { name: 'Admin console' })).toHaveCount(0);
    await page.locator('footer').scrollIntoViewIfNeeded();
    await saveQaScreenshot(page, 'local-desktop-footer-guest');
    await registerViaModal(page, { email, displayName: 'Regular Attendee', password: 'TestPassword!123' });
    await expect(page.locator('footer').getByRole('button', { name: 'Admin console' })).toHaveCount(0);
    await page.locator('footer').scrollIntoViewIfNeeded();
    await saveQaScreenshot(page, 'local-desktop-footer-user');

    // Direct console route still renders truthful RBAC gate for regular USER
    await page.goto('/chaos');
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText(/require an ADMIN account/i)).toBeVisible();

    await page.getByRole('button', { name: /Ops & ledger/i }).click();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText(/require an ADMIN account/i)).toBeVisible();

    // Sign out and sign in as local dev sandbox organizer (ADMIN)
    await page.getByRole('button', { name: 'Sign out' }).click();
    await loginViaModal(page, { email: 'organizer@rush.local', password: 'organizer123' });
    await expect(page.getByText('Admin session active')).toBeVisible();

    // ADMIN retains footer Admin console link on box office pages
    await page.goto('/');
    const adminFooterLink = page.locator('footer').getByRole('button', { name: 'Admin console' });
    await expect(adminFooterLink).toBeVisible();
    await adminFooterLink.scrollIntoViewIfNeeded();
    await saveQaScreenshot(page, 'local-desktop-footer-admin');
    await adminFooterLink.click();
    await expect(page).toHaveURL(/\/chaos$/);
    await expect(page.getByText('Admin session active')).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Engineering console tabs' })
      .getByRole('button', { name: /Ops & ledger/i })
      .click();

    // Verify Ops Ledger tabs have proper tab semantics and load cleanly
    const outboxTab = page.getByRole('tab', { name: /Outbox/i });
    await expect(outboxTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('PostgreSQL', { exact: true })).toBeVisible();
    await saveQaScreenshot(page, 'local-desktop-ops');

    // Verify Organizer studio accessible labels
    await page
      .getByRole('navigation', { name: 'Engineering console tabs' })
      .getByRole('button', { name: /Organizer studio/i })
      .click();
    await expect(page.getByRole('button', { name: 'Publish event' })).toBeEnabled();
    await expect(page.locator('select[aria-label^="Lifecycle status for "]').first()).toBeVisible();

    // Verify Chaos lab renders cleanly for local ADMIN
    await page
      .getByRole('navigation', { name: 'Engineering console tabs' })
      .getByRole('button', { name: /Chaos & concurrency lab/i })
      .click();
    await expect(page.getByRole('button', { name: 'Run scenario' })).toBeEnabled();
    await saveQaScreenshot(page, 'local-desktop-chaos');
  });

  test('direct event deep link, sold-out state, and auth-return continuation to booking', async ({ page }) => {
    // Deterministically simulate sold-out state on rush-arena-100 (fresh DBs start LIVE)
    await page.route('**/api/events', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const resp = await route.fetch();
      const list = (await resp.json()) as Array<Record<string, unknown>>;
      const patched = list.map((ev) =>
        ev.id === '11111111-1111-1111-1111-111111111111'
          ? { ...ev, status: 'SOLD_OUT', availableSeats: 0 }
          : ev,
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(patched),
      });
    });

    // Direct deep link to sold-out arena event shows calm sold-out state & consumer-safe description
    await page.goto('/events/11111111-1111-1111-1111-111111111111');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Rush Arena Showcase/i);
    await expect(page.getByTestId('event-detail-cta')).toContainText(/View seating chart/i);
    const soldOutBox = await page.getByTestId('event-detail-cta').boundingBox();
    expect(soldOutBox && soldOutBox.y + soldOutBox.height <= 800, 'Sold-out CTA must be above fold at 1280x800').toBe(true);
    await saveQaScreenshot(page, 'local-desktop-detail-soldout');
    expect(await page.locator('main').innerText()).not.toMatch(/1,000-VU|stampede|chaos verification/i);

    // Mock enforceAuth=true on stats overview to verify auth-return continuation resumes intended event booking
    await page.route('**/api/stats/overview', async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...body, enforceAuth: true, admissionEnforced: true }),
      });
    });

    const targetEventId = '33333333-3333-3333-3333-333333333333';
    await page.goto(`/events/${targetEventId}`);
    await expect(page.getByTestId('event-detail-cta')).toContainText(/Sign in to pick a seat/i);
    const authCtaBox = await page.getByTestId('event-detail-cta').boundingBox();
    expect(authCtaBox && authCtaBox.y + authCtaBox.height <= 800, 'Auth-required CTA must be above fold at 1280x800').toBe(true);
    await saveQaScreenshot(page, 'local-desktop-detail-auth-required');
    await page.getByTestId('event-detail-cta').click();
    await expect(page.getByTestId('auth-modal')).toBeVisible();

    const email = uniqueEmail('authreturn');
    await page.getByRole('tab', { name: 'Register' }).click();
    await page.locator('#auth-name').fill('Auth Return User');
    await page.locator('#auth-email').fill(email);
    await page.locator('#auth-password').fill('TestPassword!123');
    await page.getByTestId('auth-modal').getByRole('button', { name: 'Create account' }).click();

    await expect(page.getByTestId('auth-modal')).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/events/${targetEventId}/book$`));
    await expect(page.getByTestId('queue-banner')).toBeVisible();
  });

  test('confirmation button honestly says View my tickets while issuing/pending and View QR ticket when ready', async ({
    page,
  }) => {
    const email = uniqueEmail('passlabel');
    let releaseTickets = false;
    await page.route('**/api/tickets*', async (route) => {
      if (!releaseTickets && route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await registerViaModal(page, { email, displayName: 'Pass Label Tester', password: 'TestPassword!123' });
    await openFirstLiveEventBooking(page);
    await ensureQueueAdmittedIfRequired(page);

    await page.locator('.seat-btn.AVAILABLE').first().click();
    await expect(page.getByTestId('demo-checkout-btn')).toBeVisible();
    await page.getByTestId('demo-checkout-btn').click();

    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page.getByTestId('confirmation-pass-state')).toContainText(/Issuing your QR pass/i);
    await expect(page.getByTestId('view-qr-ticket-btn')).toContainText('View my tickets');
    await saveQaScreenshot(page, 'local-desktop-confirmation-issuing');

    await expect(page.getByTestId('confirmation-pass-state')).toContainText(/Still finalizing pass/i, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('view-qr-ticket-btn')).toContainText('View my tickets');
    await saveQaScreenshot(page, 'local-desktop-confirmation-pending');

    // Allow real ticket fetch on retry and verify transition to ready CTA
    releaseTickets = true;
    await page.getByTestId('retry-pass-check-btn').click();
    await expect(page.getByTestId('confirmation-pass-state')).toContainText(/Pass ready/i, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('view-qr-ticket-btn')).toContainText('View QR ticket');
  });
});
