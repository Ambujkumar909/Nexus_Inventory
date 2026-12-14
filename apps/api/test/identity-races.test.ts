import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, signInAdmin, signInRoot, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
});
afterAll(() => env.close());

describe('user management under contention', () => {
  it('two Root admins demoting each other at once always leaves one Root', async () => {
    for (let round = 0; round < 15; round++) {
      const a = await signInAdmin(env, root, `Alpha ${round}`);
      const b = await signInAdmin(env, root, `Bravo ${round}`);
      expect((await root('PATCH', `/api/users/${a.id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
      expect((await root('PATCH', `/api/users/${b.id}/role`, { role: 'ROOT' })).statusCode).toBe(200);
      const [ab, ba] = await Promise.all([
        a.call('PATCH', `/api/users/${b.id}/role`, { role: 'ADMIN' }),
        b.call('PATCH', `/api/users/${a.id}/role`, { role: 'ADMIN' }),
      ]);
      const codes = [ab.statusCode, ba.statusCode].sort();
      expect(codes).toEqual([200, 403]);
      const users = (await root('GET', '/api/users')).json().users as { id: string; role: string }[];
      const roles = [a.id, b.id].map((id) => users.find((u) => u.id === id)!.role).sort();
      expect(roles).toEqual(['ADMIN', 'ROOT']);
    }
  });
});
