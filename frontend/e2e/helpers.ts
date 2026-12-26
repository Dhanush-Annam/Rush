import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page } from '@playwright/test';

export function uniqueEmail(prefix = 'e2e'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${rand}@rush.test`;
}

export async function saveQaScreenshot(page: Page, name: string, fullPage = false): Promise<void> {
  const dir = process.env.RUSH_E2E_SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage });
}

export async function openAuthModal(page: Page): Promise<void> {
  await page.locator('.account-btn').click();
  await expect(page.getByTestId('auth-modal')).toBeVisible();
}

export async function assertAuthenticated(page: Page, displayName?: string): Promise<void> {
  const firstName = displayName ? displayName.trim().split(/\s+/)[0] : '';
  const desktopSignOut = page.getByRole('button', { name: 'Sign out', exact: true });
  const mobileMenuTrigger = page.getByRole('button', { name: 'Open menu' });

  if (await desktopSignOut.isVisible().catch(() => false)) {
    await expect(desktopSignOut).toBeVisible();
    if (firstName) {
      await expect(page.locator('.account-btn')).toContainText(firstName);
    }
    return;
  }

  // Mobile layout hides the topbar sign-out icon button and moves Sign out into the mobile menu sheet.
  if (await mobileMenuTrigger.isVisible().catch(() => false)) {
    if (displayName) {
      const initials = displayName
        .trim()
        .split(/\s+/)
        .map((p) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();
      await expect(page.locator('.account-btn .avatar')).toHaveText(initials);
    }
    await mobileMenuTrigger.click();
    const moreNav = page.getByRole('region', { name: 'More navigation' });
    await expect(moreNav).toBeVisible();
    const mobileSignOut = moreNav.getByRole('button', {
      name: firstName ? `Sign out (${firstName})` : /Sign out/i,
    });
    await expect(mobileSignOut).toBeVisible();
    await page.getByRole('button', { name: 'Close menu' }).click();
    await expect(moreNav).toBeHidden();
    return;
  }

  await expect(desktopSignOut).toBeVisible();
}

export async function signOutViaUi(page: Page, displayName?: string): Promise<void> {
  const firstName = displayName ? displayName.trim().split(/\s+/)[0] : '';
  const desktopSignOut = page.getByRole('button', { name: 'Sign out', exact: true });
  if (await desktopSignOut.isVisible().catch(() => false)) {
    await desktopSignOut.click();
    return;
  }
  await page.getByRole('button', { name: 'Open menu' }).click();
  const moreNav = page.getByRole('region', { name: 'More navigation' });
  await expect(moreNav).toBeVisible();
  await moreNav
    .getByRole('button', { name: firstName ? `Sign out (${firstName})` : /Sign out/i })
    .click();
  await expect(moreNav).toBeHidden();
}

export async function registerViaModal(
  page: Page,
  opts: { email: string; displayName: string; password: string },
): Promise<void> {
  await openAuthModal(page);
  await page.getByRole('tab', { name: 'Register' }).click();
  await page.locator('#auth-name').fill(opts.displayName);
  await page.locator('#auth-email').fill(opts.email);
  await page.locator('#auth-password').fill(opts.password);
  await page.getByTestId('auth-modal').getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('auth-modal')).toBeHidden();
  await assertAuthenticated(page, opts.displayName);
}

export async function loginViaModal(
  page: Page,
  opts: { email: string; password: string },
): Promise<void> {
  await openAuthModal(page);
  await page.getByRole('tab', { name: 'Sign in' }).click();
  await page.locator('#auth-email').fill(opts.email);
  await page.locator('#auth-password').fill(opts.password);
  await page.getByTestId('auth-modal').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('auth-modal')).toBeHidden();
  await assertAuthenticated(page);
}

export async function openFirstLiveEventBooking(page: Page): Promise<string> {
  await page.goto('/');
  await expect(page.locator('.event-card').first()).toBeVisible();
  const heroCta = page.getByTestId('hero-event-cta');
  await expect(heroCta).toBeVisible();
  await heroCta.click();
  await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/i);
  const detailCta = page.getByTestId('event-detail-cta');
  await expect(detailCta).toBeVisible();
  await detailCta.click();
  await expect(page).toHaveURL(/\/events\/[0-9a-f-]+\/book/i);
  await expect(page.getByTestId('seat-grid')).toBeVisible();
  await expect(page.locator('.seat-btn.AVAILABLE, .seat-list-item.AVAILABLE').first()).toBeVisible();
  const match = page.url().match(/\/events\/([0-9a-f-]+)\/book/i);
  if (!match) {
    throw new Error(`Expected /events/<eventId>/book URL, got ${page.url()}`);
  }
  return match[1];
}

export async function ensureQueueAdmittedIfRequired(page: Page): Promise<void> {
  const banner = page.getByTestId('queue-banner');
  if (await banner.isVisible().catch(() => false)) {
    const joinBtn = page.getByTestId('join-queue-btn');
    if ((await joinBtn.isVisible().catch(() => false)) && (await joinBtn.isEnabled().catch(() => false))) {
      await joinBtn.click();
    }
    await expect(banner).toContainText('Waiting room admission active', { timeout: 20_000 });
  }
}

export async function extractSeatCode(ariaLabel: string | null): Promise<string> {
  const match = (ariaLabel ?? '').match(/^Seat\s+([^,]+),/);
  if (!match) {
    throw new Error(`Could not extract seat code from aria-label: ${ariaLabel}`);
  }
  return match[1].trim();
}
