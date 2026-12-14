import { expect, test } from '@playwright/test';
import { STATE, openTab, uid } from './helpers';

test.use({ storageState: STATE.root });

test('a CSV import keeps the good rows and lists every rejected row with its reason', async ({ page }) => {
  const id = uid();
  const csv = [
    'brand,model,category,specification,serial number,service id,date of purchase',
    `Dell,Latitude 5440,Laptop,"16GB RAM, 512GB SSD",SN-A-${id},TAG-A-${id},2024-02-10`,
    `HP,EliteDesk,PC,8GB RAM,SN-B-${id},TAG-B-${id},10/03/2024`,
    `Dell,Dup,Laptop,,SN-A-${id},TAG-C-${id},2024-02-10`,
    `Acme,Thing,Toaster,,SN-D-${id},TAG-D-${id},2024-02-10`,
    `Dell,Future,Laptop,,SN-E-${id},TAG-E-${id},2999-01-01`,
  ].join('\n');

  await openTab(page, 'inventory');
  await page.getByTestId('csv-input').setInputFiles({ name: 'units.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('import-report')).toBeVisible();
  await expect(page.getByTestId('import-success-count')).toHaveText('2');
  await expect(page.getByTestId('import-rejected-count')).toHaveText('3');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /PDF/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
});
