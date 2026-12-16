import type {
  AssetCategory,
  AssetStatus,
  RequestStatus,
  RequestType,
  RevisionStatus,
  UserRole,
  EmployeeStatus,
  OffboardingStatus,
  EmailStatus,
} from './enums';

/** A signed-in operator (Admin or Root). */
export interface UserDto {
  id: string;
  email: string;
  name: string;
  employee_id: string;
  mobile_number: string | null;
  role: UserRole;
  is_approved: boolean;
  created_at: string;
}

export interface AssetDto {
  id: string;
  serial_number: string;
  service_id: string;
  brand: string;
  model: string;
  specs: string;
  category: AssetCategory;
  status: AssetStatus;
  last_assigned_to: string | null;
  purchase_date: string | null;
  registered_by_name: string | null;
  scrapped_by_name: string | null;
  scrapped_at: string | null;
  maintenance_note: string | null;
  maintenance_at: string | null;
  maintenance_by_name: string | null;
  /** The main unit this accessory is linked to, if any. */
  parent_asset_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssetRequestDto {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_email: string | null;
  type: RequestType;
  category: AssetCategory | null;
  reason: string;
  status: RequestStatus;
  requested_at: string;
  approved_by_name: string | null;
  approved_at: string | null;
  rejected_by_name: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  assigned_asset_id: string | null;
  assigned_at: string | null;
  assigned_by_name: string | null;
  return_date: string | null;
  actual_return_date: string | null;
  return_approved_by_name: string | null;
  return_note: string | null;
  replacement_service_id: string | null;
  /** Sent by an employee signed in with an emailed link. */
  verified: boolean;
  cancelled_at: string | null;
}

/** Fields an operator may propose to change on an asset. */
export const EDITABLE_ASSET_FIELDS = [
  'brand',
  'model',
  'category',
  'serial_number',
  'service_id',
  'specs',
  'purchase_date',
] as const;
export type EditableAssetField = (typeof EDITABLE_ASSET_FIELDS)[number];
export type AssetEditableValues = Pick<AssetDto, EditableAssetField>;

export interface AssetRevisionDto {
  id: string;
  asset_id: string;
  proposed_by_name: string | null;
  requested_at: string;
  old_values: Partial<AssetEditableValues>;
  new_values: Partial<AssetEditableValues>;
  status: RevisionStatus;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
}

export interface ImportRejectedRow {
  row: number;
  serial: string;
  data: string;
  reason: string;
}

export interface ImportSuccessRow {
  row: number;
  brand: string;
  model: string;
  serial: string;
  tag: string;
}

export interface ImportReport {
  total: number;
  successCount: number;
  rejected: ImportRejectedRow[];
  successful: ImportSuccessRow[];
}

/** What a member of the public sees when tracking a request. Nothing more. */
export interface TrackResult {
  id: string;
  status: RequestStatus;
  type: RequestType;
  category: AssetCategory | null;
  requested_at: string;
  return_date: string | null;
  first_name: string;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}

// ---- Employees, offboarding, email and bulk results (shapes the API sends).

export interface EmployeeDto {
  id: string;
  employee_id: string;
  name: string;
  email: string;
  department: string | null;
  status: EmployeeStatus;
  left_at: string | null;
  created_at: string;
  updated_at: string;
  /** In the directory list: their access, from staff accounts. */
  role?: 'EMPLOYEE' | 'ADMIN' | 'ROOT';
  /** In the directory list: whether they can sign in (a password, or a staff account). */
  has_password?: boolean;
}

export interface EmployeeImportReport {
  added: number;
  updated: number;
  skipped: { line: number; reason: string }[];
}

/** A request as its own employee sees it in the portal. */
export interface EmployeeRequestView {
  id: string;
  type: RequestType;
  category: AssetCategory | null;
  reason: string;
  status: RequestStatus;
  requested_at: string;
  return_date: string | null;
  replacement_service_id: string | null;
  rejection_reason: string | null;
  assigned_at: string | null;
  actual_return_date: string | null;
  unit: { brand: string; model: string; service_id: string; category: string } | null;
}

export interface EmployeeMe {
  employee: { name: string; employeeId: string; email: string };
  requests: EmployeeRequestView[];
  limits: { maxOpen: number };
}

export interface OffboardingDto {
  id: string;
  employee_id: string;
  employee_name: string;
  last_day: string | null;
  note: string | null;
  status: OffboardingStatus;
  started_by_name: string | null;
  started_at: string;
  closed_by_name: string | null;
  closed_at: string | null;
  open_items?: number;
}

export interface OffboardingItem {
  request_id: string;
  state: 'OUT' | 'RETURNED' | 'LOST';
  assigned_at: string | null;
  returned_at: string | null;
  return_note: string | null;
  unit: { id: string; brand: string; model: string; category: string; service_id: string; serial_number: string; status: string } | null;
  accessories: { id: string; category: string; service_id: string; status: string }[];
}

export interface EmailRow {
  id: string;
  kind: string;
  to_address: string;
  subject: string;
  status: EmailStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
  next_attempt_at: string;
}

export interface BulkResult {
  results: { id: string; ok: boolean; message?: string; notes?: string[] }[];
  done: number;
  failed: number;
}
