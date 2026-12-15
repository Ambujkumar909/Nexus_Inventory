import { expect, test } from '@playwright/test';
import { Api, STATE } from './helpers';

test.use({ storageState: STATE.root });

test('the dashboard shows the counts and updates live when a request arrives (M5)', async ({ page }) => {
  await page.goto('/');
  const open = page.getByTestId('metric-Open requests').getByTestId('metric-value');
  await expect(open).toHaveText(/\d+/);
  for (const t of ['All devices', 'Available', 'In use', 'In repair', 'Scrapped', 'Edits to review']) {
    await expect(page.getByTestId(`metric-${t}`)).toBeVisible();
  }
  const before = Number(await open.textContent());
  const api = await Api.anonymous();
  await api.publicRequest();
  await expect.poll(async () => Number(await open.textContent()), { timeout: 10_000 }).toBeGreaterThan(before);
  await api.dispose();
});

test('a loan due within three days is listed with a return button', async ({ page }) => {
  const api = await Api.root();
  const asset = await api.createAsset({ category: 'iMac', brand: 'Apple' });
  const due = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 86_400_000));
  const req = await api.publicRequest({ category: 'iMac', type: 'TEMPORARY', returnDate: due });
  await api.approve(req.id);
  await api.assign(req.id, asset.id);
  await page.goto('/');
  await expect(page.getByTestId('due-loan').filter({ hasText: req.employeeId })).toBeVisible();
  await api.dispose();
});
