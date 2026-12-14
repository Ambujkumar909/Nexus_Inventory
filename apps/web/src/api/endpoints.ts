import type {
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
  TrackResult,
  UserDto,
  UserRole,
} from '@nexus/shared/browser';
import { api, browserTimeZone, type Query } from './client';

const withTz = (q: Query) => ({ ...q, tz: browserTimeZone });

export const auth = {
  me: () => api.get<{ user: UserDto }>('/api/auth/me'),
  signIn: (email: string, password: string) => api.publicPost<{ user: UserDto }>('/api/auth/sign-in', { email, password }),
  signUp: (body: { name: string; employeeId: string; email: string; mobileNumber: string; password: string }) =>
    api.publicPost<{ message: string }>('/api/auth/sign-up', body),
  signOut: () => api.post<void>('/api/auth/sign-out'),
  changePassword: (currentPassword: string, newPassword: string) => api.post<void>('/api/auth/password', { currentPassword, newPassword }),
};

export const publicApi = {
  submitRequest: (body: Record<string, unknown>) => api.publicPost<{ id: string; status: string }>('/api/public/requests', body),
  track: (requestId: string, employeeId: string) => api.publicPost<{ request: TrackResult }>('/api/public/track', { requestId, employeeId }),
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
