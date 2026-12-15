import { expect, test } from '@playwright/test';
import { Api, STATE, confirmDialog, openTab } from './helpers';

test.describe('Admin role', () => {
  test.use({ storageState: STATE.admin });

  test('sees only admin pages, and no Root controls', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('nav-dashboard').first()).toBeAttached();
    for (const tab of ['inventory', 'requests', 'loans', 'history', 'scrap']) await expect(page.getByTestId(`nav-${tab}`).first()).toBeAttached();
    await expect(page.getByTestId('nav-revisions')).toHaveCount(0);
    await expect(page.getByTestId('nav-users')).toHaveCount(0);

    await openTab(page, 'inventory');
    await expect(page.getByRole('button', { name: 'Register Asset' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Import CSV' })).toHaveCount(0);
  });

  test('can approve a request, assign it and accept its return', async ({ page }) => {
    const root = await Api.root();
    const asset = await root.createAsset({ category: 'PC', brand: 'HP' });
    const pending = await root.publicRequest({ category: 'PC' });
    const req = await root.publicRequest({ category: 'PC' });
    await root.approve(req.id);

    await openTab(page, 'requests');
    await page.getByPlaceholder(/search/i).first().fill(pending.employeeId);
    await expect(page.getByTestId('queue-row').filter({ hasText: pending.id })).toBeVisible();
    await page.getByRole('button', { name: `Approve ${pending.id}` }).click();
    await confirmDialog(page);
    await expect
      .poll(async () => (await root.ok<{ request: { status: string } }>('get', `/api/reports/requests/${pending.id}`)).request.status)
      .toBe('APPROVED');

    await page.getByPlaceholder(/search/i).first().fill(req.employeeId);
    await page.getByTestId('queue-row').filter({ hasText: req.id }).getByRole('button', { name: 'Assign' }).click();
    await page.getByPlaceholder(/search/i).first().fill(asset.service_id);
    await page.getByTestId('asset-row').filter({ hasText: asset.service_id }).getByRole('button', { name: 'Assign' }).click();
    await confirmDialog(page);

    await page.getByPlaceholder(/search/i).first().fill(req.employeeId);
    await page.getByTestId('queue-row').filter({ hasText: req.id }).getByRole('button', { name: 'Return' }).click();
    await confirmDialog(page);
    // The dialog closes as soon as the return is sent, so wait for the server to record it.
    await expect
      .poll(async () => (await root.ok<{ request: { status: string } }>('get', `/api/reports/requests/${req.id}`)).request.status)
      .toBe('RETURNED');
    await root.dispose();
  });

  test('the API refuses every Root-only action for an admin', async ({ page }) => {
    const root = await Api.root();
    const asset = await root.createAsset();
    const h = { 'x-requested-with': 'nexus' };
    const checks: [string, string, unknown][] = [
      ['post', '/api/assets', { brand: 'X', model: 'Y', category: 'Laptop', serialNumber: 'S', serviceId: 'T', purchaseDate: '2024-01-01' }],
      ['post', `/api/assets/${asset.id}/scrap`, {}],
      ['post', '/api/assets/import', { csv: 'a' }],
      ['get', '/api/users', undefined],
    ];
    for (const [method, url, data] of checks) {
      const res = method === 'get' ? await page.request.get(url) : await page.request.post(url, { data, headers: h });
      expect(res.status(), `${method} ${url}`).toBe(403);
    }
    await root.dispose();
  });
});

test.describe('signed-out visitor', () => {
  test('cannot read any admin data', async ({ request }) => {
    for (const url of ['/api/assets', '/api/reports/requests', '/api/reports/dashboard', '/api/users', '/api/events']) {
      expect((await request.get(url)).status(), url).toBe(401);
    }
  });
});
