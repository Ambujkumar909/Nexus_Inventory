// Shared vocabulary for the API and the web app.
// Plain `as const` objects (not TS enums) so they work in every build setup.

export const UserRole = {
  ADMIN: 'ADMIN',
  ROOT: 'ROOT',
  /** The platform owner. One account, made by the setup command only. */
  SUPER_ADMIN: 'SUPER_ADMIN',
} as const;
export type UserRole = (typeof UserRole)[keyof typeof UserRole];

/** Root and the Super Admin can do everything; Admins handle day-to-day work. */
export function hasRootPowers(role: string | null | undefined): boolean {
  return role === UserRole.ROOT || role === UserRole.SUPER_ADMIN;
}

export const RequestStatus = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  ASSIGNED: 'ASSIGNED',
  RETURNED: 'RETURNED',
  /** Withdrawn by the employee before a unit was handed over. */
  CANCELLED: 'CANCELLED',
} as const;
export type RequestStatus = (typeof RequestStatus)[keyof typeof RequestStatus];

export const RequestType = {
  PERMANENT: 'PERMANENT',
  TEMPORARY: 'TEMPORARY',
  REPLACEMENT: 'REPLACEMENT',
} as const;
export type RequestType = (typeof RequestType)[keyof typeof RequestType];

export const AssetStatus = {
  AVAILABLE: 'AVAILABLE',
  ASSIGNED: 'ASSIGNED',
  MAINTENANCE: 'MAINTENANCE',
  SCRAP: 'SCRAP',
} as const;
export type AssetStatus = (typeof AssetStatus)[keyof typeof AssetStatus];

// Values are kept exactly as stored by the old app so existing data imports unchanged.
export const AssetCategory = {
  LAPTOP: 'Laptop',
  MOUSE: 'Mouse',
  KEYBOARD: 'Keyboard',
  MONITOR: 'Monitor',
  IMAC: 'iMac',
  PC: 'PC',
  MOBILE_PHONE: 'Mobiles',
  CHARGER: 'Charger',
  DOCK: 'Dock',
  HEADSET: 'Headset',
} as const;
export type AssetCategory = (typeof AssetCategory)[keyof typeof AssetCategory];

export const RevisionStatus = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  STALE: 'STALE',
} as const;
export type RevisionStatus = (typeof RevisionStatus)[keyof typeof RevisionStatus];

/** Units an accessory can be linked to. */
export const MAIN_UNIT_CATEGORIES: readonly AssetCategory[] = ['Laptop', 'iMac', 'PC', 'Mobiles'];
/** Units that can be linked to a main unit and go out with it. */
export const ACCESSORY_CATEGORIES: readonly AssetCategory[] = ['Mouse', 'Keyboard', 'Monitor', 'Charger', 'Dock', 'Headset'];

export const EmployeeStatus = {
  ACTIVE: 'ACTIVE',
  LEFT: 'LEFT',
} as const;
export type EmployeeStatus = (typeof EmployeeStatus)[keyof typeof EmployeeStatus];

export const OffboardingStatus = {
  OPEN: 'OPEN',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type OffboardingStatus = (typeof OffboardingStatus)[keyof typeof OffboardingStatus];

export const EmailStatus = {
  QUEUED: 'QUEUED',
  SENDING: 'SENDING',
  SENT: 'SENT',
  FAILED: 'FAILED',
} as const;
export type EmailStatus = (typeof EmailStatus)[keyof typeof EmailStatus];

export const ASSET_CATEGORIES = Object.values(AssetCategory) as AssetCategory[];
export const REQUEST_TYPES = Object.values(RequestType) as RequestType[];
