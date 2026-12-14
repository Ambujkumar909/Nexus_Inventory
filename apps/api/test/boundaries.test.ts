import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the modular monolith honest:
 * 1. A module may use another module only through that module's index.ts.
 * 2. A module may write SQL only against the tables it owns.
 */
const MODULES_DIR = path.resolve(__dirname, '../src/modules');
const OWNED_TABLES: Record<string, string[]> = {
  identity: ['users', 'sessions', 'password_reset_tokens'],
  assets: ['assets'],
  requests: ['asset_requests'],
  revisions: ['asset_revisions'],
  custody: [],
  imports: [],
  events: [],
  reporting: [],
  audit: ['audit_events'],
  notifications: ['email_outbox'],
  employees: ['employees', 'employee_sign_in_tokens', 'employee_sessions'],
  offboarding: ['offboardings'],
  bulk: [],
};
/** Modules that may read (never write) any table: the read side. */
const READS_ANY = new Set(['reporting']);
const ALL_TABLES = Object.values(OWNED_TABLES).flat();

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const modules = readdirSync(MODULES_DIR).filter((m) => statSync(path.join(MODULES_DIR, m)).isDirectory());

describe('module boundaries', () => {
  it('every module is listed with the tables it owns', () => {
    expect(modules.sort()).toEqual(Object.keys(OWNED_TABLES).sort());
  });

  for (const mod of modules) {
    it(`${mod} only imports other modules through their index`, () => {
      for (const file of files(path.join(MODULES_DIR, mod))) {
        const src = readFileSync(file, 'utf8');
        for (const [, spec] of src.matchAll(/from\s+'(\.\.\/[^']+)'/g)) {
          const target = path.resolve(path.dirname(file), spec);
          const rel = path.relative(MODULES_DIR, target);
          if (rel.startsWith('..')) continue; // platform, db, config
          const [otherModule, ...rest] = rel.split(path.sep);
          if (otherModule === mod) continue;
          expect(rest.length === 0 || (rest.length === 1 && rest[0] === 'index'), `${path.relative(MODULES_DIR, file)} imports ${spec}`).toBe(true);
        }
      }
    });

    it(`${mod} only queries the tables it owns`, () => {
      const owned = new Set(OWNED_TABLES[mod]);
      for (const file of files(path.join(MODULES_DIR, mod))) {
        const src = readFileSync(file, 'utf8');
        for (const [, verb, table] of src.matchAll(/(selectFrom|insertInto|updateTable|deleteFrom)\('([a-z_]+)/g)) {
          expect(ALL_TABLES).toContain(table);
          const allowed = owned.has(table) || (verb === 'selectFrom' && READS_ANY.has(mod));
          expect(allowed, `${path.relative(MODULES_DIR, file)} ${verb} ${table}`).toBe(true);
        }
        if (READS_ANY.has(mod)) {
          expect(src, `${path.relative(MODULES_DIR, file)} must not write`).not.toMatch(/insertInto|updateTable|deleteFrom|sql`\s*(insert|update|delete)/i);
        }
      }
    });
  }
});
