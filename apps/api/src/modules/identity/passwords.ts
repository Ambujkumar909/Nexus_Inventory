import { hash, verify } from '@node-rs/argon2';
import bcrypt from 'bcryptjs';
import { COMMON_PASSWORDS } from './common-passwords';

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

let common: Set<string> | undefined;
const isCommon = (s: string) => s.length >= 4 && (common ??= new Set(COMMON_PASSWORDS.split('\n'))).has(s);

/**
 * Why a new password should be refused, or null when it is fine. Length is
 * checked by the schema; this catches passwords that are easy to guess anyway
 * (OWASP ASVS 2.1.7): a common password, or one built on it with digits or
 * symbols added at either end ("Welcome@2024"), one that is mostly a single
 * character, or one built on the person's own email, name or employee ID.
 */
export function passwordProblem(password: string, about: { email?: string; name?: string; employeeId?: string } = {}): string | null {
  const p = password.toLowerCase();
  const core = p.replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (isCommon(p) || isCommon(core) || isCommon(p.replace(/[^a-z0-9]+$/g, ''))) {
    return 'This password is too common. Please choose another.';
  }
  if (new Set(p).size < 5) return 'This password repeats too few characters. Please choose another.';
  const personal = [about.email?.split('@')[0], about.employeeId, ...(about.name?.split(/\s+/) ?? [])]
    .map((s) => s?.trim().toLowerCase() ?? '')
    .filter((s) => s.length >= 4);
  if (personal.some((s) => p.includes(s))) return 'Your password should not contain your name, email or employee ID.';
  return null;
}
