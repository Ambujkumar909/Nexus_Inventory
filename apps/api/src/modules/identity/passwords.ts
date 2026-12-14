import { hash, verify } from '@node-rs/argon2';
import bcrypt from 'bcryptjs';

// OWASP's recommended Argon2id settings (19 MiB, 2 passes).
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export interface VerifyResult {
  ok: boolean;
  /** True for a bcrypt hash brought over from Supabase: rehash it with Argon2id after a good sign-in. */
  needsRehash: boolean;
}

export async function verifyPassword(stored: string, password: string): Promise<VerifyResult> {
  if (stored.startsWith('$argon2')) {
    return { ok: await verify(stored, password).catch(() => false), needsRehash: false };
  }
  if (/^\$2[aby]\$\d{2}\$/.test(stored)) {
    return { ok: await bcrypt.compare(password, stored), needsRehash: true };
  }
  return { ok: false, needsRehash: false };
}

let dummyHash: Promise<string> | undefined;
/** Spend the same time on an unknown email as on a wrong password, so sign-in doesn't reveal who has an account. */
export async function burnVerifyTime(password: string): Promise<void> {
  dummyHash ??= hashPassword('nexus-timing-equaliser');
  await verify(await dummyHash, password).catch(() => false);
}
