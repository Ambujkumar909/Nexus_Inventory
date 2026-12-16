import type {
  AuditEventDto,
  BulkResult,
  EmailRow,
  EmployeeDto,
  EmployeeImportReport,
  EmployeeMe,
  OffboardingDto,
  OffboardingItem,
  AssetDto,
  AssetFacet,
  AssetProfile,
  AssetRequestDto,
  AssetRevisionDto,
  Dashboard,
  ImportReport,
  Page,
  RequestRow,
  RevisionRow,
  UserDto,
  UserRole,
} from '@nexus/shared/browser';
import { api, browserTimeZone, request, type Query } from './client';

const withTz = (q: Query) => ({ ...q, tz: browserTimeZone });

export const auth = {
  me: () => api.get<{ user: UserDto }>('/api/auth/me'),
  signIn: (email: string, password: string) => api.publicPost<{ user: UserDto }>('/api/auth/sign-in', { email, password }),
  signUp: (body: { name: string; employeeId: string; email: string; mobileNumber: string; password: string }) =>
    api.publicPost<{ message: string }>('/api/auth/sign-up', body),
  signOut: () => api.post<void>('/api/auth/sign-out'),
  changePassword: (currentPassword: string, newPassword: string) => api.post<void>('/api/auth/password', { currentPassword, newPassword }),
  requestPasswordReset: (email: string) => api.publicPost<{ message: string }>('/api/auth/password-reset/request', { email }),
  confirmPasswordReset: (token: string, password: string) => api.publicPost<void>('/api/auth/password-reset/confirm', { token, newPassword: password }),
};

/** The employee portal: sign in with a password (or an older emailed link), then see and manage your own requests. */
export const employeePortal = {
  signIn: (email: string, password: string) => api.publicPost<void>('/api/public/employee/sign-in', { email, password }),
  changePassword: (currentPassword: string, newPassword: string) => api.publicPost<void>('/api/employee/password', { currentPassword, newPassword }),
  askForLink: (email: string) => api.publicPost<{ message: string }>('/api/public/employee/sign-in-link', { email }),
  useLink: (token: string) => api.publicPost<void>('/api/public/employee/session', { token }),
  me: () => request<EmployeeMe>('GET', '/api/employee/me', { public: true }),
  signOut: () => api.publicPost<void>('/api/employee/sign-out', {}),
  submit: (body: Record<string, unknown>) => api.publicPost<{ id: string; status: string }>('/api/employee/requests', body),
  edit: (id: string, body: Record<string, unknown>) =>
    request<{ request: { id: string; status: string } }>('PATCH', `/api/employee/requests/${encodeURIComponent(id)}`, { body, public: true }),
  cancel: (id: string) => api.publicPost<{ request: { id: string; status: string } }>(`/api/employee/requests/${encodeURIComponent(id)}/cancel`, {}),
};

export const assets = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<AssetDto>>('/api/assets', withTz(q), signal),
  export: (q: Query) => api.get<{ items: AssetDto[]; truncated: boolean }>('/api/assets/export', withTz(q)),
  facets: () => api.get<{ facets: AssetFacet[] }>('/api/assets/facets'),
  profile: (id: string) => api.get<AssetProfile>(`/api/reports/assets/${id}`),
  create: (body: Record<string, unknown>) => api.post<{ asset: AssetDto }>('/api/assets', body),
  sendToRepair: (id: string, note: string) => api.post<{ asset: AssetDto }>(`/api/assets/${id}/maintenance`, { note }),
  finishRepair: (id: string) => api.post<{ asset: AssetDto }>(`/api/assets/${id}/maintenance/complete`),
  scrap: (id: string, reason?: string) => api.post<{ notes: string[] }>(`/api/assets/${id}/scrap`, { reason }),
  proposeEdit: (id: string, body: Record<string, unknown>) => api.post<{ revision: AssetRevisionDto }>(`/api/assets/${id}/revisions`, body),
  import: (csv: string) => api.post<{ report: ImportReport }>('/api/assets/import', { csv }),
  timeline: (id: string) => api.get<{ events: AuditEventDto[] }>(`/api/reports/assets/${id}/timeline`),
  linkAccessory: (id: string, accessoryId: string) => api.post<{ accessories: AssetDto[] }>(`/api/assets/${id}/accessories`, { accessoryId }),
  unlinkAccessory: (id: string, accessoryId: string) => api.delete<{ accessories: AssetDto[] }>(`/api/assets/${id}/accessories/${accessoryId}`),
};

