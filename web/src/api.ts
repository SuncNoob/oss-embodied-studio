import type { PublishItem } from '../../shared/delivery';
import type { SavedRule } from '../../shared/rules';
import type {
  BucketInfo,
  DeliveryLinks,
  DeliverySummary,
  EndpointMode,
  JobState,
  JournalEntry,
  ListRequest,
  ListResponse,
  PullKeyItem,
  PullPlan,
  StatusResponse,
  TagApplyRequest,
  Tags,
} from '../../shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const binary = body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method,
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    throw new ApiError(data?.error?.message ?? `请求失败（${res.status}）`, res.status, data?.error?.code);
  }
  return (await res.json()) as T;
}

const b = (bucket: string) => `/buckets/${encodeURIComponent(bucket)}`;

export const api = {
  session: () => request<{ authRequired: boolean; authed: boolean; demo: boolean }>('/session'),
  login: (password: string) => request<{ ok: true }>('/login', 'POST', { password }),
  status: () => request<StatusResponse>('/status'),
  setEndpoint: (mode: EndpointMode) => request<StatusResponse>('/endpoint', 'PUT', { mode }),
  saveCredentials: (creds: { accessKeyId: string; accessKeySecret: string; region: string }) =>
    request<StatusResponse>('/credentials', 'PUT', creds),
  buckets: () => request<{ buckets: BucketInfo[] }>('/buckets').then((r) => r.buckets),
  list: (bucket: string, req: ListRequest) => request<ListResponse>(`${b(bucket)}/list`, 'POST', req),
  queryTags: (bucket: string, keys: string[]) =>
    request<{ tags: Record<string, Tags>; failed: string[] }>(`${b(bucket)}/tags/query`, 'POST', { keys }),
  applyTags: (bucket: string, req: TagApplyRequest) => request<JobState>(`${b(bucket)}/tags/apply`, 'POST', req),
  rename: (bucket: string, items: { from: string; to: string }[]) =>
    request<JobState>(`${b(bucket)}/rename`, 'POST', { items }),
  job: (id: string) => request<JobState>(`/jobs/${id}`),
  cancelJob: (id: string) => request<JobState>(`/jobs/${id}/cancel`, 'POST'),
  history: () => request<{ entries: JournalEntry[] }>('/history').then((r) => r.entries),
  undo: (id: string) => request<JobState>(`/history/${id}/undo`, 'POST'),
  rules: () => request<{ rules: SavedRule[] }>('/rules').then((r) => r.rules),
  saveRules: (rules: SavedRule[]) => request<{ rules: SavedRule[] }>('/rules', 'PUT', { rules }),
  upload: (bucket: string, key: string, file: Blob, overwrite: boolean, signal?: AbortSignal) =>
    request<{ ok: true }>(`${b(bucket)}/upload?key=${encodeURIComponent(key)}${overwrite ? '&overwrite=1' : ''}`, 'PUT', file, signal),
  uploadStart: (bucket: string, key: string, overwrite: boolean, signal?: AbortSignal) =>
    request<{ uploadId: string }>(`${b(bucket)}/upload/multipart`, 'POST', { key, overwrite }, signal).then((r) => r.uploadId),
  uploadPart: (bucket: string, key: string, uploadId: string, n: number, chunk: Blob, signal?: AbortSignal) =>
    request<{ etag: string }>(
      `${b(bucket)}/upload/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&n=${n}`,
      'PUT',
      chunk,
      signal,
    ).then((r) => r.etag),
  uploadComplete: (
    bucket: string,
    key: string,
    uploadId: string,
    parts: { number: number; etag: string }[],
    overwrite: boolean,
    signal?: AbortSignal,
  ) => request<{ ok: true }>(`${b(bucket)}/upload/complete`, 'POST', { key, uploadId, parts, overwrite }, signal),
  uploadAbort: (bucket: string, key: string, uploadId: string) =>
    request<{ ok: true }>(`${b(bucket)}/upload/abort`, 'POST', { key, uploadId }),
  publish: (bucket: string, prefix: string, items: PublishItem[]) => request<JobState>(`${b(bucket)}/publish`, 'POST', { prefix, items }),
  deliveries: (bucket: string) =>
    request<{ deliveries: DeliverySummary[] }>(`${b(bucket)}/deliveries`).then((r) => r.deliveries),
  deliveryLinks: (id: string, expires: number) =>
    request<DeliveryLinks>(`/deliveries/${encodeURIComponent(id)}/links`, 'POST', { expires }),
  zip: (id: string) => request<JobState>(`/deliveries/${encodeURIComponent(id)}/zip`, 'POST'),
  deliveryPage: (id: string, expires: number) =>
    request<{ url: string }>(`/deliveries/${encodeURIComponent(id)}/page`, 'POST', { expires }).then((r) => r.url),
  fileLink: (bucket: string, key: string, expires: number) =>
    request<{ url: string }>(`${b(bucket)}/link`, 'POST', { key, expires }).then((r) => r.url),
  pullLocalPlan: (bucket: string, prefix: string, sub: string, items?: PullKeyItem[]) =>
    request<PullPlan>(`${b(bucket)}/pull-local/plan`, 'POST', { prefix, sub, ...(items ? { items } : {}) }),
  pullLocalStart: (bucket: string, prefix: string, sub: string, items?: PullKeyItem[]) =>
    request<{ jobId: string }>(`${b(bucket)}/pull-local`, 'POST', { prefix, sub, ...(items ? { items } : {}) }).then((r) => r.jobId),
  rawUrl: (bucket: string, key: string, download = false) =>
    `/api${b(bucket)}/raw?key=${encodeURIComponent(key)}${download ? '&download=1' : ''}`,

  // ---- 交付规则包（profile）与只读清单 ----
  profiles: () =>
    request<{ profiles: ProfileSummary[] }>('/profiles').then((r) => r.profiles),
  profile: (id: string, version: string) =>
    request<{ profile: ProfileDetail }>(`/profiles/${encodeURIComponent(id)}/${encodeURIComponent(version)}`).then((r) => r.profile),
  assemblePlan: (bucket: string, req: AssemblePlanRequest) =>
    request<AssemblePlanResponse>(`${b(bucket)}/assemble-plan`, 'POST', req),
  renamePlan: (bucket: string, req: RenamePlanRequest) =>
    request<RenamePlanResponse>(`${b(bucket)}/rename-plan`, 'POST', req),
};

