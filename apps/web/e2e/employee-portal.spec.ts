import { expect, test } from '@playwright/test';
import { Api, STATE, addEmployee, linkIn, openTab, waitForEmail } from './helpers';

test.describe('Employee sign-in with an emailed link', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  // Email goes out every few seconds, so these wait for it.
  test.describe.configure({ timeout: 90_000 });

  test('ask for a link, sign in, send, edit and cancel a request; the link works only once', async ({ page, browser }) => {
    const root = await Api.root();
    const person = await addEmployee(root);

    await page.goto('/');
    await page.getByRole('button', { name: 'My requests' }).click();
    await page.getByTestId('ask-for-link').getByLabel('Work email').fill(person.email.toUpperCase());
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    // The same answer whether or not the email is known, so the form can't be used to find people.
    await expect(page.getByRole('status').filter({ hasText: 'If that email is in the employee directory' })).toBeVisible();

    const mail = await waitForEmail(person.email, 'Your Nexus Inventory sign-in link');
    const link = linkIn(mail.text, '/#/employee');
    await page.goto(link);
    await expect(page.getByText(`${person.name} · ${person.employee_id}`)).toBeVisible();
    // The token leaves the address bar once it is used.
    await expect(page).toHaveURL(/#\/employee$/);

    const form = page.getByTestId('new-request-form');
    await form.getByLabel('Device type').selectOption('Monitor');
    await form.getByLabel('Reason').fill('Second screen for design reviews');
    await form.getByRole('button', { name: 'Send request' }).click();
    const card = page.getByTestId('my-request').filter({ hasText: 'Second screen for design reviews' });
    await expect(card).toContainText(/pending/i);
    const requestId = (await card.locator('p.font-mono').first().textContent())!.trim();

    await card.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByTestId('edit-request-form');
    await edit.getByLabel('Reason').fill('Second screen for design reviews, 27 inch please');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByTestId('my-request').filter({ hasText: '27 inch please' })).toBeVisible();

    // Root sees the request with the person's directory name and the verified mark.
    const rootCtx = await browser.newContext({ storageState: STATE.root });
    const rootPage = await rootCtx.newPage();
    await openTab(rootPage, 'requests');
    await rootPage.getByPlaceholder(/search/i).first().fill(person.employee_id);
    await expect(rootPage.getByTestId('queue-row').filter({ hasText: requestId })).toContainText('Verified');
    await rootCtx.close();

    await page.getByTestId('my-request').filter({ hasText: requestId }).getByRole('button', { name: 'Cancel request' }).click();
    await page.getByRole('dialog', { name: 'Cancel request' }).getByTestId('confirm-ok').click();
    await expect(page.getByTestId('my-request').filter({ hasText: requestId })).toContainText(/cancelled/i);

    // A second browser with the same link is refused: each link works once.
    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const otherPage = await other.newPage();
    await otherPage.goto(link);
    await expect(otherPage.getByRole('alert')).toBeVisible();
    await expect(otherPage.getByTestId('ask-for-link')).toBeVisible();
    await other.close();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByTestId('ask-for-link')).toBeVisible();
    const res = await page.request.get('/api/employee/me', { headers: { 'x-requested-with': 'nexus' } });
    expect(res.status()).toBe(401);
    await root.dispose();
  });

  test('a person who has left gets no link, and an unknown email gets the same answer', async ({ page }) => {
    const root = await Api.root();
    const person = await addEmployee(root);
    await root.ok('post', `/api/employees/${person.id}/status`, { status: 'LEFT' });
    await page.goto('/#/employee');
    await page.getByTestId('ask-for-link').getByLabel('Work email').fill(person.email);
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'If that email is in the employee directory' })).toBeVisible();
    await expect(waitForEmail(person.email, 'sign-in link')).rejects.toThrow(/No email/);
    await root.dispose();
  });
});
