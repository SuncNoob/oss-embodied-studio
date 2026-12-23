export type Tags = Record<string, string>;

export interface BucketInfo {
  name: string;
  region: string;
  storageClass?: string;
  createdAt?: string;
  /** 服务端当前实际用来访问这个 bucket 的 endpoint 主机名 */
  endpoint: string;
}

export interface ObjectItem {
  key: string;
  size: number;
  lastModified: string;
  storageClass?: string;
  /** 列举时带了 withTags 或 tags 条件才有 */
  tags?: Tags;
}

export type MatchMode = 'contains' | 'glob' | 'regex';

export interface ListFilter {
  /** 匹配目录部分（不含文件名）。多个模式之间是"或"，以 ! 开头表示排除 */
  pathPatterns: string[];
  /** 匹配文件名。多个模式之间是"或"，以 ! 开头表示排除 */
  namePatterns: string[];
  mode: MatchMode;
  /** 小写扩展名（不带点），空表示不限 */
  exts: string[];
  /** ISO 时间，按 LastModified 过滤 */
  from?: string;
  to?: string;
}

export interface ListRequest {
  prefix: string;
  recursive: boolean;
  token?: string;
  filter?: ListFilter;
  limit?: number;
  /** 每个文件带上它的标签（每个文件多一次请求） */
  withTags?: boolean;
  /** 按标签筛选：同一个键的值之间是"或"，不同键之间是"且"，null 表示没有这个键 */
  tags?: Record<string, (string | null)[]>;
  /** 只要完全没有标签的文件 */
  untagged?: boolean;
}

export interface ListResponse {
  objects: ObjectItem[];
  folders: string[];
  nextToken: string | null;
  scanned: number;
  /** 标签没读到的文件；按标签筛选时它们不在 objects 里 */
  tagsFailed?: string[];
}

export type EndpointMode = 'auto' | 'public' | 'internal';

export interface ProbeResult {
  host: string;
  ok: boolean;
  ms: number | null;
}

export interface StatusResponse {
  configured: boolean;
  mode: EndpointMode;
  effective: 'public' | 'internal' | 'custom';
  customEndpoint: string | null;
  region: string;
  accessKeyHint: string | null;
  probes: { public: ProbeResult; internal: ProbeResult } | null;
}

export interface JobState {
  id: string;
  kind: 'tag' | 'rename' | 'undo' | 'publish' | 'zip' | 'pull';
  status: 'running' | 'done';
  total: number;
  done: number;
  failed: number;
  errors: { key: string; message: string }[];
  journalId?: string;
  deliveryId?: string;
  /** pull 任务：已完成文件的字节数（含跳过的） */
  bytesDone?: number;
  /** pull 任务：全部文件的字节数 */
  bytesTotal?: number;
  /** pull 任务：本地已存在且大小相同而跳过的文件数 */
  skipped?: number;
  /** 用户已请求取消，任务正在收尾（传输停止、清理已复制部分） */
  cancelRequested?: boolean;
  /** 任务确已取消（未跑完即中止）；与 status='done' 并存，前端据此显示「已取消」而非「完成」 */
  canceled?: boolean;
}

export interface TagApplyRequest {
  keys: string[];
  set: Tags;
  remove: string[];
  /** true: 用 set 整体覆盖原有标签；false: 合并 */
  replace: boolean;
}

export interface RenameRequest {
  items: { from: string; to: string }[];
}

export interface JournalEntry {
  id: string;
  bucket: string;
  at: string;
  count: number;
  undone: boolean;
  sample: { from: string; to: string }[];
}

export interface DeliverySummary {
  id: string;
  bucket: string;
  prefix: string;
  at: string;
  count: number;
  size: number;
}

export interface DeliveryLink {
  key: string;
  size: number;
  url: string;
  /** 复制前的原文件 */
  source?: string;
  /** 请求时带了 tags: true 才有 */
  tags?: Tags;
}

export interface DeliveryLinks {
  links: DeliveryLink[];
  /** 打包过才有 */
  zip: { size: number; url: string } | null;
}

/** 「下载到本机」预演里的一个文件 */
export interface PullPlanFile {
  /** OSS 对象 key */
  key: string;
  /** 相对 prefix 的路径，已经过 Windows 安全化处理 */
  rel: string;
  size: number;
}

/** 「下载选中文件」时前端传入的待下载项（key 来自列表，size 用于进度与同大小跳过） */
export interface PullKeyItem {
  key: string;
  size: number;
}

/** 「下载到本机」的只读预演结果 */
export interface PullPlan {
  /** 本地下载根目录（LOCAL_DOWNLOAD_ROOT） */
  root: string;
  /** 本次落盘的目标目录（root + sub） */
  target: string;
  files: PullPlanFile[];
  totalBytes: number;
}

/** OSS 对象标签的合法字符：字母、数字、空格和 + - = . _ : / */
export const TAG_CHARSET = /^[a-zA-Z0-9 +\-=._:/]+$/;
export const MAX_TAGS = 10;

export function validateTag(key: string, value: string): string | null {
  if (!key) return '标签键不能为空';
  if (!value) return '标签值不能为空';
  if (key.length > 128) return '标签键最长 128 个字符';
  if (value.length > 256) return '标签值最长 256 个字符';
  if (!TAG_CHARSET.test(key) || !TAG_CHARSET.test(value)) {
    return 'OSS 标签只支持字母、数字、空格和 + - = . _ : /';
  }
  return null;
}

/** 小于等于这个大小的文件一次请求传完，更大的走分片 */
export const UPLOAD_SIMPLE_MAX = 8 * 1024 * 1024;
/** 分片上传的默认分片大小；文件特别大时会放大，保证不超过 OSS 的 10000 片上限 */
export const UPLOAD_PART_SIZE = 8 * 1024 * 1024;
/** 服务端接受的单个请求体上限 */
export const UPLOAD_PART_MAX = 64 * 1024 * 1024;
