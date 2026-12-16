// A walk through every screen and the main flows on the demo data, as each role,
// the way a live demo goes. It fails on any page error, console error, failed
// server call or internal text on screen, and saves a screenshot of each screen.
// Runs only against a fresh demo (scripts/demo.sh --reset), because it signs in
// many times and sign-ins are limited per address: DEMO_WALKTHROUGH=1 npm run e2e -- demo-walkthrough
import { expect, test, type Page } from '@playwright/test';
import { confirmDialog, linkIn, openTab, waitForEmail } from './helpers';

test.skip(process.env.DEMO_WALKTHROUGH !== '1', 'Runs against the demo data only (scripts/demo.sh).');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Harbor-Lamp-Quiet-26';
const ROOT = 'meera.kapoor@kestrel.test';
const ADMIN = 'rahul.mehta@kestrel.test';
const EMPLOYEE = { email: 'aarav.sharma@kestrel.test', name: 'Aarav Sharma', id: 'KS-2001' };
const SHOTS = process.env.DEMO_SHOTS ?? 'test-results/demo-screens';

/** Screen text and buttons the walkthrough uses, kept in one place. */
const UI = {
  staffEntry: /^Sign in$/,
  email: /User Email|Work email|Email/,
  signIn: /Authorize Access|Sign in/,
  employeeEntry: /^Sign in$/,
  forgot: /Forgot password\?/,
  sendReset: /Email me a link/,
};

const ROOT_TABS = ['dashboard', 'inventory', 'requests', 'loans', 'history', 'scrap', 'employees', 'offboarding', 'revisions', 'users', 'activity'];
const ROOT_ONLY = ['revisions', 'users', 'activity'];

const LEAK =
  /\bat [\w.<>]+ \(|\.(ts|js):\d+|node_modules|\b(TypeError|ReferenceError|ZodError|DatabaseError)\b|\bError:|FST_ERR|ECONN|syntax error|violates|duplicate key|Invalid input|expected string|received undefined|\bundefined\b|\bNaN\b|\[object Object\]|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Collects anything that would look broken in front of an audience. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    // A refused call (401 before sign-in, 409 on a rule) is logged by the browser itself; server failures are caught below.
    if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return problems;
}

async function staffSignIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByRole('button', { name: UI.staffEntry }).first().click();
  await page.getByRole('tab', { name: 'Staff' }).click();
  await expect(page.getByRole('heading', { name: 'Staff sign in' })).toBeVisible();
  await page.getByLabel(UI.email).first().fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: UI.signIn }).click();
  await expect(page.getByTestId('nav-dashboard').first()).toBeAttached({ timeout: 15_000 });
}

