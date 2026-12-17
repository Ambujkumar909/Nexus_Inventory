import { expect, test } from '@playwright/test';
import { Api, EMPLOYEE_PASSWORD, STATE, addEmployee, employeeSignIn, employeeWithPassword, inDays, linkIn, openTab, waitForEmail } from './helpers';

test.describe('Employee sign-in with a password', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('sign in, send, edit and cancel a request; Root sees it verified; sign out ends the session', async ({ page, browser }) => {
    const root = await Api.root();
    const person = await employeeWithPassword(root);

    // Email is not case-sensitive.
    await employeeSignIn(page, person.email.toUpperCase());
    await expect(page.getByText(`${person.name}, ${person.employee_id}`)).toBeVisible();

    const form = page.getByTestId('new-request-form');
    await form.getByLabel('Device type').selectOption('Monitor');
    await form.getByLabel('Reason').fill('Second screen for design reviews');
    await form.getByRole('button', { name: 'Send request' }).click();
    const card = page.getByTestId('my-request').filter({ hasText: 'Second screen for design reviews' });
    await expect(card).toContainText(/pending/i);
    await expect(card.getByRole('list', { name: 'Progress' })).toBeVisible();
    const requestId = (await card.locator('.tag').first().textContent())!.trim();
    expect(requestId).toMatch(/^REQ-\d{6}$/);

    await card.getByRole('button', { name: 'Edit' }).click();
    const edit = page.getByTestId('edit-request-form');
    await edit.getByLabel('Reason').fill('Second screen for design reviews, 27 inch please');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByTestId('my-request').filter({ hasText: '27 inch please' })).toBeVisible();

    const rootCtx = await browser.newContext({ storageState: STATE.root });
    const rootPage = await rootCtx.newPage();
    await openTab(rootPage, 'requests');
    await rootPage.getByPlaceholder(/search/i).first().fill(person.employee_id);
    await expect(rootPage.getByTestId('queue-row').filter({ hasText: requestId })).toContainText('Verified');
    await rootCtx.close();

    await page.getByTestId('my-request').filter({ hasText: requestId }).getByRole('button', { name: 'Cancel request' }).click();
    await page.getByRole('dialog', { name: 'Cancel request' }).getByTestId('confirm-ok').click();
    await expect(page.getByTestId('my-request').filter({ hasText: requestId })).toContainText(/cancelled/i);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    const res = await page.request.get('/api/employee/me', { headers: { 'x-requested-with': 'nexus' } });
    expect(res.status()).toBe(401);
    await root.dispose();
  });

  test('a temporary request needs a return date; a replacement asks for the old tag', async ({ page }) => {
    const root = await Api.root();
    const person = await employeeWithPassword(root);
    await employeeSignIn(page, person.email);
    const form = page.getByTestId('new-request-form');
    await form.getByRole('radio', { name: 'Temporary' }).click();
    await form.getByLabel('Reason').fill('Short project');
    await form.getByRole('button', { name: 'Send request' }).click();
    await expect(form.getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('my-request')).toHaveCount(0);
    await form.getByLabel('Return date').fill(inDays(14));
    await form.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByTestId('my-request')).toHaveCount(1);

    await form.getByRole('radio', { name: 'Replacement' }).click();
    await expect(form.getByLabel('Asset tag or serial number of the device to replace')).toBeVisible();
    await root.dispose();
  });

  test('change password: the old one stops working, the new one works', async ({ page }) => {
    const root = await Api.root();
    const person = await employeeWithPassword(root);
    await employeeSignIn(page, person.email);
    await page.getByRole('button', { name: /password/i }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    await dialog.getByLabel('Current password').fill(EMPLOYEE_PASSWORD);
    await dialog.getByLabel('New password', { exact: true }).fill('Fresh-Employee-Pass-9');
    await dialog.getByLabel('New password again').fill('Fresh-Employee-Pass-9');
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog).toHaveCount(0);

    const anon = await Api.anonymous();
    expect((await anon.ctx.post('/api/public/employee/sign-in', { data: { email: person.email, password: EMPLOYEE_PASSWORD } })).status()).toBe(401);
    expect((await anon.ctx.post('/api/public/employee/sign-in', { data: { email: person.email, password: 'Fresh-Employee-Pass-9' } })).status()).toBe(204);
    await Promise.all([anon.dispose(), root.dispose()]);
  });

  test('a wrong password, a person with no password and a person who has left are all refused alike', async ({ page }) => {
    const root = await Api.root();
    const person = await employeeWithPassword(root);
    const noPassword = await addEmployee(root);
    const gone = await employeeWithPassword(root);
    await root.ok('post', `/api/employees/${gone.id}/status`, { status: 'LEFT' });

    await page.goto('/#/sign-in');
    const form = page.getByTestId('employee-sign-in');
    const messages: string[] = [];
    for (const [email, password] of [
      [person.email, 'not-the-password'],
      [noPassword.email, EMPLOYEE_PASSWORD],
      [gone.email, EMPLOYEE_PASSWORD],
    ]) {
      await form.getByLabel('Work email').fill(email!);
      await form.getByLabel('Password', { exact: true }).fill(password!);
      // Wait for this attempt's answer, so the alert read below is not the one left from the last try.
      const answered = page.waitForResponse((r) => r.url().endsWith('/api/public/employee/sign-in'));
      await form.getByRole('button', { name: 'Sign in', exact: true }).click();
      await answered;
      await expect(form.getByRole('alert')).toBeVisible();
      messages.push((await form.getByRole('alert').textContent())!);
    }
    expect(new Set(messages).size).toBe(1);
    await expect(page.getByRole('heading', { name: 'My requests' })).toHaveCount(0);
    await root.dispose();
  });

  test('Root sees roles and sets a password from the Employees page', async ({ browser }) => {
    const root = await Api.root();
    const person = await addEmployee(root);
    const ctx = await browser.newContext({ storageState: STATE.root });
    const rootPage = await ctx.newPage();
    await openTab(rootPage, 'employees');
    await rootPage.getByPlaceholder(/search/i).first().fill(person.employee_id);
    const row = rootPage.getByTestId('employee-row').filter({ hasText: person.employee_id });
    await expect(row).toContainText('Employee');
    await expect(row).toContainText('No password yet');
    await row.getByRole('button', { name: /^Set password for/ }).click();
    const dialog = rootPage.getByRole('dialog', { name: 'Set password' });
    await dialog.getByLabel('New password').fill('Set-By-Root-2026');
    await dialog.getByRole('button', { name: 'Set password' }).click();
    await expect(row.getByRole('button', { name: /^Reset password for/ })).toBeVisible();
    await ctx.close();

    const anon = await Api.anonymous();
    expect((await anon.ctx.post('/api/public/employee/sign-in', { data: { email: person.email, password: 'Set-By-Root-2026' } })).status()).toBe(204);
    await Promise.all([anon.dispose(), root.dispose()]);
  });

  test('an emailed sign-in link still works, once', async ({ page, browser }) => {
    test.setTimeout(90_000);
    const root = await Api.root();
    const person = await employeeWithPassword(root);
    const anon = await Api.anonymous();
    await anon.ok('post', '/api/public/employee/sign-in-link', { email: person.email });
    const link = linkIn((await waitForEmail(person.email, 'Your Nexus Inventory sign-in link')).text, '/#/employee');
    await page.goto(link);
    await expect(page.getByText(`${person.name}, ${person.employee_id}`)).toBeVisible();
    await expect(page).toHaveURL(/#\/employee$/);

    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const otherPage = await other.newPage();
    await otherPage.goto(link);
    await expect(otherPage.getByRole('alert')).toBeVisible();
    await other.close();
    await Promise.all([anon.dispose(), root.dispose()]);
  });
});

