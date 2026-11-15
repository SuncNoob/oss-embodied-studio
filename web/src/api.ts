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
  rawUrl: (bucket: string, key: string, download = false) =>
    `/api${b(bucket)}/raw?key=${encodeURIComponent(key)}${download ? '&download=1' : ''}`,
};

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