export const requests = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<RequestRow>>('/api/reports/requests', withTz(q), signal),
  export: (q: Query) => api.get<{ items: RequestRow[]; truncated: boolean }>('/api/reports/requests/export', withTz(q)),
  approve: (id: string) => api.post<{ request: AssetRequestDto }>(`/api/requests/${encodeURIComponent(id)}/approve`),
  reject: (id: string, reason?: string) => api.post<{ request: AssetRequestDto }>(`/api/requests/${encodeURIComponent(id)}/reject`, { reason }),
  assign: (id: string, assetId: string) => api.post<{ notes: string[] }>(`/api/requests/${encodeURIComponent(id)}/assign`, { assetId }),
  acceptReturn: (id: string, body: { toRepair?: boolean; note?: string }) =>
    api.post<{ notes: string[] }>(`/api/requests/${encodeURIComponent(id)}/return`, body),
};

export const revisions = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<RevisionRow>>('/api/reports/revisions', q, signal),
  approve: (id: string) => api.post<{ revision: AssetRevisionDto }>(`/api/revisions/${id}/approve`),
  reject: (id: string, reason: string) => api.post<{ revision: AssetRevisionDto }>(`/api/revisions/${id}/reject`, { reason }),
};

export const reports = {
  dashboard: (signal?: AbortSignal) => api.get<Dashboard>('/api/reports/dashboard', { tz: browserTimeZone }, signal),
};

export const users = {
  list: () => api.get<{ users: UserDto[] }>('/api/users'),
  setRole: (id: string, role: UserRole) => api.patch<{ user: UserDto }>(`/api/users/${id}/role`, { role }),
  setApproval: (id: string, approved: boolean) => api.patch<{ user: UserDto }>(`/api/users/${id}/approval`, { approved }),
  remove: (id: string) => api.delete<void>(`/api/users/${id}`),
};

export const audit = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<AuditEventDto>>('/api/audit', withTz(q), signal),
};

export const emails = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<EmailRow>>('/api/emails', q, signal),
  retry: (id: string) => api.post<{ ok: true }>(`/api/emails/${id}/retry`),
};

export const employees = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<EmployeeDto>>('/api/employees', q, signal),
  create: (body: Record<string, unknown>) => api.post<{ employee: EmployeeDto }>('/api/employees', body),
  update: (id: string, body: Record<string, unknown>) => api.patch<{ employee: EmployeeDto }>(`/api/employees/${id}`, body),
  setStatus: (id: string, status: 'ACTIVE' | 'LEFT') => api.post<{ employee: EmployeeDto }>(`/api/employees/${id}/status`, { status }),
  import: (csv: string) => api.post<{ report: EmployeeImportReport }>('/api/employees/import', { csv }),
  setPassword: (id: string, password: string) => api.post<void>(`/api/employees/${id}/password`, { password }),
  setAccess: (id: string, access: 'EMPLOYEE' | 'ADMIN' | 'ROOT') => api.post<{ ok: true }>(`/api/employees/${id}/access`, { access }),
  remove: (id: string) => api.delete<void>(`/api/employees/${id}`),
};

export const offboardings = {
  list: (q: Query, signal?: AbortSignal) => api.get<Page<OffboardingDto>>('/api/offboardings', q, signal),
  get: (id: string) => api.get<{ offboarding: OffboardingDto; items: OffboardingItem[] }>(`/api/offboardings/${id}`),
  start: (body: Record<string, unknown>) => api.post<{ offboarding: OffboardingDto; rejected: string[] }>('/api/offboardings', body),
  markLost: (id: string, requestId: string, note: string) =>
    api.post<{ notes: string[] }>(`/api/offboardings/${id}/items/${encodeURIComponent(requestId)}/lost`, { note }),
  complete: (id: string) => api.post<{ offboarding: OffboardingDto; markedLeft: boolean }>(`/api/offboardings/${id}/complete`),
  cancel: (id: string) => api.post<{ offboarding: OffboardingDto }>(`/api/offboardings/${id}/cancel`),
};

export const bulk = {
  approve: (requestIds: string[]) => api.post<BulkResult>('/api/bulk/approve', { requestIds }),
  returns: (requestIds: string[], body: { toRepair?: boolean; note?: string }) => api.post<BulkResult>('/api/bulk/return', { requestIds, ...body }),
  scrap: (assetIds: string[], reason?: string) => api.post<BulkResult>('/api/bulk/scrap', { assetIds, reason }),
};
