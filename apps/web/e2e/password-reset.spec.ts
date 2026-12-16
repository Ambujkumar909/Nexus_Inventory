import { expect, test } from '@playwright/test';
import { Api, linkIn, uid, waitForEmail } from './helpers';

test.describe('Password reset by email', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  // Email goes out every few seconds, so these wait for it.
  test.describe.configure({ timeout: 90_000 });

  test('ask for a link, set a new password, sign in with it; the old password and other sessions stop working', async ({ page }) => {
    // A fresh admin, so resetting does not sign out the account the other tests use.
    const id = uid();
    const email = `reset-${id.toLowerCase()}@example.test`;
    const oldPassword = 'Old-Pass-Phrase-2026!';
    const newPassword = 'Brand-New-Phrase-2026!';
    const anon = await Api.anonymous();
    await anon.ok('post', '/api/auth/sign-up', { name: `Rae ${id}`, employeeId: `R-${id}`, email, mobileNumber: '+919876543210', password: oldPassword });
    const root = await Api.root();
    const { users } = await root.ok<{ users: { id: string; email: string }[] }>('get', '/api/users');
    await root.ok('patch', `/api/users/${users.find((u) => u.email === email)!.id}/approval`, { approved: true });
    const other = await Api.signedIn(email, oldPassword);

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('tab', { name: 'Staff' }).click();
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Email me a link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'a reset link is on its way' })).toBeVisible();

    const mail = await waitForEmail(email, 'Reset your Nexus Inventory password');
    const link = linkIn(mail.text, '/#/reset-password');
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();

    // A mismatch is caught before anything is sent.
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password').fill(`${newPassword}x`);
    await page.getByRole('button', { name: 'Set password' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Set password' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Your password is set' })).toBeVisible();

    // The session signed in with the old password is gone, and the old password no longer works.
    expect((await other.ctx.get('/api/auth/me')).status()).toBe(401);
    expect((await anon.ctx.post('/api/auth/sign-in', { data: { email, password: oldPassword } })).status()).toBe(401);

    // The same link can't be used again, even in a fresh page.
    const again = await page.context().newPage();
    await again.goto(link);
    await again.getByLabel('New password', { exact: true }).fill('Another-Phrase-2026!');
    await again.getByLabel('Confirm new password').fill('Another-Phrase-2026!');
    await again.getByRole('button', { name: 'Set password' }).click();
    await expect(again.getByRole('alert')).toBeVisible();
    await again.close();

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('tab', { name: 'Staff' }).click();
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('nav-dashboard').first()).toBeAttached();

    await Promise.all([anon.dispose(), root.dispose(), other.dispose()]);
  });
});
