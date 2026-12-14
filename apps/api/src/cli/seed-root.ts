/**
 * Creates the first Root admin (replaces "the first sign-up becomes Root", issue C2).
 *
 *   npm run seed-root -- --email you@company.com --name "Your Name" --employee-id E001
 *
 * The password comes from ROOT_PASSWORD, or a prompt, or is generated and printed once.
 * If a Root admin already exists, nothing changes unless you pass --force.
 */
import { parseArgs } from 'node:util';
import { emailSchema, mobileSchema, passwordSchema } from '@nexus/shared';
import { migrate } from '../db/migrator';
import { countRoots, passwordProblem, upsertRoot } from '../modules/identity';
import { ask, generatePassword, openDb } from './shared';

const { values } = parseArgs({
  options: {
    email: { type: 'string', default: process.env.ROOT_EMAIL },
    name: { type: 'string', default: process.env.ROOT_NAME },
    'employee-id': { type: 'string', default: process.env.ROOT_EMPLOYEE_ID },
    mobile: { type: 'string', default: process.env.ROOT_MOBILE },
    force: { type: 'boolean', default: false },
  },
});

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const email = emailSchema.safeParse(values.email ?? (await ask('Root email: ')));
if (!email.success) fail('A valid --email is required.');
const name = (values.name ?? (await ask('Full name: '))).trim();
if (!name) fail('--name is required.');
const employeeId = (values['employee-id'] ?? (await ask('Employee ID: '))).trim();
if (!employeeId) fail('--employee-id is required.');
const mobile = values.mobile ? mobileSchema.safeParse(values.mobile) : null;
if (mobile && !mobile.success) fail('--mobile must have 8 to 15 digits.');

let password = process.env.ROOT_PASSWORD ?? (await ask('Password (leave empty to generate one): ', { hidden: true }));
let generated = false;
if (!password) {
  password = generatePassword();
  generated = true;
}
if (!passwordSchema.safeParse(password).success) fail('The password must be at least 12 characters.');
const weak = passwordProblem(password, { email: email.data!, name, employeeId });
if (weak) fail(weak);

const { pool, db } = openDb();
try {
  await migrate(pool);
  if ((await countRoots(db)) > 0 && !values.force) {
    console.log('A Root admin already exists, so nothing was changed. Pass --force to add or reset this one anyway.');
  } else {
    const outcome = await upsertRoot(db, {
      email: email.data!,
      name,
      employeeId,
      mobileNumber: mobile?.success ? mobile.data : null,
      password,
    });
    console.log(outcome === 'created' ? `Created Root admin ${email.data}.` : `Made ${email.data} a Root admin and set a new password.`);
    if (generated) console.log(`Password (shown once, store it safely): ${password}`);
  }
} finally {
  await db.destroy();
}
