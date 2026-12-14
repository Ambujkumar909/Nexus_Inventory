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
  if (await menu.isVisible()) await menu.click();
  await page.getByTestId(`nav-${tab}`).filter({ visible: true }).first().click();
}

export async function confirmDialog(page: Page, opts: { text?: string; check?: boolean } = {}) {
  const dialog = page.getByRole('dialog');
  if (opts.text !== undefined) await dialog.locator('#confirm-input').fill(opts.text);
  if (opts.check) await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('confirm-ok').click();
  await expect(dialog).toBeHidden();
}
