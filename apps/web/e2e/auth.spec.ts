import { expect, test } from '@playwright/test';
import { Api, ROOT_EMAIL, ROOT_PASSWORD, STATE, openTab, confirmDialog, uid } from './helpers';

async function openSignIn(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('tab', { name: 'Staff' }).click();
}

test.describe('sign-in and accounts', () => {
  test('a wrong password is refused with a plain message', async ({ page }) => {
    await openSignIn(page);
    await page.getByLabel('Email', { exact: true }).fill(ROOT_EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('nav-dashboard')).toHaveCount(0);
  });

  test('a new admin applies, waits for Root, and can sign in once approved', async ({ page, browser }) => {
    const id = uid();
    const email = `new-${id.toLowerCase()}@example.test`;
    const password = 'Fresh-Admin-2026';

    await openSignIn(page);
    await page.getByRole('button', { name: 'Request staff access' }).click();
    await page.getByLabel('Full name').fill(`Neel ${id}`);
    await page.getByLabel('Employee ID').fill(`N-${id}`);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Mobile number').fill('+91 98765 43210');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByRole('status').filter({ hasText: /approve/i })).toBeVisible();

    // The form switches back to sign-in. Signing in before approval says why, and only after the password is right.
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('waiting for a Root admin');

    // Root approves the account on the Identity Access page.
    const rootCtx = await browser.newContext({ storageState: STATE.root });
    const root = await rootCtx.newPage();
    await openTab(root, 'users');
    const row = root.getByTestId('user-row').filter({ hasText: email });
    await row.getByRole('button', { name: 'Approve' }).click();
    await confirmDialog(root);
    await expect(row).toContainText('Active');
    await rootCtx.close();

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('nav-dashboard').first()).toBeAttached();
  });

  test('a suspended admin is signed out of an open session at once (M7)', async ({ page }) => {
    const id = uid();
    const email = `sus-${id.toLowerCase()}@example.test`;
    const anon = await Api.anonymous();
    await anon.ok('post', '/api/auth/sign-up', { name: `Sam ${id}`, employeeId: `S-${id}`, email, mobileNumber: '+919876543210', password: 'Suspend-Me-2026' });
    const root = await Api.root();
    const { users } = await root.ok<{ users: { id: string; email: string }[] }>('get', '/api/users');
    const user = users.find((u) => u.email === email)!;
    await root.ok('patch', `/api/users/${user.id}/approval`, { approved: true });

    await openSignIn(page);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill('Suspend-Me-2026');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('nav-dashboard').first()).toBeAttached();

    await root.ok('patch', `/api/users/${user.id}/approval`, { approved: false });
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible({ timeout: 10_000 });
    await Promise.all([anon.dispose(), root.dispose()]);
  });

  test('sign out returns to the home page and ends the session', async ({ browser }, testInfo) => {
    test.skip((testInfo.project.use.viewport?.width ?? 1280) < 1024, 'The sidebar shows from desktop width; screen-fixes.spec checks signing out from the phone menu.');
    // Its own session: signing out the shared Root session would sign out every other test.
    const api = await Api.signedIn(ROOT_EMAIL, ROOT_PASSWORD);
    const ctx = await browser.newContext({ storageState: await api.ctx.storageState() });
    const page = await ctx.newPage();
    await page.goto('/');
    // The sidebar opens on hover (or keyboard focus) to show the account controls.
    await page.getByRole('complementary').hover();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    const me = await page.request.get('/api/auth/me');
    expect(me.status()).toBe(401);
    await ctx.close();
    await api.dispose();
  });
});

test('keyboard users can reach the sign-out button in the sidebar', async ({ browser }, testInfo) => {
  test.skip((testInfo.project.use.viewport?.width ?? 1280) < 1024, 'The sidebar shows from desktop width; screen-fixes.spec checks signing out from the phone menu.');
  const api = await Api.root();
  const ctx = await browser.newContext({ storageState: await api.ctx.storageState() });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByTestId('nav-dashboard').filter({ visible: true }).focus();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await ctx.close();
  await api.dispose();
});
