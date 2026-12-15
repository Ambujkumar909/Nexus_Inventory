/**
 * Exact-value tests for the shared contracts (dates, input schemas, list queries).
 * Written to kill the mutants that mutation testing showed surviving: each case pins
 * one boundary, one message or one default, so a changed operator or literal fails.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_PAGE_SIZE,
  assetInputSchema,
  assetListQuerySchema,
  assignSchema,
  emailSchema,
  endOfLocalDay,
  hoursUntilDue,
  importSchema,
  isIsoDate,
  isRealDate,
  localToday,
  mobileSchema,
  noteSchema,
  optionalNoteSchema,
  parseFlexibleDate,
  passwordChangeSchema,
  passwordSchema,
  publicRequestSchema,
  reasonSchema,
  requestListQuerySchema,
  revisionListQuerySchema,
  revisionProposalSchema,
  signInSchema,
  signUpSchema,
  timeZoneQuerySchema,
  todayInZone,
  trackSchema,
} from '../src';

const messages = (r: { success: boolean; error?: { issues: { message: string; path: PropertyKey[] }[] } }) =>
  r.success ? [] : r.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

function isoPlusDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localToday(d);
}

describe('dates', () => {
  it('localToday pads month and day and uses local fields', () => {
    expect(localToday(new Date(2024, 0, 5, 12))).toBe('2024-01-05');
    expect(localToday(new Date(2024, 11, 31, 23, 59))).toBe('2024-12-31');
    expect(localToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('todayInZone gives the calendar day in that zone', () => {
    const instant = new Date(Date.UTC(2024, 2, 31, 20, 0)); // 31 Mar 20:00 UTC
    expect(todayInZone('UTC', instant)).toBe('2024-03-31');
    expect(todayInZone('Asia/Kolkata', instant)).toBe('2024-04-01');
    expect(todayInZone('America/Los_Angeles', instant)).toBe('2024-03-31');
  });

  it('isRealDate checks each bound on its own', () => {
    expect(isRealDate(2024, 2, 29)).toBe(true);
    expect(isRealDate(2023, 2, 29)).toBe(false);
    expect(isRealDate(1900, 1, 1)).toBe(true);
    expect(isRealDate(1899, 12, 31)).toBe(false);
    expect(isRealDate(2200, 12, 31)).toBe(true);
    expect(isRealDate(2201, 1, 1)).toBe(false);
    expect(isRealDate(2024, 0, 10)).toBe(false);
    expect(isRealDate(2024, 13, 10)).toBe(false);
    expect(isRealDate(2024, 12, 0)).toBe(false);
    expect(isRealDate(2024, 4, 31)).toBe(false);
    expect(isRealDate(2024, 4, 30)).toBe(true);
    expect(isRealDate(2024.5, 1, 1)).toBe(false);
    expect(isRealDate(2024, 1.5, 1)).toBe(false);
    expect(isRealDate(2024, 1, 1.5)).toBe(false);
    expect(isRealDate(Number.NaN, 1, 1)).toBe(false);
  });

  it('parseFlexibleDate gives exact reasons and anchors both ends', () => {
    expect(parseFlexibleDate('')).toEqual({ ok: false, reason: 'Date is empty' });
    expect(parseFlexibleDate('   ')).toEqual({ ok: false, reason: 'Date is empty' });
    expect(parseFlexibleDate(undefined as unknown as string)).toEqual({ ok: false, reason: 'Date is empty' });
    expect(parseFlexibleDate('2024-02-30')).toEqual({ ok: false, reason: "'2024-02-30' is not a real date" });
    expect(parseFlexibleDate('soon')).toEqual({
      ok: false,
      reason: "Unrecognised date 'soon' (use DD-MM-YYYY or YYYY-MM-DD)",
    });
    for (const bad of ['2024-03-31x', 'x2024-03-31', '31-03-2024x', 'x31-03-2024', '2024-03-311', '131-03-2024']) {
      expect(parseFlexibleDate(bad).ok, bad).toBe(false);
    }
  });

  it('isIsoDate needs exactly YYYY-MM-DD and a real date', () => {
    expect(isIsoDate('2024-03-31')).toBe(true);
    expect(isIsoDate('2024-02-30')).toBe(false);
    expect(isIsoDate('2024-3-31')).toBe(false);
    expect(isIsoDate('2024-03-31T00:00')).toBe(false);
    expect(isIsoDate(' 2024-03-31')).toBe(false);
    expect(isIsoDate('nope')).toBe(false);
  });

  it('endOfLocalDay and hoursUntilDue use the last moment of the local day', () => {
    const end = endOfLocalDay('2024-03-31T10:00:00Z');
    expect([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours(), end.getMinutes()]).toEqual([2024, 2, 31, 23, 59]);
    expect(end.getSeconds()).toBe(59);
    expect(end.getMilliseconds()).toBe(999);
    const now = new Date(2024, 2, 31, 11, 59, 59, 999);
    expect(hoursUntilDue('2024-03-31', now)).toBe(12);
    expect(hoursUntilDue('2024-03-30', now)).toBe(-12);
  });
});

describe('input schemas', () => {
  it('email is trimmed, lower-cased and checked', () => {
    expect(emailSchema.parse('  A.B@Example.COM ')).toBe('a.b@example.com');
    expect(messages(emailSchema.safeParse(undefined))).toEqual([': Email is required']);
    expect(messages(emailSchema.safeParse('not-an-email'))).toEqual([': Enter a valid email address']);
    expect(emailSchema.safeParse(`${'a'.repeat(250)}@x.io`).success).toBe(false);
  });

  it('password lengths are 12 to 200', () => {
    expect(passwordSchema.safeParse('a'.repeat(12)).success).toBe(true);
    expect(messages(passwordSchema.safeParse('a'.repeat(11)))).toEqual([': Password must be at least 12 characters']);
    expect(passwordSchema.safeParse('a'.repeat(200)).success).toBe(true);
    expect(messages(passwordSchema.safeParse('a'.repeat(201)))).toEqual([': Password is too long']);
    expect(messages(passwordSchema.safeParse(null))).toEqual([': Password is required']);
  });

  it('mobile allows a leading + and 8 to 15 digits, ignoring spaces and dashes', () => {
    expect(mobileSchema.parse('+91 98765-43210')).toBe('+919876543210');
    expect(mobileSchema.safeParse('12345678').success).toBe(true);
    expect(mobileSchema.safeParse('1234567').success).toBe(false);
    expect(mobileSchema.safeParse('1'.repeat(15)).success).toBe(true);
    expect(mobileSchema.safeParse('1'.repeat(16)).success).toBe(false);
    expect(mobileSchema.safeParse('++12345678').success).toBe(false);
    expect(mobileSchema.safeParse('12345678a').success).toBe(false);
    expect(messages(mobileSchema.safeParse(undefined))).toEqual([': Mobile number is required']);
  });

  it('sign-up names every missing field and trims text', () => {
    expect(messages(signUpSchema.safeParse({}))).toEqual([
      'name: Name is required',
      'employeeId: Employee ID is required',
      'email: Email is required',
      'mobileNumber: Mobile number is required',
      'password: Password is required',
    ]);
    const ok = signUpSchema.parse({ name: ' Asha ', employeeId: ' E1 ', email: 'a@b.co', mobileNumber: '12345678', password: 'x'.repeat(12) });
    expect([ok.name, ok.employeeId]).toEqual(['Asha', 'E1']);
    expect(messages(signUpSchema.safeParse({ name: '   ', employeeId: 'E1', email: 'a@b.co', mobileNumber: '12345678', password: 'x'.repeat(12) }))).toEqual([
      'name: Name is required',
    ]);
    expect(messages(signUpSchema.safeParse({ name: 'n'.repeat(121), employeeId: 'e'.repeat(41), email: 'a@b.co', mobileNumber: '12345678', password: 'x'.repeat(12) }))).toEqual([
      'name: Name is too long',
      'employeeId: Employee ID is too long',
    ]);
    expect(signUpSchema.safeParse({ name: 'n'.repeat(120), employeeId: 'e'.repeat(40), email: 'a@b.co', mobileNumber: '12345678', password: 'x'.repeat(12) }).success).toBe(true);
  });

  it('sign-in needs a password but no minimum length', () => {
    expect(signInSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
    expect(messages(signInSchema.safeParse({ email: 'a@b.co', password: '' }))).toEqual(['password: Password is required']);
    expect(signInSchema.safeParse({ email: 'a@b.co', password: 'x'.repeat(201) }).success).toBe(false);
  });

  const base = { employeeId: 'E1', name: 'Asha', email: 'a@b.co', category: 'Laptop', reason: 'Needed for work' };

  it('public request: permanent needs nothing extra; reason is 5 to 2000 characters', () => {
    expect(publicRequestSchema.safeParse({ ...base, type: 'PERMANENT' }).success).toBe(true);
    expect(messages(publicRequestSchema.safeParse({ ...base, type: 'PERMANENT', reason: 'abcd' }))).toEqual([
      'reason: Please give a short reason (at least 5 characters)',
    ]);
    expect(publicRequestSchema.safeParse({ ...base, type: 'PERMANENT', reason: 'r'.repeat(2000) }).success).toBe(true);
    expect(publicRequestSchema.safeParse({ ...base, type: 'PERMANENT', reason: 'r'.repeat(2001) }).success).toBe(false);
    expect(messages(publicRequestSchema.safeParse({ ...base, type: 'PERMANENT', category: 'Toaster' }))).toEqual([
      'category: Choose a valid category',
    ]);
  });

  it('public request: temporary return date must be today up to a year ahead', () => {
    const t = (returnDate: unknown) => messages(publicRequestSchema.safeParse({ ...base, type: 'TEMPORARY', returnDate }));
    const need = ['returnDate: A temporary request needs a return date'];
    expect(t(undefined)).toEqual(need);
    expect(t(null)).toEqual(need);
    expect(t('')).toEqual(need);
    expect(t('2024-02-30')).toEqual(need);
    expect(t(isoPlusDays(-1))).toEqual(['returnDate: Return date cannot be in the past']);
    expect(t(localToday())).toEqual([]);
    expect(t(isoPlusDays(30))).toEqual([]);
    const inAYear = new Date();
    inAYear.setFullYear(inAYear.getFullYear() + 1);
    expect(t(localToday(inAYear))).toEqual([]);
    inAYear.setDate(inAYear.getDate() + 1);
    expect(t(localToday(inAYear))).toEqual(['returnDate: Return date must be within a year']);
  });

  it('public request: replacement needs the old device', () => {
    expect(messages(publicRequestSchema.safeParse({ ...base, type: 'REPLACEMENT' }))).toEqual([
      'replacementServiceId: Enter the asset tag or serial number of the device being replaced',
    ]);
    expect(messages(publicRequestSchema.safeParse({ ...base, type: 'REPLACEMENT', replacementServiceId: '' }))).toHaveLength(1);
    expect(publicRequestSchema.safeParse({ ...base, type: 'REPLACEMENT', replacementServiceId: 'SVC-1' }).success).toBe(true);
    expect(publicRequestSchema.safeParse({ ...base, type: 'REPLACEMENT', replacementServiceId: 's'.repeat(81) }).success).toBe(false);
  });

  it('track, reason, note, assign, import and password change', () => {
    expect(messages(trackSchema.safeParse({}))).toEqual(['requestId: Request ID is required', 'employeeId: Employee ID is required']);
    expect(reasonSchema.safeParse({ reason: 'r'.repeat(500) }).success).toBe(true);
    expect(messages(reasonSchema.safeParse({ reason: 'r'.repeat(501) }))).toEqual(['reason: Reason is too long']);
    expect(messages(noteSchema.safeParse({ note: ' ' }))).toEqual(['note: Note is required']);
    expect(optionalNoteSchema.parse({})).toEqual({});
    expect(optionalNoteSchema.safeParse({ note: 'n'.repeat(501) }).success).toBe(false);
    expect(messages(assignSchema.safeParse({ assetId: 'x' }))).toEqual(['assetId: Choose a unit']);
    expect(assignSchema.safeParse({ assetId: '6f1c2a5e-8b8f-4c3e-9d7a-1b2c3d4e5f60' }).success).toBe(true);
    expect(messages(importSchema.safeParse({ csv: '' }))).toEqual(['csv: The file is empty']);
    expect(messages(importSchema.safeParse({ csv: 'x'.repeat(10_000_001) }))).toEqual(['csv: The file is larger than 10 MB']);
    expect(importSchema.safeParse({ csv: 'x'.repeat(10_000_000) }).success).toBe(true);
    expect(passwordChangeSchema.safeParse({ currentPassword: '', newPassword: 'x'.repeat(12) }).success).toBe(false);
    expect(passwordChangeSchema.safeParse({ currentPassword: 'a', newPassword: 'x'.repeat(12) }).success).toBe(true);
  });

  it('asset input: purchase date is real, not in the future; specs default to empty', () => {
    const asset = { brand: 'Dell', model: 'X', category: 'Laptop', serialNumber: 'S', serviceId: 'V', purchaseDate: localToday() };
    expect(assetInputSchema.parse(asset).specs).toBe('');
    expect(messages(assetInputSchema.safeParse({ ...asset, purchaseDate: isoPlusDays(1) }))).toEqual([
      'purchaseDate: Purchase date cannot be in the future',
    ]);
    expect(messages(assetInputSchema.safeParse({ ...asset, purchaseDate: '2024-02-30' }))[0]).toBe(
      'purchaseDate: Purchase date must be a real date (YYYY-MM-DD)',
    );
    expect(assetInputSchema.safeParse({ ...asset, specs: 's'.repeat(501) }).success).toBe(false);
    expect(messages(assetInputSchema.safeParse({ ...asset, brand: 'b'.repeat(81) }))).toEqual(['brand: Brand is too long']);
    const rev = { brand: 'Dell', model: 'X', category: 'Laptop', serial_number: 'S', service_id: 'V' };
    expect(revisionProposalSchema.parse(rev)).toMatchObject({ specs: '' });
    expect(revisionProposalSchema.safeParse({ ...rev, purchase_date: null }).success).toBe(true);
    expect(revisionProposalSchema.safeParse({ ...rev, purchase_date: isoPlusDays(1) }).success).toBe(false);
  });
});

describe('list queries', () => {
  it('asset list defaults and limits', () => {
    expect(assetListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 50, tz: 'UTC', sort: 'newest' });
    expect(assetListQuerySchema.parse({ page: '3', pageSize: String(MAX_PAGE_SIZE) })).toMatchObject({ page: 3, pageSize: 200 });
    for (const bad of [{ page: '0' }, { page: '100001' }, { page: '1.5' }, { pageSize: '0' }, { pageSize: '201' }, { sort: 'random' }]) {
      expect(assetListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(assetListQuerySchema.safeParse({ page: '100000' }).success).toBe(true);
  });

  it('ALL and empty mean no filter; unknown values are refused', () => {
    const q = assetListQuerySchema.parse({ category: 'ALL', status: '', brand: '  ', q: ' dell ' });
    expect(q.category).toBeUndefined();
    expect(q.status).toBeUndefined();
    expect(q.brand).toBeUndefined();
    expect(q.q).toBe('dell');
    expect(assetListQuerySchema.parse({ category: 'Laptop', status: 'IN_SERVICE' })).toMatchObject({ category: 'Laptop', status: 'IN_SERVICE' });
    expect(messages(assetListQuerySchema.safeParse({ category: 'Toaster' }))).toEqual(['category: Unknown filter value']);
    expect(assetListQuerySchema.safeParse({ q: 'q'.repeat(121) }).success).toBe(false);
    expect(assetListQuerySchema.safeParse({ q: 'q'.repeat(120) }).success).toBe(true);
    expect(assetListQuerySchema.safeParse({ brand: 'b'.repeat(81) }).success).toBe(false);
  });

  it('date filters must be real and in order', () => {
    expect(messages(assetListQuerySchema.safeParse({ purchasedFrom: '2024-13-01' }))).toEqual(['purchasedFrom: Dates must be YYYY-MM-DD']);
    expect(assetListQuerySchema.parse({ purchasedFrom: '2024-01-01', purchasedTo: '2024-01-01' })).toMatchObject({ purchasedFrom: '2024-01-01' });
    expect(assetListQuerySchema.parse({ purchasedFrom: ' ' }).purchasedFrom).toBeUndefined();
    expect(messages(assetListQuerySchema.safeParse({ purchasedFrom: '2024-02-01', purchasedTo: '2024-01-01' }))).toEqual([
      ': The purchase "from" date is after the "to" date',
    ]);
    expect(messages(assetListQuerySchema.safeParse({ scrappedFrom: '2024-02-01', scrappedTo: '2024-01-01' }))).toEqual([
      ': The scrapped "from" date is after the "to" date',
    ]);
    expect(assetListQuerySchema.safeParse({ scrappedFrom: '2024-02-01' }).success).toBe(true);
    expect(assetListQuerySchema.safeParse({ scrappedTo: '2024-02-01' }).success).toBe(true);
  });

  it('time zones must be real IANA names', () => {
    expect(timeZoneQuerySchema.parse({ tz: 'Asia/Kolkata' })).toEqual({ tz: 'Asia/Kolkata' });
    expect(timeZoneQuerySchema.parse({})).toEqual({ tz: 'UTC' });
    for (const bad of ['Mars/Olympus', '1Asia/Kolkata', 'Asia/Kolkata;DROP', `A${'b'.repeat(64)}`, '']) {
      expect(new Set(messages(timeZoneQuerySchema.safeParse({ tz: bad }))), bad).toEqual(new Set(['tz: Unknown time zone']));
    }
  });

  it('request list: view default, includeRejected parsing, date order', () => {
    expect(requestListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 50, tz: 'UTC', view: 'queue', includeRejected: false });
    for (const [v, want] of [[true, true], ['true', true], ['1', true], [false, false], ['false', false], ['0', false]] as const) {
      expect(requestListQuerySchema.parse({ includeRejected: v }).includeRejected, String(v)).toBe(want);
    }
    expect(requestListQuerySchema.safeParse({ includeRejected: 'yes' }).success).toBe(false);
    expect(requestListQuerySchema.parse({ type: 'TEMPORARY', status: 'PENDING' })).toMatchObject({ type: 'TEMPORARY', status: 'PENDING' });
    expect(requestListQuerySchema.safeParse({ type: 'LEASE' }).success).toBe(false);
    expect(requestListQuerySchema.safeParse({ view: 'everything' }).success).toBe(false);
    expect(messages(requestListQuerySchema.safeParse({ from: '2024-02-01', to: '2024-01-01' }))).toEqual([': The "from" date is after the "to" date']);
  });

  it('revision list defaults and filters', () => {
    expect(revisionListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 50, tz: 'UTC', view: 'pending' });
    expect(revisionListQuerySchema.parse({ view: 'history', status: 'APPROVED' })).toMatchObject({ view: 'history', status: 'APPROVED' });
    expect(revisionListQuerySchema.safeParse({ status: 'MAYBE' }).success).toBe(false);
  });
});

describe('trimming and labels', () => {
  const base = { employeeId: 'E1', name: 'Asha', email: 'a@b.co', category: 'Laptop', type: 'PERMANENT' };
  it('trims before checking lengths', () => {
    expect(publicRequestSchema.safeParse({ ...base, reason: '   abcd   ' }).success).toBe(false);
    expect(publicRequestSchema.parse({ ...base, reason: '  abcde  ' }).reason).toBe('abcde');
    expect(publicRequestSchema.parse({ ...base, type: 'REPLACEMENT', reason: 'abcde', replacementServiceId: ' S1 ' }).replacementServiceId).toBe('S1');
    expect(publicRequestSchema.parse({ ...base, type: 'TEMPORARY', reason: 'abcde', returnDate: ` ${localToday()} ` }).returnDate).toBe(localToday());
    const rev = { brand: 'Dell', model: 'X', category: 'Laptop', serial_number: 'S', service_id: 'V', specs: ' 16GB ' };
    expect(revisionProposalSchema.parse(rev).specs).toBe('16GB');
    expect(revisionProposalSchema.safeParse({ ...rev, specs: 's'.repeat(501) }).success).toBe(false);
    expect(assetInputSchema.parse({ ...rev, serialNumber: 'S', serviceId: 'V', purchaseDate: ` ${localToday()} ` }).specs).toBe('16GB');
    expect(optionalNoteSchema.parse({ note: ' hi ' }).note).toBe('hi');
  });

  it('names the right field when required text is missing', () => {
    expect(messages(publicRequestSchema.safeParse({ type: 'PERMANENT', email: 'a@b.co', category: 'Laptop', reason: 'abcde' }))).toEqual([
      'employeeId: Employee ID is required',
      'name: Name is required',
    ]);
    expect(messages(assetInputSchema.safeParse({ category: 'Laptop', purchaseDate: '2024-01-01' }))).toEqual([
      'brand: Brand is required',
      'model: Model is required',
      'serialNumber: Serial number is required',
      'serviceId: Asset tag is required',
    ]);
    expect(messages(revisionProposalSchema.safeParse({ category: 'Laptop' }))).toEqual([
      'brand: Brand is required',
      'model: Model is required',
      'serial_number: Serial number is required',
      'service_id: Asset tag is required',
    ]);
    expect(messages(mobileSchema.safeParse('123'))).toEqual([': Enter a mobile number with 8 to 15 digits (a leading + is fine)']);
    expect(messages(emailSchema.safeParse(42))[0]).not.toBe(': Email is required');
    expect(messages(revisionProposalSchema.safeParse({ brand: 'B', model: 'M', category: 'Laptop', serial_number: 'S', service_id: 'V', purchase_date: '2024-02-30' }))[0]).toBe(
      'purchase_date: Purchase date must be a real date (YYYY-MM-DD)',
    );
    expect(revisionListQuerySchema.parse({}).view).toBe('pending');
  });
});
