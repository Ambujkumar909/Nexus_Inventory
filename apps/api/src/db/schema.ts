import type { ColumnType, Generated } from 'kysely';
import type {
  AssetCategory,
  AssetStatus,
  RequestStatus,
  RequestType,
  RevisionStatus,
  UserRole,
} from '@nexus/shared';

/**
 * Timestamps and dates come back from pg as ISO strings (see db/database.ts),
 * so the API hands them to the browser unchanged.
 */
type Timestamp = ColumnType<string, string | undefined, string>;
type NullableTimestamp = ColumnType<string | null, string | null | undefined, string | null>;
type Json<T> = ColumnType<T, string, string>;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  employee_id: string;
  mobile_number: string | null;
  role: ColumnType<UserRole, UserRole | undefined, UserRole>;
  is_approved: ColumnType<boolean, boolean | undefined, boolean>;
  password_hash: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  user_id: string;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  expires_at: string;
  ip: string | null;
  user_agent: string | null;
}

export interface AssetsTable {
  id: Generated<string>;
  serial_number: string;
  service_id: string;
  brand: string;
  model: ColumnType<string, string | undefined, string>;
  specs: ColumnType<string, string | undefined, string>;
  category: AssetCategory;
  status: ColumnType<AssetStatus, AssetStatus | undefined, AssetStatus>;
  last_assigned_to: string | null;
  purchase_date: string | null;
  registered_by_id: string | null;
  registered_by_name: string | null;
  scrapped_by_id: string | null;
  scrapped_by_name: string | null;
  scrapped_at: NullableTimestamp;
  maintenance_note: string | null;
  maintenance_at: NullableTimestamp;
  maintenance_by_id: string | null;
  maintenance_by_name: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AssetRequestsTable {
  id: ColumnType<string, string | undefined, never>;
  employee_id: string;
  employee_name: string;
  employee_email: string | null;
  type: RequestType;
  category: AssetCategory | null;
  reason: string;
  status: ColumnType<RequestStatus, RequestStatus | undefined, RequestStatus>;
  requested_at: Timestamp;
  return_date: string | null;
  replacement_service_id: string | null;
  approved_by_id: string | null;
  approved_by_name: string | null;
  approved_at: NullableTimestamp;
  rejected_by_id: string | null;
  rejected_by_name: string | null;
  rejected_at: NullableTimestamp;
  rejection_reason: string | null;
  assigned_asset_id: string | null;
  assigned_at: NullableTimestamp;
  assigned_by_id: string | null;
  assigned_by_name: string | null;
  actual_return_date: NullableTimestamp;
  return_approved_by_id: string | null;
  return_approved_by_name: string | null;
  return_note: string | null;
  submitted_ip: string | null;
}

export interface AssetRevisionsTable {
  id: Generated<string>;
  asset_id: string;
  proposed_by_id: string | null;
  proposed_by_name: string | null;
  requested_at: Timestamp;
  old_values: Json<Record<string, unknown>>;
  new_values: Json<Record<string, unknown>>;
  status: ColumnType<RevisionStatus, RevisionStatus | undefined, RevisionStatus>;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: NullableTimestamp;
  rejection_reason: string | null;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  assets: AssetsTable;
  asset_requests: AssetRequestsTable;
  asset_revisions: AssetRevisionsTable;
}
