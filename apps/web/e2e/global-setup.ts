import { chromium, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { ADMIN_PASSWORD, Api, BASE_URL, ROOT_EMAIL, ROOT_PASSWORD, STATE, uid } from './helpers';

/** Signs the Root admin in through the real form, and creates and approves one Admin account. */
export default async function globalSetup() {
  // The demo walkthrough signs in on its own and must not add accounts to the demo data.
  if (process.env.DEMO_WALKTHROUGH === '1') return;
  mkdirSync('e2e/.auth', { recursive: true });
  const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL });

  const page = await browser.newPage({ baseURL: BASE_URL });
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('tab', { name: 'Staff' }).click();
  await page.getByLabel('Email', { exact: true }).fill(ROOT_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(ROOT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('nav-users').first()).toBeAttached({ timeout: 15_000 });
  await page.context().storageState({ path: STATE.root });

  const id = uid();
  const email = `admin-${id.toLowerCase()}@example.test`;
  const anon = await Api.anonymous();
  await anon.ok('post', '/api/auth/sign-up', { name: `Ada ${id}`, employeeId: `A-${id}`, email, mobileNumber: '+919876543210', password: ADMIN_PASSWORD });
  const root = await Api.root();
  const { users } = await root.ok<{ users: { id: string; email: string }[] }>('get', '/api/users');
  const admin = users.find((u) => u.email === email)!;
  await root.ok('patch', `/api/users/${admin.id}/approval`, { approved: true });

  const adminPage = await browser.newPage({ baseURL: BASE_URL });
  const res = await adminPage.request.post('/api/auth/sign-in', { data: { email, password: ADMIN_PASSWORD }, headers: { 'x-requested-with': 'nexus' } });
  expect(res.status()).toBe(200);
  await adminPage.context().storageState({ path: STATE.admin });

  await Promise.all([anon.dispose(), root.dispose(), browser.close()]);
}
