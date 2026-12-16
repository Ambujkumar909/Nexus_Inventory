import { expect, test } from '@playwright/test';
import { Api, uid } from './helpers';

test.describe('home page', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('one Sign in button, the request journey, and no request form', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: /sign in/i })).toHaveCount(1);
    await expect(page.getByRole('figure', { name: 'How a request reaches your desk' })).toBeVisible();
    await expect(page.getByTestId('new-request-form')).toHaveCount(0);
    await expect(page.getByLabel('Reason')).toHaveCount(0);
  });

  test('the journey moves from Sent to On your desk', async ({ page }) => {
    await page.goto('/');
    const journey = page.getByRole('figure', { name: 'How a request reaches your desk' });
    await expect(journey).toContainText('You ask for a laptop');
    await expect(journey).toContainText('handed over', { timeout: 8_000 });
  });

  test('the journey holds still when motion is reduced', async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.goto('/');
    const journey = page.getByRole('figure', { name: 'How a request reaches your desk' });
    await expect(journey).toContainText('handed over');
    await page.waitForTimeout(2_500);
    await expect(journey).toContainText('handed over');
    await ctx.close();
  });

  test('Sign in opens the Employee tab; the Staff tab has staff sign-in; Home goes back', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Employee' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('employee-sign-in')).toBeVisible();

    await page.getByRole('tab', { name: 'Staff' }).click();
    await expect(page.getByRole('tab', { name: 'Staff' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Staff sign in' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Forgot password?' })).toBeVisible();

    await page.getByRole('button', { name: 'Back to the home page' }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  });

  test('My requests without signing in goes to the sign-in page', async ({ page }) => {
    await page.goto('/#/employee');
    await expect(page).toHaveURL(/#\/sign-in$/);
    await expect(page.getByTestId('employee-sign-in')).toBeVisible();
  });

  test('tracking with the wrong employee ID says nothing about the request (L3)', async () => {
    const api = await Api.anonymous();
    const req = await api.publicRequest();
    const res = await api.ctx.post('/api/public/track', { data: { requestId: req.id, employeeId: `SOMEONE-${uid()}` } });
    expect(res.status()).toBe(404);
    expect(await res.text()).not.toContain(req.name);
    await api.dispose();
  });

  test('request IDs never clash when many are sent at once', async () => {
    const api = await Api.anonymous();
    const ids = await Promise.all(Array.from({ length: 20 }, () => api.publicRequest().then((r) => r.id)));
    expect(new Set(ids).size).toBe(20);
    for (const id of ids) expect(id).toMatch(/^REQ-\d{6}$/);
    await api.dispose();
  });
});
