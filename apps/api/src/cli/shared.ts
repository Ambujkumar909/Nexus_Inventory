import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { randomBytes } from 'node:crypto';
import { createDb, createPool } from '../db/database';

export function openDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Set DATABASE_URL first, for example postgres://nexus:password@localhost:5432/nexus');
    process.exit(1);
  }
  const pool = createPool(url, { max: 4, onIdleError: (err) => console.warn(`Database connection dropped: ${err.message}`) });
  return { pool, db: createDb(pool) };
}

export async function ask(question: string, { hidden = false } = {}): Promise<string> {
  if (!stdin.isTTY) return '';
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  if (hidden) {
    // Hide typed characters.
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.includes(question)) write.call(rl, s);
    };
  }
  const answer = await rl.question(question);
  rl.close();
  if (hidden) stdout.write('\n');
  return answer.trim();
}

export function generatePassword(): string {
  return randomBytes(18).toString('base64url');
}
