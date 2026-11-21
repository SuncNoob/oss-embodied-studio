import os from 'node:os';
import path from 'node:path';
import type { EndpointMode } from '../shared/types';

const env = process.env;

function parseMode(value: string | undefined): EndpointMode {
  return value === 'public' || value === 'internal' ? value : 'auto';
}

/** OSS_BUCKETS=bucket-a,bucket-b@oss-cn-beijing —— 没有 ListBuckets 权限时用它直接指定 */
function parseBuckets(value: string | undefined): { name: string; region?: string }[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [name, region] = entry.split('@');
      return { name: name!, region: region || undefined };
    });
}

export const config = {
  /** 演示模式：使用内存里的假数据，不访问阿里云 */
  demo: env.OSS_DEMO === '1',
  accessKeyId: env.OSS_ACCESS_KEY_ID?.trim() ?? '',
  accessKeySecret: env.OSS_ACCESS_KEY_SECRET?.trim() ?? '',
  stsToken: env.OSS_STS_TOKEN?.trim() || undefined,
  /** 列举 bucket 时使用的地域，也是 OSS_BUCKETS 未写地域时的默认值 */
  region: env.OSS_REGION?.trim() || 'oss-cn-hangzhou',
  defaultMode: parseMode(env.OSS_ENDPOINT_MODE),
  /** 固定 endpoint（专有云、VPC 网关等）。设置后不再区分公网/内网 */
  customEndpoint: env.OSS_ENDPOINT?.trim() || null,
  buckets: parseBuckets(env.OSS_BUCKETS),
  host: env.APP_HOST?.trim() || '127.0.0.1',
  port: Number(env.APP_PORT) || 8787,
  password: env.APP_PASSWORD || '',
  dataDir: path.resolve(env.DATA_DIR?.trim() || 'data'),
  /** 「下载到本机」的落盘根目录：OSS 前缀下的文件保留相对结构放在这里面 */
  localDownloadRoot: path.resolve(env.LOCAL_DOWNLOAD_ROOT?.trim() || path.join(os.homedir(), 'Downloads', 'oss-studio')),
  production: env.NODE_ENV === 'production',
};
