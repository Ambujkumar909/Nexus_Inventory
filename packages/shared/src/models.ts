import type {
  AssetCategory,
  AssetStatus,
  RequestStatus,
  RequestType,
  RevisionStatus,
  UserRole,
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
