import { z } from 'zod';
import { ASSET_CATEGORIES, AssetStatus, RequestStatus, REQUEST_TYPES, RevisionStatus, type AssetCategory, type RequestType } from './enums';
import { isIsoDate } from './dates';
import type { AssetDto, AssetRequestDto, AssetRevisionDto } from './models';

/** One page of a list, with the total that matches the filters. */
export interface Page<T> {
  items: T[];
  /** Matching rows, counted up to COUNT_CAP. */
  total: number;
  /** True when more than COUNT_CAP rows match, so total is a floor. */
  capped: boolean;
  page: number;
  pageSize: number;
}

/**
 * Lists count matches only up to this many. Counting every one of a million
 * requests on each page view was the slowest part of the app under load;
 * past this point people narrow the filters rather than page.
 */
export const COUNT_CAP = 10_000;

export const MAX_PAGE_SIZE = 200;
/** The most rows one export returns. */
export const MAX_EXPORT_ROWS = 50_000;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .refine((v) => v === undefined || isIsoDate(v), 'Dates must be YYYY-MM-DD');

/** "ALL" and empty mean no filter, so the browser can send its select values as they are. */
function optionalEnum<T extends string>(values: readonly T[]) {
  return z
    .string()
    .optional()
    .transform((v) => (v && v !== 'ALL' ? v : undefined))
    .refine((v) => v === undefined || (values as readonly string[]).includes(v), 'Unknown filter value')
    .transform((v) => v as T | undefined);
}

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
  /** The browser's IANA time zone, so date filters on timestamps use the user's days. */
  tz: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/, 'Unknown time zone')
    .refine(isKnownTimeZone, 'Unknown time zone')
    .default('UTC'),
};

function isKnownTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function checkRange(from: string | undefined, to: string | undefined) {
  return !from || !to || from <= to;
}

export const ASSET_STATUS_FILTERS = [...Object.values(AssetStatus), 'IN_SERVICE'] as const;
export type AssetStatusFilter = (typeof ASSET_STATUS_FILTERS)[number];

export const ASSET_SORTS = ['newest', 'oldest', 'purchase_desc', 'purchase_asc', 'scrapped_desc'] as const;

export const assetListQuerySchema = z
  .object({
    ...paging,
    q: optionalText(120),
    category: optionalEnum<AssetCategory>(ASSET_CATEGORIES),
    brand: optionalText(80),
    /** IN_SERVICE means every unit that is not scrapped. */
    status: optionalEnum<AssetStatusFilter>(ASSET_STATUS_FILTERS),
    ram: optionalText(20),
    storage: optionalText(20),
    cpu: optionalText(40),
    screen: optionalText(20),
    purchasedFrom: optionalDate,
    purchasedTo: optionalDate,
    scrappedFrom: optionalDate,
    scrappedTo: optionalDate,
    sort: z.enum(ASSET_SORTS).default('newest'),
  })
  .refine((q) => checkRange(q.purchasedFrom, q.purchasedTo), 'The purchase "from" date is after the "to" date')
  .refine((q) => checkRange(q.scrappedFrom, q.scrappedTo), 'The scrapped "from" date is after the "to" date');
export type AssetListQuery = z.infer<typeof assetListQuerySchema>;

export const REQUEST_VIEWS = ['queue', 'loans', 'history', 'all'] as const;
export type RequestView = (typeof REQUEST_VIEWS)[number];

export const requestListQuerySchema = z
  .object({
    ...paging,
    view: z.enum(REQUEST_VIEWS).default('queue'),
    q: optionalText(120),
    category: optionalEnum<AssetCategory>(ASSET_CATEGORIES),
    brand: optionalText(80),
    status: optionalEnum<RequestStatus>(Object.values(RequestStatus)),
    type: optionalEnum<RequestType>(REQUEST_TYPES),
    from: optionalDate,
    to: optionalDate,
    /** The queue hides rejected requests unless asked (issue L6). */
    includeRejected: z
      .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
      .optional()
      .transform((v) => v === true || v === 'true' || v === '1'),
  })
  .refine((q) => checkRange(q.from, q.to), 'The "from" date is after the "to" date');
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;

/** For reports that only need the browser's time zone. */
export const timeZoneQuerySchema = z.object({ tz: paging.tz });

export const revisionListQuerySchema = z.object({
  ...paging,
  view: z.enum(['pending', 'history']).default('pending'),
  q: optionalText(120),
  status: optionalEnum<RevisionStatus>(Object.values(RevisionStatus)),
});
export type RevisionListQuery = z.infer<typeof revisionListQuerySchema>;

/** The few asset fields shown next to a request or an edit. */
export interface AssetSummary {
  id: string;
  brand: string;
  model: string;
  category: AssetCategory;
  serial_number: string;
  service_id: string;
  specs: string;
  status: AssetStatus;
}

export interface RequestRow extends AssetRequestDto {
  asset: AssetSummary | null;
}

export interface RevisionRow extends AssetRevisionDto {
  asset: AssetSummary | null;
}

export interface AssetFacet {
  category: AssetCategory;
  brand: string;
  count: number;
}

export interface Dashboard {
  cards: {
    totalAssets: number;
    availableAssets: number;
    assignedAssets: number;
    maintenanceAssets: number;
    scrappedAssets: number;
    pendingRequests: number;
    pendingRevisions: number;
  };
  /** Count per category and status, scrapped included. */
  byCategoryStatus: { category: AssetCategory; status: AssetStatus; count: number }[];
  /** Units in service per category and brand. */
  byCategoryBrand: AssetFacet[];
  /** Units per purchase month, category and brand. */
  purchases: { month: string; category: AssetCategory; brand: string; count: number }[];
  /** Temporary loans due within two days, or overdue. */
  dueLoans: RequestRow[];
}

export interface AssetProfile {
  asset: AssetDto;
  /** Every loan of this unit, newest first. */
  loans: AssetRequestDto[];
  /** Accessories linked to this unit. */
  accessories: AssetDto[];
  /** The main unit this accessory is linked to. */
  parent: AssetDto | null;
}

/** Building blocks for list queries in other files (audit log, employees, offboarding). */
export const listQueryParts = { paging, optionalText, optionalDate, optionalEnum, checkRange };
