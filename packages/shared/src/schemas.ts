import { z } from 'zod';
import { ASSET_CATEGORIES, REQUEST_TYPES, RequestType, type AssetCategory } from './enums';
import { isIsoDate, localToday } from './dates';

/** "X is required" when the field is missing, zod's own message for any other wrong type. */
const required = (label: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined || issue.input === null ? `${label} is required` : undefined),
});

const text = (max: number, label: string) =>
  z.string(required(label)).trim().min(1, `${label} is required`).max(max, `${label} is too long`);

export const emailSchema = z
  .string(required('Email'))
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email('Enter a valid email address'));

export const passwordSchema = z
  .string(required('Password'))
  .min(12, 'Password must be at least 12 characters')
  .max(200, 'Password is too long');

/** Optional leading +, then 8 to 15 digits. Spaces and dashes are ignored. */
export const mobileSchema = z
  .string(required('Mobile number'))
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => /^\+?\d{8,15}$/.test(v), 'Enter a mobile number with 8 to 15 digits (a leading + is fine)');

const isoDate = (label: string) =>
  z.string().trim().refine(isIsoDate, `${label} must be a real date (YYYY-MM-DD)`);

export const categorySchema = z.enum(ASSET_CATEGORIES as [AssetCategory, ...AssetCategory[]], {
  error: 'Choose a valid category',
});
export const requestTypeSchema = z.enum(REQUEST_TYPES as [RequestType, ...RequestType[]]);

export const signUpSchema = z.object({
  name: text(120, 'Name'),
  employeeId: text(40, 'Employee ID'),
  email: emailSchema,
  mobileNumber: mobileSchema,
  password: passwordSchema,
});
export type SignUpInput = z.infer<typeof signUpSchema>;

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(200),
});
export type SignInInput = z.infer<typeof signInSchema>;

const requestDetails = {
  type: requestTypeSchema,
  category: categorySchema,
  reason: z.string().trim().min(5, 'Please give a short reason (at least 5 characters)').max(2000),
  returnDate: z.string().trim().optional().nullable(),
  replacementServiceId: z.string().trim().max(80).optional().nullable(),
};

type RequestDetails = { type: string; returnDate?: string | null; replacementServiceId?: string | null };
const checkRequestDetails = (v: RequestDetails, ctx: z.RefinementCtx) => {
  if (v.type === RequestType.TEMPORARY) {
    if (!v.returnDate || !isIsoDate(v.returnDate)) {
      ctx.addIssue({ code: 'custom', path: ['returnDate'], message: 'A temporary request needs a return date' });
    } else {
      const today = localToday();
      const max = new Date();
      max.setFullYear(max.getFullYear() + 1);
      if (v.returnDate < today) {
        ctx.addIssue({ code: 'custom', path: ['returnDate'], message: 'Return date cannot be in the past' });
      } else if (v.returnDate > localToday(max)) {
        ctx.addIssue({ code: 'custom', path: ['returnDate'], message: 'Return date must be within a year' });
      }
    }
  }
  if (v.type === RequestType.REPLACEMENT && !v.replacementServiceId) {
    ctx.addIssue({
      code: 'custom',
      path: ['replacementServiceId'],
      message: 'Enter the asset tag or serial number of the device being replaced',
    });
  }
};

export const publicRequestSchema = z
  .object({
    employeeId: text(40, 'Employee ID'),
    name: text(120, 'Name'),
    email: emailSchema,
    ...requestDetails,
  })
  .superRefine(checkRequestDetails);
export type PublicRequestInput = z.infer<typeof publicRequestSchema>;

/** A signed-in employee's request: who it is for comes from the directory, not the form. */
export const employeeRequestSchema = z.object(requestDetails).superRefine(checkRequestDetails);
export type EmployeeRequestInput = z.infer<typeof employeeRequestSchema>;

export const employeeSignInLinkSchema = z.object({ email: emailSchema });
export const tokenSchema = z.object({ token: z.string().trim().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/, 'That link is not valid') });

export const employeeInputSchema = z.object({
  employeeId: text(40, 'Employee ID'),
  name: text(120, 'Name'),
  email: emailSchema,
  department: z.string().trim().max(120).optional().nullable(),
});
export type EmployeeInput = z.infer<typeof employeeInputSchema>;

export const passwordResetRequestSchema = z.object({ email: emailSchema });
export const passwordResetConfirmSchema = z.object({
  token: tokenSchema.shape.token,
  newPassword: z.string().min(1, 'Enter a new password').max(200),
});

export const accessoryLinkSchema = z.object({ accessoryId: z.string().uuid() });

export const offboardingStartSchema = z.object({
  employeeId: text(40, 'Employee ID'),
  name: text(120, 'Name').optional(),
  lastDay: z.string().trim().optional().nullable().refine((v) => !v || isIsoDate(v), 'Enter the last day as a date'),
  note: z.string().trim().max(2000).optional().nullable(),
});
export type OffboardingStartInput = z.infer<typeof offboardingStartSchema>;

export const markLostSchema = z.object({ note: z.string().trim().min(3, 'Say briefly what happened').max(500) });

/** The most items one bulk action takes. */
export const MAX_BULK_ITEMS = 100;
const bulkIds = <T extends z.ZodTypeAny>(id: T) => z.array(id).min(1, 'Pick at least one').max(MAX_BULK_ITEMS, `At most ${MAX_BULK_ITEMS} at a time`);
const requestId = z.string().trim().min(1).max(40);
export const bulkApproveSchema = z.object({ requestIds: bulkIds(requestId) });
export const bulkAssignSchema = z.object({
  items: bulkIds(z.object({ requestId, assetId: z.string().uuid() })),
});
export const bulkReturnSchema = z.object({ requestIds: bulkIds(requestId), toRepair: z.boolean().optional(), note: z.string().trim().max(500).optional() });
export const bulkScrapSchema = z.object({ assetIds: bulkIds(z.string().uuid()), reason: z.string().trim().max(500).optional() });

export const trackSchema = z.object({
  requestId: text(40, 'Request ID'),
  employeeId: text(40, 'Employee ID'),
});
export type TrackInput = z.infer<typeof trackSchema>;

const notFuture = (label: string) =>
  isoDate(label).refine((v) => v <= localToday(), `${label} cannot be in the future`);

export const assetInputSchema = z.object({
  brand: text(80, 'Brand'),
  model: text(120, 'Model'),
  category: categorySchema,
  serialNumber: text(80, 'Serial number'),
  serviceId: text(80, 'Asset tag'),
  specs: z.string().trim().max(500).default(''),
  purchaseDate: notFuture('Purchase date'),
});
export type AssetInput = z.infer<typeof assetInputSchema>;

export const revisionProposalSchema = z.object({
  brand: text(80, 'Brand'),
  model: text(120, 'Model'),
  category: categorySchema,
  serial_number: text(80, 'Serial number'),
  service_id: text(80, 'Asset tag'),
  specs: z.string().trim().max(500).default(''),
  purchase_date: notFuture('Purchase date').nullable().optional(),
});
export type RevisionProposalInput = z.infer<typeof revisionProposalSchema>;

export const reasonSchema = z.object({ reason: text(500, 'Reason') });
export const noteSchema = z.object({ note: text(500, 'Note') });
export const optionalNoteSchema = z.object({ note: z.string().trim().max(500).optional() });
export const assignSchema = z.object({ assetId: z.string().uuid('Choose a unit') });
export const importSchema = z.object({ csv: z.string().min(1, 'The file is empty').max(10_000_000, 'The file is larger than 10 MB') });
export const passwordChangeSchema = z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema });
