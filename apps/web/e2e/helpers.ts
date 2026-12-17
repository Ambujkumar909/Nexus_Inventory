import { request as pwRequest, type APIRequestContext, type Page, expect } from '@playwright/test';

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
export const ROOT_EMAIL = process.env.E2E_ROOT_EMAIL ?? 'root@example.test';
export const ROOT_PASSWORD = process.env.E2E_ROOT_PASSWORD ?? 'SmokeRoot-Pass-2026';
export const ADMIN_PASSWORD = 'Admin-Pass-2026!';
export const STATE = { root: 'e2e/.auth/root.json', admin: 'e2e/.auth/admin.json' };

/** A short id that is unique across parallel workers and repeated runs. */
export const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

export type Asset = { id: string; service_id: string; serial_number: string; category: string; status: string };

/** Talks to the API directly to set up data, so each test only drives the part it checks. */
export class Api {
  readonly ctx: APIRequestContext;
  private constructor(ctx: APIRequestContext) {
    this.ctx = ctx;
  }

  static async anonymous() {
    return new Api(await pwRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { 'x-requested-with': 'nexus' } }));
  }

  static async signedIn(email: string, password: string) {
    const api = await Api.anonymous();
    const res = await api.ctx.post('/api/auth/sign-in', { data: { email, password } });
    expect(res.status(), await res.text()).toBe(200);
    return api;
  }

  /**
   * Uses the Root session that global setup signed in through the form. Signing in
   * again for every test would push that session out: each account keeps only its
   * 10 newest sessions, so the browser tests would be signed out part-way through.
   */
  static async root() {
    return new Api(await pwRequest.newContext({ baseURL: BASE_URL, storageState: STATE.root, extraHTTPHeaders: { 'x-requested-with': 'nexus' } }));
  }

  async ok<T>(method: 'get' | 'post' | 'patch' | 'delete', url: string, data?: unknown): Promise<T> {
    const res = await this.ctx[method](url, data === undefined ? {} : { data });
    expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBeTruthy();
    return (res.status() === 204 ? undefined : await res.json()) as T;
  }

  async createAsset(over: Partial<{ category: string; brand: string; model: string; specs: string; purchaseDate: string | null }> = {}) {
    const id = uid();
    const { asset } = await this.ok<{ asset: Asset }>('post', '/api/assets', {
      brand: over.brand ?? 'Dell',
      model: over.model ?? `Latitude ${id}`,
      category: over.category ?? 'Laptop',
      serialNumber: `SN-${id}`,
      serviceId: `TAG-${id}`,
      specs: over.specs ?? '16GB RAM, 512GB SSD, i7',
      purchaseDate: over.purchaseDate === undefined ? '2024-06-01' : over.purchaseDate,
    });
    return asset;
  }

  async publicRequest(over: Partial<{ type: string; category: string; returnDate: string; employeeId: string; name: string }> = {}) {
    const employeeId = over.employeeId ?? `E-${uid()}`;
    const body = {
      employeeId,
      name: over.name ?? `Pat ${employeeId}`,
      email: `${employeeId.toLowerCase()}@example.test`,
      type: over.type ?? 'PERMANENT',
      category: over.category ?? 'Laptop',
      reason: 'Needed for daily work',
      returnDate: over.returnDate ?? null,
    };
    const r = await this.ok<{ id: string }>('post', '/api/public/requests', body);
    return { id: r.id, employeeId, name: body.name };
  }

  approve(id: string) {
    return this.ok('post', `/api/requests/${id}/approve`, {});
  }

  assign(id: string, assetId: string) {
    return this.ok('post', `/api/requests/${id}/assign`, { assetId });
  }

  async dispose() {
    await this.ctx.dispose();
  }
}

