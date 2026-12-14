import { expect, test } from '@playwright/test';
import { Api, STATE, confirmDialog, openTab, uid } from './helpers';

test('an admin proposes an edit, and it changes the unit only after Root applies it', async ({ browser }) => {
  const root = await Api.root();
  const asset = await root.createAsset({ brand: 'Lenovo' });
  const newModel = `ThinkPad ${uid()}`;

  const adminCtx = await browser.newContext({ storageState: STATE.admin });
  const admin = await adminCtx.newPage();
  await openTab(admin, 'inventory');
  await admin.getByPlaceholder(/search/i).first().fill(asset.service_id);
  await admin.getByRole('button', { name: `Edit ${asset.service_id}` }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('Model').fill(newModel);
  await dialog.getByLabel(/Date of Purchase/).fill('2023-03-03');
  await dialog.getByRole('button', { name: 'Send for Review' }).click();
  await expect(dialog).toBeHidden();
  await adminCtx.close();

  let { asset: before } = await root.ok<{ asset: { model: string } }>('get', `/api/assets/${asset.id}`);
  expect(before.model).not.toBe(newModel);

  const rootCtx = await browser.newContext({ storageState: STATE.root });
  const page = await rootCtx.newPage();
  await openTab(page, 'revisions');
  const row = page.getByTestId('revision-row').filter({ hasText: asset.service_id });
  await expect(row).toContainText(newModel);
  await expect(row).toContainText('2023-03-03'.slice(0, 4));
  await row.getByRole('button', { name: /Apply/ }).click();
  await confirmDialog(page);
  await expect(row).toHaveCount(0);

  ({ asset: before } = await root.ok<{ asset: { model: string; purchase_date: string } }>('get', `/api/assets/${asset.id}`));
  expect(before.model).toBe(newModel);
  await Promise.all([rootCtx.close(), root.dispose()]);
});

test('Root rejects an edit with a reason, and the unit stays as it was', async ({ browser }) => {
  const root = await Api.root();
  const asset = await root.createAsset();
  const admin = await Api.anonymous();
  const adminState = await browser.newContext({ storageState: STATE.admin });
  const res = await adminState.request.post(`/api/assets/${asset.id}/revisions`, {
    headers: { 'x-requested-with': 'nexus' },
    data: { brand: 'Changed', model: 'Changed', category: 'Laptop', serial_number: asset.serial_number, service_id: asset.service_id, specs: '', purchase_date: '2024-06-01' },
  });
  expect(res.status(), await res.text()).toBe(201);

  const page = await (await browser.newContext({ storageState: STATE.root })).newPage();
  await openTab(page, 'revisions');
  const row = page.getByTestId('revision-row').filter({ hasText: asset.service_id });
  await row.getByRole('button', { name: /Reject/ }).click();
  await confirmDialog(page, { text: 'Wrong unit' });
  await expect(row).toHaveCount(0);
  const { asset: after } = await root.ok<{ asset: { brand: string } }>('get', `/api/assets/${asset.id}`);
  expect(after.brand).toBe('Dell');
  await Promise.all([admin.dispose(), root.dispose(), adminState.close()]);
});
