import { expect, test, type Page } from '@playwright/test';
import { Api, addEmployee, openTab } from './helpers';

/** Contrast between two CSS colours, as WCAG works it out. */
function contrast(a: string, b: string) {
  const lum = (c: string) => {
    const [r, g, bl] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

async function buttonContrast(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true }).first();
  await expect(button).toBeVisible();
  const { bg, fg } = await button.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, fg: s.color };
  });
  return contrast(bg, fg);
}

test.describe('Screen fixes from the main bug round', () => {
  test('white text on the main buttons is readable in both themes', async ({ page }) => {
    for (const theme of ['light', 'dark']) {
      await page.addInitScript((t) => localStorage.setItem('nexus-theme', t), theme);
      await openTab(page, 'inventory');
      await expect(page.locator('body')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/);
      const ratio = await buttonContrast(page, 'Add device');
      expect(ratio, `${theme} theme`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('every console page has one main heading', async ({ page }) => {
    for (const tab of ['dashboard', 'requests', 'inventory', 'loans', 'employees', 'offboarding', 'history', 'scrap', 'revisions', 'users', 'activity']) {
      await openTab(page, tab);
      await expect(page.getByRole('heading', { level: 1 }), tab).toHaveCount(1);
    }
  });

  test('Roots are not offered "Mark as left" for staff, and someone who has left can only lose staff access', async ({ page }) => {
    const root = await Api.root();
    const admin = await addEmployee(root);
    await root.ok('post', `/api/employees/${admin.id}/password`, { password: 'Admin-Row-Pass-2026' });
    await root.ok('post', `/api/employees/${admin.id}/access`, { access: 'ADMIN' });
    const left = await addEmployee(root);
    await root.ok('post', `/api/employees/${left.id}/status`, { status: 'LEFT' });

    await openTab(page, 'employees');
    await page.getByLabel('Search employees').fill(admin.employee_id);
    const adminRow = page.getByRole('row').filter({ hasText: admin.employee_id });
    await expect(adminRow).toBeVisible();
    await expect(adminRow.getByRole('button', { name: 'Mark as left' })).toHaveCount(0);

    await page.getByLabel('Search employees').fill(left.employee_id);
    const leftRow = page.getByRole('row').filter({ hasText: left.employee_id });
    await expect(leftRow.getByRole('button', { name: 'Mark as active' })).toBeVisible();
    await expect(leftRow.getByLabel(`Change access for ${left.name}`)).toHaveCount(0);
    await root.dispose();
  });

  test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('"Back" on the reset page opens the staff sign-in, where reset links come from', async ({ page }) => {
      await page.goto('/#/reset-password?token=not-a-real-token');
      await page.getByRole('button', { name: 'Back' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Staff sign in' })).toBeVisible();
    });
  });
});