export function inDays(days: number) {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

export async function openTab(page: Page, tab: string) {
  await page.goto('/');
  // On narrow screens the nav sits behind the menu button.
  const menu = page.getByRole('button', { name: 'Open menu' });
  const link = page.getByTestId(`nav-${tab}`).filter({ visible: true }).first();
  // Wait for the page to draw first: checking for the menu button too early finds neither.
  await expect(link.or(menu).first()).toBeVisible();
  if (!(await link.isVisible())) await menu.click();
  await link.click();
  // The desktop sidebar widens while it has focus or the pointer, and then covers the left of the page.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(1000, 650);
}

export async function confirmDialog(page: Page, opts: { text?: string; check?: boolean } = {}) {
  const dialog = page.getByRole('dialog');
  if (opts.text !== undefined) await dialog.locator('#confirm-input').fill(opts.text);
  if (opts.check) await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('confirm-ok').click();
  await expect(dialog).toBeHidden();
}

/** Answers the confirm dialog with this title, when another dialog is already open under it. */
export async function confirmNamed(page: Page, title: string, opts: { text?: string; check?: boolean } = {}) {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  if (opts.text !== undefined) await dialog.locator('#confirm-input').fill(opts.text);
  if (opts.check) await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('confirm-ok').click();
  await expect(dialog).toBeHidden();
}

export type Employee = { id: string; employee_id: string; name: string; email: string };

/** Adds a person to the employee directory, so they can sign in with an emailed link. */
export async function addEmployee(api: Api, over: Partial<{ name: string; department: string }> = {}) {
  const id = uid();
  const { employee } = await api.ok<{ employee: Employee }>('post', '/api/employees', {
    employeeId: `E-${id}`,
    name: over.name ?? `Sam ${id}`,
    email: `sam-${id.toLowerCase()}@example.test`,
    department: over.department ?? 'Design',
  });
  return employee;
}

export const EMPLOYEE_PASSWORD = 'Employee-Pass-2026';

/** Adds a person to the directory and gives them a password, as a Root does from the Employees page. */
export async function employeeWithPassword(root: Api, over: Partial<{ name: string; department: string }> = {}) {
  const person = await addEmployee(root, over);
  await root.ok('post', `/api/employees/${person.id}/password`, { password: EMPLOYEE_PASSWORD });
  return person;
}

/** Signs in on the Employee tab of the sign-in page and waits for My requests. */
export async function employeeSignIn(page: Page, email: string, password = EMPLOYEE_PASSWORD) {
  await page.goto('/#/sign-in');
  const form = page.getByTestId('employee-sign-in');
  await form.getByLabel('Work email').fill(email);
  await form.getByLabel('Password', { exact: true }).fill(password);
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
}

/**
 * Mailpit catches every email the stack sends in the browser tests (docker-compose.e2e.yml).
 * The API sends queued email every 5 seconds, so this waits up to 30 seconds.
 */
export const MAILPIT_URL = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';

export async function waitForEmail(to: string, subject: string): Promise<{ subject: string; text: string }> {
  const ctx = await pwRequest.newContext({ baseURL: MAILPIT_URL });
  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const res = await ctx.get('/api/v1/search', { params: { query: `to:"${to}" subject:"${subject}"`, limit: 5 } });
      expect(res.ok(), `mailpit search → ${res.status()}`).toBeTruthy();
      const { messages } = (await res.json()) as { messages: { ID: string; Subject: string }[] };
      if (messages.length) {
        const msg = (await (await ctx.get(`/api/v1/message/${messages[0]!.ID}`)).json()) as { Subject: string; Text: string };
        return { subject: msg.Subject, text: msg.Text };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`No email to ${to} with subject "${subject}" within 30s`);
  } finally {
    await ctx.dispose();
  }
}

/** The app link inside an email, made relative so the test opens it on its own base URL. */
export function linkIn(text: string, path: '/#/employee' | '/#/reset-password') {
  const m = text.match(new RegExp(`https?://[^\\s]+${path.replace(/[/#]/g, '\\$&')}\\?token=[A-Za-z0-9_-]+`));
  expect(m, `no ${path} link in:\n${text}`).not.toBeNull();
  return m![0].replace(/^https?:\/\/[^/]+/, '');
}
