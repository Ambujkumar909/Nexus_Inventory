/**
 * Sets a new password for an account and signs it out everywhere.
 *   npm run reset-password -- --email someone@company.com
 * The password comes from NEW_PASSWORD, or a prompt, or is generated and printed once.
 */
import { parseArgs } from 'node:util';
import { passwordSchema } from '@nexus/shared';
import { passwordProblem, setPassword } from '../modules/identity';
import { ask, generatePassword, openDb } from './shared';

const { values } = parseArgs({ options: { email: { type: 'string' } } });
if (!values.email) {
  console.error('--email is required.');
  process.exit(1);
}
let password = process.env.NEW_PASSWORD ?? (await ask('New password (leave empty to generate one): ', { hidden: true }));
const generated = !password;
if (!password) password = generatePassword();
if (!passwordSchema.safeParse(password).success) {
  console.error('The password must be at least 12 characters.');
  process.exit(1);
}
const weak = passwordProblem(password, { email: values.email });
if (weak) {
  console.error(weak);
  process.exit(1);
}
const { db } = openDb();
try {
  if (await setPassword(db, values.email, password)) {
    console.log(`Password updated for ${values.email}.`);
    if (generated) console.log(`Password (shown once): ${password}`);
  } else {
    console.error(`No account uses ${values.email}.`);
    process.exitCode = 1;
  }
} finally {
  await db.destroy();
}