async function checkScreen(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  const main = page.locator('main');
  await expect(main).toBeVisible();
  const text = await main.innerText();
  expect(text.trim().length, `${name} looks empty`).toBeGreaterThan(20);
  expect(LEAK.test(text), `${name} shows internal text: ${text.match(LEAK)?.[0]}`).toBe(false);
  await expect(page.getByText(/Could not load|Something went wrong|could not be shown/)).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test('Root: every screen loads cleanly with the demo data', async ({ page }) => {
  const problems = watch(page);
  await staffSignIn(page, ROOT);
  for (const tab of ROOT_TABS) {
    await openTab(page, tab);
    await checkScreen(page, `root-${tab}`);
  }
  expect(problems).toEqual([]);
});

test('Admin: sees the working screens and none of the Root-only ones', async ({ page }) => {
  const problems = watch(page);
  await staffSignIn(page, ADMIN);
  for (const tab of ROOT_TABS.filter((t) => !ROOT_ONLY.includes(t))) {
    await openTab(page, tab);
    await checkScreen(page, `admin-${tab}`);
  }
  for (const tab of ROOT_ONLY) await expect(page.getByTestId(`nav-${tab}`)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('Root: approve a waiting request, hand over a unit, and take it back', async ({ page }) => {
  const problems = watch(page);
  await staffSignIn(page, ROOT);
  const list = await page.request.get('/api/reports/requests?status=PENDING&pageSize=50');
  // Any waiting request whose kind of unit is on the shelf, so the walkthrough can run more than once.
  let pending: { id: string; category: string } | undefined;
  for (const r of ((await list.json()) as { items: { id: string; category: string; type: string }[] }).items) {
    if (r.type === 'REPLACEMENT') continue;
    const stock = await page.request.get(`/api/assets?status=AVAILABLE&category=${encodeURIComponent(r.category)}&pageSize=1`);
    if (((await stock.json()) as { total: number }).total > 0) {
      pending = r;
      break;
    }
  }
  expect(pending, 'a waiting request with a unit on the shelf').toBeTruthy();

  await openTab(page, 'requests');
  await page.getByPlaceholder(/search/i).first().fill(pending!.id);
  const row = page.getByTestId('queue-row').filter({ hasText: pending!.id });
  await row.getByRole('button', { name: `Approve ${pending!.id}` }).click();
  await confirmDialog(page);
  await row.getByRole('button', { name: 'Assign' }).click();
  await expect(page.getByTestId('assign-banner')).toContainText(pending!.id);
  await checkScreen(page, 'flow-pick-unit');
  await page.getByTestId('asset-row').first().getByRole('button', { name: 'Assign' }).click();
  await confirmDialog(page);

  await page.getByPlaceholder(/search/i).first().fill(pending!.id);
  await page.getByTestId('queue-row').filter({ hasText: pending!.id }).getByRole('button', { name: 'Return' }).click();
  await confirmDialog(page);
  await expect
    .poll(async () => ((await (await page.request.get(`/api/reports/requests/${pending!.id}`)).json()) as { request: { status: string } }).request.status)
    .toBe('RETURNED');
  await checkScreen(page, 'flow-returned');
  expect(problems).toEqual([]);
});

test('Employee: signs in with the emailed link and sends a request', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/');
  await page.getByRole('button', { name: UI.employeeEntry }).first().click();
  await expect(page.getByTestId('employee-sign-in')).toBeVisible();
  // The demo people have no password yet, so ask for a link the way an older email would carry one.
  expect((await page.request.post('/api/public/employee/sign-in-link', { data: { email: EMPLOYEE.email }, headers: { 'x-requested-with': 'nexus' } })).status()).toBe(202);
  const mail = await waitForEmail(EMPLOYEE.email, 'sign-in link');
  expect(LEAK.test(mail.text.replace(/https?:\/\/\S+/g, '')), mail.text).toBe(false);
  await page.goto(linkIn(mail.text, '/#/employee'));
  await expect(page.getByText(EMPLOYEE.name).first()).toBeVisible();
  await checkScreen(page, 'employee-home');
  const form = page.getByTestId('new-request-form');
  await form.getByLabel(/Device type/).selectOption('Keyboard');
  await form.getByLabel(/Why you need it|Reason/).fill('Keyboard for the new desk');
  await form.getByRole('button', { name: /Send request/ }).click();
  await expect(page.getByTestId('my-request').filter({ hasText: 'Keyboard for the new desk' })).toBeVisible();
  await checkScreen(page, 'employee-sent');
  expect(problems).toEqual([]);
});

test('Anyone: password reset by email works and the email reads cleanly', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/');
  await page.getByRole('button', { name: UI.staffEntry }).first().click();
  await page.getByRole('tab', { name: 'Staff' }).click();
  await page.getByRole('button', { name: UI.forgot }).click();
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
  await page.getByLabel(UI.email).first().fill('sneha.iyer@kestrel.test');
  await page.getByRole('button', { name: UI.sendReset }).click();
  const mail = await waitForEmail('sneha.iyer@kestrel.test', 'password');
  expect(LEAK.test(mail.text.replace(/https?:\/\/\S+/g, '')), mail.text).toBe(false);
  await page.goto(linkIn(mail.text, '/#/reset-password'));
  await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm new password').fill(PASSWORD);
  await page.getByRole('button', { name: /Set password/ }).click();
  // The demo password is the same as before, so the demo logins keep working.
  await expect(page.getByRole('status').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('Phone width: the main screens fit and work', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const problems = watch(page);
  await staffSignIn(page, ROOT);
  for (const tab of ['dashboard', 'requests', 'inventory', 'loans']) {
    await openTab(page, tab);
    await checkScreen(page, `phone-${tab}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${tab} scrolls sideways on a phone`).toBeLessThanOrEqual(1);
  }
  expect(problems).toEqual([]);
  await ctx.close();
});