/** 规则包摘要（GET /api/profiles） */
export interface ProfileSummary {
  profileId: string;
  version: string;
  mode: 'assemble' | 'rename' | 'passthrough';
  customer: string;
  label: string;
  status: 'frozen' | 'draft';
  hash: string;
}

/** 规则包全文（GET /api/profiles/:id/:ver）——前端只用到展示字段 */
export interface ProfileDetail extends ProfileSummary {
  note?: string;
  validation: string[];
  structure: Record<string, unknown>;
  matching?: Record<string, unknown>;
  naming?: Record<string, unknown>;
  scope: Record<string, unknown>;
}

export interface AssemblePlanRequest {
  sitePrefix: string;
  deliveryRoot: string;
  windowS?: number;
  gapLimitS?: number;
}

export interface RenamePlanRequest {
  profileId?: string;
  sessionPrefix: string;
  deliveryPrefix: string;
}

/** 清单里的一个待发布项；可直接喂给 api.publish */
export interface PlanItem {
  source: string;
  target: string;
  role?: string;
  size?: number;
  part?: string;
}

export interface AssemblePlanResponse {
  plan: {
    version: number;
    kind: string;
    sitePrefix: string;
    siteDigest: string;
    batches: {
      session: string;
      device: string | null;
      branch: string | null;
      deliveryPrefix: string;
      digest: string;
      items: PlanItem[];
      warnings: string[];
      notes: string[];
    }[];
    warnings: string[];
    notes: string[];
    orphans: string[];
  } | null;
  sessions: {
    session: string; device: string | null; branch: string | null;
    items: number; blocking: string[]; warnings: string[]; notes: string[];
    pairDetail: Record<string, string[]>;
  }[];
  orphans: string[];
  warnings: string[];
  notes: string[];
  blocking: string[];
}

export interface RenamePlanResponse {
  plan: {
    version: number;
    kind: string;
    sessionPrefix: string;
    deliveryPrefix: string;
    digest: string;
    items: PlanItem[];
    warnings: string[];
    notes: string[];
  } | null;
  result: {
    blocking: string[];
    warnings: string[];
    notes: string[];
    renames: [string, string][];
    extras: string[];
    files: number;
  };
}

/** 等后台任务跑完 */
export async function waitForJob(job: JobState, onProgress?: (job: JobState) => void): Promise<JobState> {
  let current = job;
  while (current.status === 'running') {
    await new Promise((r) => setTimeout(r, 400));
    current = await api.job(current.id);
    onProgress?.(current);
  }
  return current;
}
