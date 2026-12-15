import { expect, test } from '@playwright/test';
import { STATE, openTab } from './helpers';

test('the portal and the admin pages work on a phone', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: STATE.root, viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await openTab(page, 'requests');
  await expect(page.getByRole('heading', { name: 'Requests', exact: true })).toBeVisible();
  await openTab(page, 'inventory');
  await expect(page.getByRole('heading', { name: 'Asset Registry' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await ctx.close();
});
