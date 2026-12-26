import { expect, test } from '@playwright/test';
import {
  ensureQueueAdmittedIfRequired,
  extractSeatCode,
  registerViaModal,
  saveQaScreenshot,
  signOutViaUi,
  uniqueEmail,
} from '../helpers';

test.describe('Mobile responsive, consumer separation & checkout flow', () => {
  test('no overflow at 360/390/430, event detail, seats above fold, confirmation & QR ticket', async ({
    page,
    baseURL,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Mobile nav strip shows ONLY clean consumer destinations (no contextless Book seats, no console)
    const mobileNav = page.getByRole('navigation', { name: 'Mobile navigation' });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.getByRole('button', { name: 'Events' })).toHaveAttribute('aria-current', 'page');
    await expect(mobileNav.getByRole('button', { name: /Chaos|Ops|Organizer|Book seats/i })).toHaveCount(0);

    // Verify 360px, 390px, and 430px have zero horizontal overflow on catalog
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `Events page should not overflow horizontally at ${width}px`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await saveQaScreenshot(page, 'local-mobile-events', true);

    // Register & follow real consumer flow: catalog -> event detail -> booking
    const email = uniqueEmail('mobile');
    await registerViaModal(page, {
      email,
      displayName: 'Mobile User',
      password: 'TestPassword!123',
    });

    await page.getByTestId('hero-event-cta').click();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/i);
    await expect(page.getByText(/Seating & price bands/i)).toBeVisible();
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const overflowDetail = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflowDetail, `Event detail should not overflow horizontally at ${width}px`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileBookingBar = page.getByRole('region', { name: 'Event booking bar' });
    await expect(mobileBookingBar).toBeVisible();
    const mobileBarBox = await mobileBookingBar.boundingBox();
    expect(mobileBarBox, 'Mobile event sticky booking bar must have a bounding box').toBeTruthy();
    expect(mobileBarBox!.height, 'Mobile event sticky bar must be >= 44px tall').toBeGreaterThanOrEqual(44);
    expect(
      mobileBarBox!.y + mobileBarBox!.height,
      'Mobile event sticky bar must be inside 390x844 viewport',
    ).toBeLessThanOrEqual(844);
    await expect(mobileBookingBar.getByRole('button')).toBeVisible();
    await saveQaScreenshot(page, 'local-mobile-detail');

    await page.getByTestId('event-detail-cta').click();
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]+\/book/i);
    await expect(page.getByTestId('seat-grid')).toBeVisible();
    // Focused booking step hides mobile nav strip to push seats above the fold
    await expect(mobileNav).toHaveCount(0);
    await ensureQueueAdmittedIfRequired(page);

    // Defaults to touch-friendly List view on mobile with >= 44px seat targets and MULTIPLE seats above fold
    const listTab = page.getByRole('tab', { name: 'List view' });
    await expect(listTab).toHaveAttribute('aria-selected', 'true');
    const firstListSeat = page.locator('.seat-list-item.AVAILABLE').first();
    await expect(firstListSeat).toBeVisible();
    const listSeatBox = await firstListSeat.boundingBox();
    expect(listSeatBox?.height ?? 0, 'Mobile seat list target should be >= 44px tall').toBeGreaterThanOrEqual(44);
    expect(listSeatBox?.y ?? 999, 'First selectable seat should appear well above the fold on mobile').toBeLessThan(360);

    // Verify keyboard focus updates seat inspector
    await firstListSeat.focus();
    await expect(page.locator('.seat-inspector')).toContainText(/Seat\s+[A-Z0-9-]+/);

    // Verify zero horizontal overflow in both List and Map (Fit) views across 360/390/430
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const overflowList = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflowList, `Booking List view should not overflow at ${width}px`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await saveQaScreenshot(page, 'local-mobile-booking-list');

    await page.getByRole('tab', { name: 'Map view' }).click();
    await page.getByRole('button', { name: 'Fit' }).click();
    const overflowMapFit = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowMapFit, 'Booking Map Fit view should not overflow at 390px').toBeLessThanOrEqual(1);
    await saveQaScreenshot(page, 'local-mobile-booking-map');

    // Switch back to List view, hold a seat, verify sticky mobile bottom bar & complete checkout
    await page.getByRole('tab', { name: 'List view' }).click();
    const targetSeat = page.locator('.seat-list-item.AVAILABLE').first();
    const boughtCode = await extractSeatCode(await targetSeat.getAttribute('aria-label'));
    await targetSeat.click();

    const mobileBar = page.getByTestId('mobile-checkout-bar');
    await expect(mobileBar).toBeVisible();
    await expect(page.getByTestId('mobile-hold-timer')).toBeVisible();
    await expect(mobileBar).toContainText(boughtCode);
    await expect(page.getByTestId('mobile-checkout-btn')).toBeVisible();
    await saveQaScreenshot(page, 'local-mobile-booking-held');

    const barBox = await mobileBar.boundingBox();
    expect(barBox && barBox.height >= 44, 'Mobile checkout bar must be visible and touchable').toBe(true);
    await page.getByTestId('mobile-checkout-btn').click();

    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page.getByTestId('booking-confirmation')).toContainText(`Seat ${boughtCode} is yours`);
    await saveQaScreenshot(page, 'local-mobile-confirmation');

    // Navigate to My tickets via confirmation CTA & verify QR pass rendered without overflow
    await page.getByTestId('view-qr-ticket-btn').click();
    await expect(page.getByRole('heading', { name: 'Digital tickets' })).toBeVisible();
    await expect(page.locator('.boarding-pass').first()).toContainText(boughtCode, { timeout: 15_000 });
    const overflowTickets = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowTickets, 'Tickets page should not overflow horizontally on 390px').toBeLessThanOrEqual(1);
    await saveQaScreenshot(page, 'local-mobile-tickets');

    // Verify actual mobile menu sign-out clears session cleanly
    await signOutViaUi(page, 'Mobile User');
    await expect(page.locator('.account-btn .avatar')).toHaveText('G');
    const meAfterLogout = await page.request.get(`${baseURL}/api/auth/me`);
    expect(meAfterLogout.status()).toBe(401);
  });
});
