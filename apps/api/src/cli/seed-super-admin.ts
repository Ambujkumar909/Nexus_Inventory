/**
 * Creates the Super Admin, the platform owner. There is only one.
 *
 *   npm run seed-super-admin -- --email you@company.com --name "Your Name" --employee-id E000
 *
 * The password comes from SUPER_ADMIN_PASSWORD, or a prompt, or is generated and
 * printed once. Running it again with the same email sets a new password.
 */
import { parseArgs } from 'node:util';
import { emailSchema, mobileSchema, passwordSchema } from '@nexus/shared';
import { migrate } from '../db/migrator';
import { passwordProblem, upsertSuperAdmin } from '../modules/identity';
import { AppError } from '../platform/errors';
import { ask, generatePassword, openDb } from './shared';

const { values } = parseArgs({
  options: {
    email: { type: 'string', default: process.env.SUPER_ADMIN_EMAIL },
    name: { type: 'string', default: process.env.SUPER_ADMIN_NAME },
    'employee-id': { type: 'string', default: process.env.SUPER_ADMIN_EMPLOYEE_ID },
    mobile: { type: 'string', default: process.env.SUPER_ADMIN_MOBILE },
  },
});

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const email = emailSchema.safeParse(values.email ?? (await ask('Super Admin email: ')));
if (!email.success) fail('A valid --email is required.');
const name = (values.name ?? (await ask('Full name: '))).trim();
if (!name) fail('--name is required.');
const employeeId = (values['employee-id'] ?? (await ask('Employee ID: '))).trim();
if (!employeeId) fail('--employee-id is required.');
const mobile = values.mobile ? mobileSchema.safeParse(values.mobile) : null;
if (mobile && !mobile.success) fail('--mobile must have 8 to 15 digits.');

let password = process.env.SUPER_ADMIN_PASSWORD ?? (await ask('Password (leave empty to generate one): ', { hidden: true }));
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
  const outcome = await upsertSuperAdmin(db, { email: email.data!, name, employeeId, mobileNumber: mobile?.success ? mobile.data : null, password });
  console.log(
    outcome === 'created'
      ? `Created the Super Admin ${email.data}.`
      : outcome === 'promoted'
        ? `Made ${email.data} the Super Admin and set a new password.`
        : `Set a new password for the Super Admin ${email.data}.`,
  );
  if (generated) console.log(`Password (shown once, store it safely): ${password}`);
} catch (err) {
  if (err instanceof AppError) fail(err.message);
  throw err;
} finally {
  await db.destroy();
}
