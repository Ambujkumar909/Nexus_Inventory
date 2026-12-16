import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sameMigration } from '../src/db/migrator';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const LF = 'CREATE TABLE a (id int);\nALTER TABLE a ADD b text;\n';
const CRLF = LF.replace(/\n/g, '\r\n');

describe('a migration checksum ignores line endings', () => {
  it('applied with LF, now checked out with CRLF (and the other way round)', () => {
    expect(sameMigration(sha(LF), CRLF)).toBe(true);
    expect(sameMigration(sha(CRLF), LF)).toBe(true);
    expect(sameMigration(sha(LF), LF)).toBe(true);
  });

  it('a real change to the SQL is still caught', () => {
    expect(sameMigration(sha(LF), LF.replace('b text', 'b int'))).toBe(false);
    expect(sameMigration(sha(LF), CRLF.replace('b text', 'b int'))).toBe(false);
  });
});
