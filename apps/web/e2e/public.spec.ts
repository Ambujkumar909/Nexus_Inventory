import { expect, test } from '@playwright/test';
import { Api, inDays, uid } from './helpers';

test.describe('public portal', () => {
  test('an employee sends a request and tracks it with request ID and employee ID', async ({ page }) => {
    const emp = `E-${uid()}`;
    await page.goto('/');
    await page.getByRole('form', { name: 'Request a device' }).getByLabel('Employee ID').fill(emp);
    await page.getByLabel('Name', { exact: true }).fill('Riya Sen');
    await page.getByRole('form', { name: 'Request a device' }).getByLabel('Work email').fill(`${emp.toLowerCase()}@example.test`);
    await page.getByLabel('Device type').selectOption('Monitor');
    await page.getByRole('radio', { name: 'Permanent' }).click();
    await page.getByLabel('Reason').fill('Second screen for design work');
    await page.getByRole('button', { name: 'Send request' }).click();

    const done = page.getByTestId('request-submitted');
    await expect(done).toBeVisible();
    const id = (await done.textContent())!.match(/REQ-\d{6}/)![0];

    // The tracking form is filled in for them.
    await expect(page.getByRole('form', { name: 'Track a request' }).getByLabel('Request ID')).toHaveValue(id);
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    const tracked = page.getByTestId('tracked-request');
    await expect(tracked).toContainText(id);
    await expect(tracked).toContainText(/pending/i);
  });

  test('tracking with the wrong employee ID shows nothing about the request (L3)', async ({ page }) => {
    const api = await Api.anonymous();
    const req = await api.publicRequest();
    await page.goto('/');
    await page.getByRole('form', { name: 'Track a request' }).getByLabel('Request ID').fill(req.id);
    await page.getByRole('form', { name: 'Track a request' }).getByLabel('Employee ID').fill('SOMEONE-ELSE');
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    await expect(page.getByText('Not found')).toBeVisible();
    await expect(page.getByTestId('tracked-request')).toHaveCount(0);
    await api.dispose();
  });

  test('a temporary request needs a return date, and the form says which field is wrong', async ({ page }) => {
    const emp = `E-${uid()}`;
    await page.goto('/');
    await page.getByRole('form', { name: 'Request a device' }).getByLabel('Employee ID').fill(emp);
    await page.getByLabel('Name', { exact: true }).fill('Riya Sen');
    await page.getByRole('form', { name: 'Request a device' }).getByLabel('Work email').fill(`${emp.toLowerCase()}@example.test`);
    await page.getByRole('radio', { name: 'Temporary' }).click();
    await page.getByLabel('Reason').fill('Short project');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByRole('alert')).toHaveText('A temporary request needs a return date');
    await expect(page.getByTestId('request-submitted')).toHaveCount(0);

    await page.getByLabel('Return date').fill(inDays(14));
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByTestId('request-submitted')).toBeVisible();
  });

  test('a replacement request asks for the tag of the unit being replaced', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('radio', { name: 'Replacement' }).click();
    await expect(page.getByLabel('Asset tag or serial number of the device to replace')).toBeVisible();
  });

  test('request IDs never clash when many are sent at once', async () => {
    const api = await Api.anonymous();
    const ids = await Promise.all(Array.from({ length: 20 }, () => api.publicRequest().then((r) => r.id)));
    expect(new Set(ids).size).toBe(20);
    for (const id of ids) expect(id).toMatch(/^REQ-\d{6}$/);
    await api.dispose();
  });
});
