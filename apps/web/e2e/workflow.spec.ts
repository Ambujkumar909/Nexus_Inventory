import { expect, test } from '@playwright/test';
import { Api, STATE, confirmDialog, inDays, openTab, uid } from './helpers';

test.describe('Root: request to return to scrap', () => {
  test.use({ storageState: STATE.root });

  test('register a unit through the form', async ({ page }) => {
    const id = uid();
    await openTab(page, 'inventory');
    await page.getByRole('button', { name: 'Add device' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Device type').selectOption('Monitor');
    await dialog.getByLabel('Brand').fill('LG');
    await dialog.getByLabel('Model').fill(`UltraFine ${id}`);
    await dialog.getByLabel('Serial number').fill(`SN-${id}`);
    await dialog.getByLabel('Asset tag').fill(`TAG-${id}`);
    await dialog.getByLabel(/Specs/).fill('27 inch, 4K');
    await dialog.getByLabel(/Purchase date/).fill('2025-01-15');
    await dialog.getByRole('button', { name: 'Save device' }).click();
    await expect(dialog).toBeHidden();
    await page.getByPlaceholder(/search/i).first().fill(`TAG-${id}`);
    await expect(page.getByTestId('asset-row').filter({ hasText: `TAG-${id}` })).toBeVisible();
  });

  test('a duplicate serial number is refused (C3)', async ({ page }) => {
    const api = await Api.root();
    const existing = await api.createAsset();
    await openTab(page, 'inventory');
    await page.getByRole('button', { name: 'Add device' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Brand').fill('Dell');
    await dialog.getByLabel('Model').fill('Copy');
    await dialog.getByLabel('Serial number').fill(existing.serial_number.toLowerCase());
    await dialog.getByLabel('Asset tag').fill(`TAG-${uid()}`);
    await dialog.getByLabel(/Purchase date/).fill('2025-01-15');
    await dialog.getByRole('button', { name: 'Save device' }).click();
    await expect(page.getByText(/serial/i).filter({ hasText: /already/i }).first()).toBeVisible();
    await api.dispose();
  });

  test('approve, assign a matching unit, track it, accept the return into repair, finish repair, then scrap', async ({ page, browser }) => {
    const api = await Api.root();
    const asset = await api.createAsset({ category: 'Keyboard', brand: 'Logitech' });
    const req = await api.publicRequest({ category: 'Keyboard' });

    await openTab(page, 'requests');
    await page.getByPlaceholder(/search/i).first().fill(req.employeeId);
    const row = page.getByTestId('queue-row').filter({ hasText: req.id });
    await row.getByRole('button', { name: `Approve ${req.id}` }).click();
    await confirmDialog(page);
    await row.getByRole('button', { name: 'Assign' }).click();

    // The inventory opens locked to the request's category (M2).
    await expect(page.getByTestId('assign-banner')).toContainText(req.id);
    await page.getByPlaceholder(/search/i).first().fill(asset.service_id);
    const unit = page.getByTestId('asset-row').filter({ hasText: asset.service_id });
    await unit.getByRole('button', { name: 'Assign' }).click();
    await confirmDialog(page);
    await expect(page.getByRole('heading', { name: 'Requests', exact: true })).toBeVisible();

    // The employee sees it assigned.
    const pub = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const pubPage = await pub.newPage();
    await pubPage.goto('/');
    await pubPage.getByRole('form', { name: 'Track a request' }).getByLabel('Request ID').fill(req.id);
    await pubPage.getByRole('form', { name: 'Track a request' }).getByLabel('Employee ID').fill(req.employeeId);
    await pubPage.getByRole('button', { name: 'Track', exact: true }).click();
    await expect(pubPage.getByTestId('tracked-request')).toContainText(/assigned/i);
    // The public page shows the status only: no unit tag, no full name (L3).
    await expect(pubPage.getByTestId('tracked-request')).not.toContainText(asset.service_id);
    await expect(pubPage.getByTestId('tracked-request')).not.toContainText(req.name);
    await pub.close();

    // Return it with a note, straight to repair.
    await page.getByPlaceholder(/search/i).first().fill(req.employeeId);
    await page.getByTestId('queue-row').filter({ hasText: req.id }).getByRole('button', { name: 'Return' }).click();
    await confirmDialog(page, { text: 'Key cap missing', check: true });

    await openTab(page, 'inventory');
    await page.getByLabel('Status').selectOption('MAINTENANCE');
    await page.getByPlaceholder(/search/i).first().fill(asset.service_id);
    const inRepair = page.getByTestId('asset-row').filter({ hasText: asset.service_id });
    await expect(inRepair).toBeVisible();
    await inRepair.getByRole('button', { name: `Finish repair of ${asset.service_id}` }).click();
    await confirmDialog(page);

    await page.getByLabel('Status').selectOption('AVAILABLE');
    const back = page.getByTestId('asset-row').filter({ hasText: asset.service_id });
    await expect(back).toBeVisible();
    await back.getByRole('button', { name: `Scrap ${asset.service_id}` }).click();
    await confirmDialog(page, { text: 'End of life' });

    await openTab(page, 'scrap');
    await expect(page.getByTestId('scrap-row').filter({ hasText: asset.service_id })).toBeVisible();

    await openTab(page, 'history');
    const hist = page.getByTestId('history-row').filter({ hasText: req.employeeId });
    await expect(hist).toBeVisible();
    await hist.getByRole('button').first().click();
    await expect(page.getByRole('dialog')).toContainText('Key cap missing');
    await api.dispose();
  });

  test('scrapping an assigned unit closes its loan (M3)', async ({ page }) => {
    const api = await Api.root();
    const asset = await api.createAsset({ category: 'Mouse' });
    const req = await api.publicRequest({ category: 'Mouse' });
    await api.approve(req.id);
    await api.assign(req.id, asset.id);

    await openTab(page, 'inventory');
    await page.getByLabel('Status').selectOption('ASSIGNED');
    await page.getByPlaceholder(/search/i).first().fill(asset.service_id);
    await page.getByTestId('asset-row').filter({ hasText: asset.service_id }).getByRole('button', { name: `Scrap ${asset.service_id}` }).click();
    await expect(page.getByRole('dialog')).toContainText(/loan/i);
    await confirmDialog(page);

    // The dialog closes as soon as the scrap is sent, so wait for the server to record it.
    await expect.poll(async () => (await api.ok<{ request: { status: string } }>('get', `/api/reports/requests/${req.id}`)).request.status).toBe('RETURNED');
    await api.dispose();
  });

  test('reject a request with a reason, and it moves out of the queue', async ({ page }) => {
    const api = await Api.root();
    const req = await api.publicRequest();
    await openTab(page, 'requests');
    await page.getByPlaceholder(/search/i).first().fill(req.employeeId);
    await page.getByTestId('queue-row').filter({ hasText: req.id }).getByRole('button', { name: `Reject ${req.id}` }).click();
    await confirmDialog(page, { text: 'Budget freeze' });
    await expect(page.getByTestId('queue-row').filter({ hasText: req.id })).toHaveCount(0);
    await page.getByLabel(/Show rejected/).check();
    await expect(page.getByTestId('queue-row').filter({ hasText: req.id })).toContainText(/rejected/i);
    await api.dispose();
  });

  test('a temporary loan shows on Active Loans and is returned from there', async ({ page }) => {
    const api = await Api.root();
    const asset = await api.createAsset({ category: 'Mobiles', brand: 'Samsung' });
    const req = await api.publicRequest({ category: 'Mobiles', type: 'TEMPORARY', returnDate: inDays(2) });
    await api.approve(req.id);
    await api.assign(req.id, asset.id);

    await openTab(page, 'loans');
    const loan = page.getByTestId('loan-row').filter({ hasText: req.employeeId });
    await expect(loan).toContainText(asset.service_id);
    await loan.getByRole('button').last().click();
    await confirmDialog(page);
    await expect(loan).toHaveCount(0);
    await api.dispose();
  });

  test('history exports a CSV of every matching record', async ({ page }) => {
    await openTab(page, 'history');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
    const text = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString('utf8'));
    expect(text.split('\n')[0]).toContain('Request ID');
  });
});
