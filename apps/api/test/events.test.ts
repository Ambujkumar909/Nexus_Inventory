import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAsset, sessionCookie, client, setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let base: string;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  base = await env.app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(() => env.close());

/** Reads server-sent events until `until` returns true or the time runs out. */
async function collect(cookie: string, act: () => Promise<unknown>, until: (events: string[]) => boolean) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: { cookie }, signal: controller.signal });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: string[] = [];
  let buffer = '';
  let acted = false;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const p of parts) if (p.startsWith('event:')) events.push(p);
    if (!acted && events.some((e) => e.startsWith('event: ready'))) {
      acted = true;
      await act();
    }
    if (until(events)) break;
  }
  controller.abort();
  return events;
}

describe('M5: live updates', () => {
  it('tells signed-in browsers which table changed', async () => {
    const login = await client(env.app)('POST', '/api/auth/sign-in', { email: 'root@nexus.test', password: 'root-password-123' });
    const events = await collect(sessionCookie(login), () => addAsset(root), (ev) => ev.some((e) => e.includes('"table":"assets"')));
    expect(events.some((e) => e.startsWith('event: change') && e.includes('"table":"assets"'))).toBe(true);
  });

  it('M7: closes the stream when the admin is suspended', async () => {
    const admin = await signInAdmin(env, root);
    const login = await client(env.app)('POST', '/api/auth/sign-in', { email: admin.email, password: 'admin-password-123' });
    const events = await collect(
      sessionCookie(login),
      () => root('PATCH', `/api/users/${admin.id}/approval`, { approved: false }),
      (ev) => ev.some((e) => e.startsWith('event: signed-out')),
    );
    expect(events.some((e) => e.startsWith('event: signed-out'))).toBe(true);
  });
});
