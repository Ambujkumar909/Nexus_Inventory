import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Send the session cookie only over HTTPS. Defaults to true in production. */
  COOKIE_SECURE: bool.optional(),
  /** How long a session lasts without activity, in hours. */
  SESSION_IDLE_HOURS: z.coerce.number().positive().default(12),
  /** The longest a session can last, in hours. */
  SESSION_MAX_HOURS: z.coerce.number().positive().default(24 * 7),
  /** Number of proxies in front of the API (nginx = 1), so rate limits see the real client IP. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  /** Public request limits (issue H8). */
  PUBLIC_MAX_OPEN_PER_EMPLOYEE: z.coerce.number().int().positive().default(3),
  PUBLIC_MAX_PER_EMAIL_PER_DAY: z.coerce.number().int().positive().default(5),
  /** Turn off only in automated tests. */
  RATE_LIMIT_ENABLED: bool.default(true),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** How many items of one bulk action run at once, each in its own transaction. Keep it well under DB_POOL_MAX. */
  BULK_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  /** A request whose SQL runs longer than this is stopped with a 503, so it can't hold a connection forever. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(30_000),
  /** How long a request waits for a database connection before giving up with a 503. */
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(10_000),
  /** The address people open the app at. Used for the links in emails. */
  APP_BASE_URL: z.string().url().default('http://localhost:8080'),
  /** How email goes out: "log" writes it to the API log (nothing is sent), "smtp" sends it through SMTP_URL. */
  MAIL_TRANSPORT: z.enum(['log', 'smtp']).default('log'),
  /** For example smtps://user:password@mail.example.com:465. Only read when MAIL_TRANSPORT=smtp. */
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().min(3).default('Nexus Inventory <no-reply@localhost>'),
  /** How many emails one API container sends at once (and SMTP connections it keeps open). */
  MAIL_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  /** Email employees when their request is approved, rejected, handed over or returned, and before a loan is due. */
  NOTIFY_EMPLOYEES: bool.default(true),
  /** Days before a temporary loan's return date to send a reminder. */
  REMINDER_DAYS_BEFORE: z.coerce.number().int().min(0).max(30).default(2),
  /** When true, the request form needs an emailed sign-in link, so only people in the employee directory can ask. */
  REQUIRE_EMPLOYEE_SIGN_IN: bool.default(false),
  /** The time zone "today" means for due dates and reminders. */
  APP_TIME_ZONE: z.string().default('UTC'),
});

export type Config = z.infer<typeof schema> & { COOKIE_SECURE: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const c = parsed.data;
  if (c.MAIL_TRANSPORT === 'smtp' && !c.SMTP_URL) {
    throw new Error('Invalid configuration:\n  SMTP_URL: required when MAIL_TRANSPORT=smtp');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: c.APP_TIME_ZONE });
  } catch {
    throw new Error(`Invalid configuration:\n  APP_TIME_ZONE: unknown time zone "${c.APP_TIME_ZONE}"`);
  }
  return { ...c, COOKIE_SECURE: c.COOKIE_SECURE ?? c.NODE_ENV === 'production' };
}