test.describe('Employees page: add, promote, demote, delete', () => {
  test('an Admin adds someone with a password and makes them Admin; a Root makes them Employee again; an Admin deletes them', async ({ browser }) => {
    const id = Date.now().toString(36).toUpperCase();
    const email = `new-${id.toLowerCase()}@example.test`;
    const name = `Nia ${id}`;

    const adminCtx = await browser.newContext({ storageState: STATE.admin });
    const adminPage = await adminCtx.newPage();
    await openTab(adminPage, 'employees');
    await expect(adminPage.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);
    await adminPage.getByRole('button', { name: 'Add employee' }).click();
    const form = adminPage.getByRole('dialog', { name: 'Add employee' });
    await form.getByLabel('Employee ID').fill(`N-${id}`);
    await form.getByLabel('Full name').fill(name);
    await form.getByLabel('Work email').fill(email);
    await form.getByLabel('First password (optional)').fill(EMPLOYEE_PASSWORD);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toHaveCount(0);

    const anon = await Api.anonymous();
    expect((await anon.ctx.post('/api/public/employee/sign-in', { data: { email, password: EMPLOYEE_PASSWORD } })).status()).toBe(204);

    await adminPage.getByPlaceholder(/search/i).first().fill(`N-${id}`);
    const row = adminPage.getByTestId('employee-row').filter({ hasText: `N-${id}` });
    const roleCell = row.locator('td[data-label="Role"]');
    await expect(roleCell).toHaveText(/^Employee/);
    // An Admin can only make Admins.
    await expect(row.getByLabel(`Change access for ${name}`).locator('option')).toHaveText(['Change access', 'Make Admin']);
    await row.getByLabel(`Change access for ${name}`).selectOption('ADMIN');
    await adminPage.getByRole('dialog', { name: 'Make Admin' }).getByTestId('confirm-ok').click();
    await expect(roleCell).toHaveText(/^Admin/);
    expect((await anon.ctx.post('/api/auth/sign-in', { data: { email, password: EMPLOYEE_PASSWORD } })).status()).toBe(200);
    await expect(row.getByRole('button', { name: /^Delete / })).toHaveCount(0);

    const rootCtx = await browser.newContext({ storageState: STATE.root });
    const rootPage = await rootCtx.newPage();
    await openTab(rootPage, 'employees');
    await rootPage.getByPlaceholder(/search/i).first().fill(`N-${id}`);
    const rootRow = rootPage.getByTestId('employee-row').filter({ hasText: `N-${id}` });
    await rootRow.getByLabel(`Change access for ${name}`).selectOption('EMPLOYEE');
    await rootPage.getByRole('dialog', { name: 'Make Employee' }).getByTestId('confirm-ok').click();
    await expect(rootRow.locator('td[data-label="Role"]')).toHaveText(/^Employee/);
    expect((await anon.ctx.post('/api/auth/sign-in', { data: { email, password: EMPLOYEE_PASSWORD } })).status()).toBe(401);
    await rootCtx.close();

    await adminPage.reload();
    await openTab(adminPage, 'employees');
    await adminPage.getByPlaceholder(/search/i).first().fill(`N-${id}`);
    await row.getByRole('button', { name: /^Delete / }).click();
    await adminPage.getByRole('dialog', { name: 'Delete employee' }).getByTestId('confirm-ok').click();
    await expect(row).toHaveCount(0);
    expect((await anon.ctx.post('/api/public/employee/sign-in', { data: { email, password: EMPLOYEE_PASSWORD } })).status()).toBe(401);
    await adminCtx.close();
    await anon.dispose();
  });

  test('the admin console has no My requests link; it lives behind employee sign-in', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: STATE.root });
    const page = await ctx.newPage();
    await openTab(page, 'dashboard');
    await expect(page.getByRole('link', { name: 'My requests' })).toHaveCount(0);
    await ctx.close();
  });
});
