import { expect, test } from '@playwright/test';
import { Api, STATE, addEmployee, confirmDialog, confirmNamed, inDays, openTab, uid, waitForEmail } from './helpers';

test.describe('Root: directory, offboarding, accessories, bulk actions and the audit log', () => {
  test.use({ storageState: STATE.root });
  test.describe.configure({ timeout: 90_000 });

  test('add, edit, mark as left and import employees', async ({ page }) => {
    const id = uid();
    await openTab(page, 'employees');
    await page.getByRole('button', { name: 'Add employee' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Employee ID').fill(`D-${id}`);
    await dialog.getByLabel('Name').fill(`Dana ${id}`);
    await dialog.getByLabel('Email').fill(`dana-${id.toLowerCase()}@example.test`);
    await dialog.getByLabel(/Department/).fill('Finance');
    await dialog.getByRole('button', { name: /save|add/i }).last().click();
    await expect(dialog).toBeHidden();

    await page.getByLabel('Search employees').fill(`D-${id}`);
    const row = page.getByTestId('employee-row').filter({ hasText: `Dana ${id}` });
    await expect(row).toContainText('Finance');
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByLabel(/Department/).fill('Legal');
    await page.getByRole('dialog').getByRole('button', { name: /save/i }).click();
    await expect(row).toContainText('Legal');
    // The list shows people who work here by default; show everyone so the row stays.
    await page.getByLabel('Status').selectOption('ALL');
    await row.getByRole('button', { name: 'Mark as left' }).click();
    await confirmNamed(page, 'Mark as left');
    await expect(row.getByRole('button', { name: 'Mark as active' })).toBeVisible();

    // A duplicate email in the same file is reported, not imported twice.
    const csv = `Employee ID,Name,Email,Department\nI-${id}-1,Ira ${id},ira-${id.toLowerCase()}@example.test,Ops\nI-${id}-2,Ivo ${id},IRA-${id.toLowerCase()}@example.test,Ops\n`;
    await page.getByTestId('employee-csv-input').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByTestId('employee-import-summary')).toBeVisible();
    await expect(page.getByTestId('employee-import-summary')).toContainText('1');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
    await page.getByLabel('Search employees').fill(`I-${id}`);
    await expect(page.getByTestId('employee-row')).toHaveCount(1);
  });

  test('offboard someone: open requests close, a return and a lost unit are recorded, then it completes', async ({ page }) => {
    const api = await Api.root();
    const person = await addEmployee(api);
    const laptop = await api.createAsset({ category: 'Laptop' });
    const phone = await api.createAsset({ category: 'Mobiles', brand: 'Apple', model: `iPhone ${uid()}` });
    const out1 = await api.publicRequest({ employeeId: person.employee_id, name: person.name, category: 'Laptop' });
    await api.approve(out1.id);
    await api.assign(out1.id, laptop.id);
    const out2 = await api.publicRequest({ employeeId: person.employee_id, name: person.name, category: 'Mobiles' });
    await api.approve(out2.id);
    await api.assign(out2.id, phone.id);
    const pending = await api.publicRequest({ employeeId: person.employee_id, name: person.name, category: 'Monitor' });

    await openTab(page, 'offboarding');
    await page.getByRole('button', { name: 'Start offboarding' }).click();
    const form = page.getByRole('dialog', { name: 'Start offboarding' });
    await form.getByLabel('Employee ID').fill(person.employee_id);
    await form.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(form).toBeHidden();
    // The checklist opens on its own once it starts.
    const detail = page.getByRole('dialog', { name: `Offboarding ${person.name}` });
    await expect(detail.getByTestId('checklist-item')).toHaveCount(2);

    // The pending request was closed, and the public form now refuses this person.
    const { request } = await api.ok<{ request: { status: string } }>('get', `/api/reports/requests/${pending.id}`);
    expect(request.status).toBe('REJECTED');
    const anon = await Api.anonymous();
    const refused = await anon.ctx.post('/api/public/requests', {
      data: { employeeId: person.employee_id, name: person.name, email: person.email, type: 'PERMANENT', category: 'Mouse', reason: 'Spare', returnDate: null },
    });
    expect(refused.status()).toBe(409);
    await anon.dispose();

    // Close it and open it again from the list.
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await page.getByTestId('offboarding-row').filter({ hasText: person.employee_id }).getByRole('button', { name: 'Open checklist' }).click();
    await expect(detail.getByTestId('checklist-item')).toHaveCount(2);
    await expect(detail.getByRole('button', { name: 'Complete' })).toBeDisabled();

    await detail.getByTestId('checklist-item').filter({ hasText: laptop.service_id }).getByRole('button', { name: 'Accept return' }).click();
    await confirmNamed(page, 'Accept return', { text: 'All fine' });
    await expect(detail.getByTestId('checklist-item').filter({ hasText: laptop.service_id })).toContainText(/returned/i);
    await detail.getByTestId('checklist-item').filter({ hasText: phone.service_id }).getByRole('button', { name: 'Mark lost' }).click();
    await confirmNamed(page, 'Mark as lost', { text: 'Left on a train' });
    await expect(detail.getByRole('button', { name: 'Complete' })).toBeEnabled();
    await detail.getByRole('button', { name: 'Complete' }).click();
    await confirmNamed(page, 'Complete offboarding');

    await expect.poll(async () => (await findOffboarding(api, person.employee_id)).status).toBe('COMPLETED');
    const { items } = await api.ok<{ items: { id: string; status: string }[] }>('get', `/api/employees?q=${encodeURIComponent(person.employee_id)}`);
    expect(items.find((e) => e.id === person.id)?.status).toBe('LEFT');
    const lost = await api.ok<{ asset: { status: string } }>('get', `/api/assets/${phone.id}`);
    expect(lost.asset.status).toBe('SCRAP');
    await api.dispose();
  });

  test('link a charger to a laptop; it goes out and comes back with it, and both timelines show it', async ({ page }) => {
    const api = await Api.root();
    const laptop = await api.createAsset({ category: 'Laptop' });
    const charger = await api.createAsset({ category: 'Charger', brand: 'Dell', model: `65W ${uid()}` });

    await openTab(page, 'inventory');
    await page.getByPlaceholder(/search/i).first().fill(laptop.service_id);
    await page.getByTestId('asset-row').filter({ hasText: laptop.service_id }).getByRole('button', { name: `Details of ${laptop.service_id}` }).click();
    const profile = page.getByTestId('asset-profile');
    await profile.getByLabel('Find an accessory to link').fill(charger.service_id);
    await profile.getByRole('button', { name: 'Find' }).click();
    await profile.getByText(charger.service_id).locator('xpath=ancestor::div[1]').getByRole('button', { name: 'Link' }).click();
    await expect(profile.getByTestId('accessories').locator('li').filter({ hasText: charger.service_id })).toBeVisible();
    await expect(profile.getByTestId('timeline')).toContainText('Device added');
    await page.keyboard.press('Escape');

    const req = await api.publicRequest({ category: 'Laptop' });
    await api.approve(req.id);
    await api.assign(req.id, laptop.id);
    expect((await api.ok<{ asset: { status: string } }>('get', `/api/assets/${charger.id}`)).asset.status).toBe('ASSIGNED');

    await page.getByPlaceholder(/search/i).first().fill(charger.service_id);
    await page.getByTestId('asset-row').filter({ hasText: charger.service_id }).getByRole('button', { name: `Details of ${charger.service_id}` }).click();
    await expect(page.getByTestId('timeline')).toContainText('Linked to a main device');
    await expect(page.getByTestId('timeline')).toContainText(/Handed out/);
    await page.keyboard.press('Escape');

    await api.ok('post', `/api/requests/${req.id}/return`, {});
    expect((await api.ok<{ asset: { status: string } }>('get', `/api/assets/${charger.id}`)).asset.status).toBe('AVAILABLE');
    await api.dispose();
  });

  test('bulk approve, bulk return into repair and bulk scrap', async ({ page }) => {
    const api = await Api.root();
    const tag = uid();
    const name = `Bulk ${tag}`;
    // Loans are temporary requests that are out.
    const a = await api.publicRequest({ category: 'Mouse', name, type: 'TEMPORARY', returnDate: inDays(7) });
    const b = await api.publicRequest({ category: 'Mouse', name, type: 'TEMPORARY', returnDate: inDays(7) });

    await openTab(page, 'requests');
    await page.getByPlaceholder(/search/i).first().fill(name);
    await expect(page.getByTestId('queue-row')).toHaveCount(2);
    await page.getByRole('checkbox', { name: `Select ${a.id}` }).check();
    await page.getByRole('checkbox', { name: `Select ${b.id}` }).check();
    await expect(page.getByTestId('bulk-bar')).toContainText('2');
    await page.getByRole('button', { name: 'Approve selected' }).click();
    await confirmDialog(page);
    await expect(page.getByTestId('queue-row').filter({ hasText: a.id })).toContainText(/approved/i);
    await expect(page.getByTestId('queue-row').filter({ hasText: b.id })).toContainText(/approved/i);

    const m1 = await api.createAsset({ category: 'Mouse', brand: `Brand${tag}` });
    const m2 = await api.createAsset({ category: 'Mouse', brand: `Brand${tag}` });
    await api.assign(a.id, m1.id);
    await api.assign(b.id, m2.id);

    await openTab(page, 'loans');
    await page.getByLabel('Search loans').fill(name);
    await expect(page.getByTestId('loan-row')).toHaveCount(2);
    await page.getByRole('checkbox', { name: 'Select all loans on this page' }).check();
    await page.getByRole('button', { name: 'Accept returns' }).click();
    await confirmDialog(page, { text: 'Scroll wheel sticks', check: true });
    await expect(page.getByTestId('loan-row')).toHaveCount(0);

    await openTab(page, 'inventory');
    await page.getByPlaceholder(/search/i).first().fill(`Brand${tag}`);
    await expect(page.getByTestId('asset-row')).toHaveCount(2);
    await expect(page.getByTestId('asset-row').first()).toContainText(/repair|maintenance/i);
    await page.getByRole('checkbox', { name: `Select ${m1.service_id}` }).check();
    await page.getByRole('checkbox', { name: `Select ${m2.service_id}` }).check();
    await page.getByRole('button', { name: 'Scrap selected' }).click();
    await confirmDialog(page, { text: 'Worn out' });
    await expect.poll(async () => (await api.ok<{ asset: { status: string } }>('get', `/api/assets/${m2.id}`)).asset.status).toBe('SCRAP');
    await api.dispose();
  });

  test('the audit log shows who changed what, and the email list shows what was sent', async ({ page }) => {
    const api = await Api.root();
    const person = await addEmployee(api);
    await api.ok('patch', `/api/employees/${person.id}`, { employeeId: person.employee_id, name: person.name, email: person.email, department: 'Research' });
    const req = await api.publicRequest({ category: 'Headset', employeeId: person.employee_id, name: person.name });
    await api.approve(req.id);
    // Status emails go to the address on the request.
    await waitForEmail(`${person.employee_id.toLowerCase()}@example.test`, `request ${req.id} is approved`);

    await openTab(page, 'activity');
    await page.getByLabel('What changed').selectOption('employees');
    const rows = page.getByTestId('audit-row').filter({ hasText: person.name });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Employee added to the directory' })).toBeVisible();
    const edit = rows.filter({ hasText: 'Employee details changed' });
    await edit.click();
    await expect(edit).toContainText('Design → Research');

    await page.getByRole('tab', { name: 'Emails' }).click();
    const sent = page.getByTestId('email-row').filter({ hasText: `${person.employee_id.toLowerCase()}@example.test` });
    await expect(sent.filter({ hasText: req.id })).toContainText('SENT');
    await api.dispose();
  });
});

test.describe('Admin role on the new pages', () => {
  test.use({ storageState: STATE.admin });

  test('sees the directory and offboarding read-only, no audit log, and can approve in bulk but not scrap', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('nav-employees').first()).toBeAttached();
    await expect(page.getByTestId('nav-offboarding').first()).toBeAttached();
    await expect(page.getByTestId('nav-activity')).toHaveCount(0);

    await openTab(page, 'employees');
    await expect(page.getByRole('heading', { name: 'Employees' })).toBeVisible();
    // Admins add people; import, edit and leaving stay with Roots.
    await expect(page.getByRole('button', { name: 'Add employee' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);

    await openTab(page, 'offboarding');
    await expect(page.getByRole('button', { name: 'Start offboarding' })).toHaveCount(0);

    await openTab(page, 'requests');
    await expect(page.getByRole('checkbox', { name: 'Select all pending on this page' })).toBeVisible();
    await openTab(page, 'inventory');
    await expect(page.getByRole('button', { name: 'Scrap selected' })).toHaveCount(0);

    for (const [method, url] of [
      ['get', '/api/audit'],
      ['get', '/api/emails'],
      // Admins add people (POST /api/employees); import, edit and leaving stay with Roots.
      ['post', '/api/employees/import'],
      ['patch', '/api/employees/00000000-0000-4000-8000-000000000000'],
      ['post', '/api/employees/00000000-0000-4000-8000-000000000000/status'],
      ['post', '/api/offboardings'],
      ['post', '/api/bulk/scrap'],
    ] as const) {
      const res = await page.request[method](url, { data: method === 'get' ? undefined : {}, headers: { 'x-requested-with': 'nexus' } });
      expect(res.status(), `${method} ${url}`).toBe(403);
    }
  });
});

async function findOffboarding(api: Api, employeeId: string) {
  const { items } = await api.ok<{ items: { id: string; employee_id: string; status: string }[] }>('get', '/api/offboardings?pageSize=100');
  const hit = items.find((r) => r.employee_id === employeeId);
  expect(hit, `offboarding for ${employeeId}`).toBeTruthy();
  return hit!;
}
