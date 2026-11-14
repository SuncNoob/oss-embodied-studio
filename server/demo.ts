import { Readable } from 'node:stream';
import type { Tags } from '../shared/types';
import type { OssClient } from './oss';

/**
 * 演示模式（OSS_DEMO=1）：内存里的假 bucket，不访问阿里云。
 * 用来在没有 AccessKey 的环境里试用界面，也用于离线验证列表、标签和重命名流程。
 */
interface DemoObject {
  size: number;
  lastModified: string;
  storageClass: string;
  tags: Tags;
  /** demo 模式下上传对象时保留真实字节，使 /raw 能回放内容（仅内存，不落盘） */
  data?: Buffer;
}

const buckets = new Map<string, { region: string; objects: Map<string, DemoObject> }>();

function notFound(): Error {
  return Object.assign(new Error('Object not exists'), { status: 404, code: 'NoSuchKey' });
}

function seed(): void {
  const day = (d: number, h = 9, m = 0) => new Date(Date.UTC(2026, 10, d, h, m)).toISOString();
  const raw = new Map<string, DemoObject>();
  const add = (key: string, size: number, lastModified: string, tags: Tags = {}) =>
    raw.set(key, { size, lastModified, storageClass: 'Standard', tags });

  const tasks = ['Pick Cup', 'Open Drawer', 'Fold Towel'];
  for (let d = 3; d <= 9; d++) {
    for (let i = 1; i <= 14; i++) {
      const task = tasks[(d + i) % tasks.length]!;
      const base = `teleop/2026-11-${String(d).padStart(2, '0')}/${task} (${i})`;
      const tagged: Tags = i % 3 === 0 ? {} : { task: task.toLowerCase().replace(/ /g, '_'), robot: i % 2 ? 'franka' : 'aloha' };
      add(`${base}.MP4`, 38_000_000 + i * 913_117, day(d, 9, i), tagged);
      add(`${base}.hdf5`, 212_000_000 + i * 4_100_331, day(d, 9, i), tagged);
      add(`${base}.json`, 1800 + i * 13, day(d, 9, i), tagged);
    }
  }
  for (let i = 1; i <= 24; i++) {
    add(`rosbags/Warehouse Nav ${i}.mcap`, 1_480_000_000 + i * 20_113_009, day(1 + (i % 10), 14, i), i % 4 ? {} : { scene: 'warehouse' });
  }
  for (const cam of ['Camera Left', 'Camera Right', 'Wrist Cam']) {
    add(`calib/${cam}.yaml`, 912, day(2, 8), { modality: 'calibration' });
    add(`calib/${cam} Intrinsics.json`, 640, day(2, 8));
  }
  for (let i = 1; i <= 40; i++) add(`frames/scene-A/IMG_${1000 + i}.JPG`, 2_400_000 + i * 3001, day(8, 16, i));
  add('README.md', 2048, day(1));
  buckets.set('embodied-raw', { region: 'oss-cn-hangzhou', objects: raw });

  const curated = new Map<string, DemoObject>();
  for (let i = 1; i <= 30; i++) {
    const n = String(i).padStart(6, '0');
    const tags: Tags = { task: 'pick_cup', robot: 'franka', split: i % 10 === 0 ? 'val' : 'train', qc: 'pass' };
    curated.set(`pick_cup/franka/20261105/episode_${n}.mp4`, { size: 41_000_000, lastModified: day(5, 12, i), storageClass: 'Standard', tags });
    curated.set(`pick_cup/franka/20261105/episode_${n}.hdf5`, { size: 230_000_000, lastModified: day(5, 12, i), storageClass: 'Standard', tags });
  }
  buckets.set('embodied-curated', { region: 'oss-cn-beijing', objects: curated });
}
seed();

const uploads = new Map<string, Map<number, number>>();
let uploadSeq = 0;

function assertWritable(objects: Map<string, DemoObject>, key: string, options?: Record<string, unknown>): void {
  const headers = options?.headers as Record<string, string> | undefined;
  if (headers?.['x-oss-forbid-overwrite'] === 'true' && objects.has(key)) {
    throw Object.assign(new Error('The object you specified already exists and can not be overwritten.'), {
      status: 409,
      code: 'FileAlreadyExists',
    });
  }
}

const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export function demoClient(bucket?: string): OssClient {
  const store = () => {
    const b = bucket ? buckets.get(bucket) : undefined;
    if (!b) throw Object.assign(new Error('The specified bucket does not exist.'), { status: 404, code: 'NoSuchBucket' });
    return b.objects;
  };
  const get = (key: string) => {
    const obj = store().get(key);
    if (!obj) throw notFound();
    return obj;
  };
  return {
    /** 演示数据只在本机内存里，下载链接指向本服务的转发接口 */
    async signatureUrlV4(_method, _expires, _request, key) {
      return `/api/buckets/${encodeURIComponent(bucket ?? '')}/raw?key=${encodeURIComponent(key)}&download=1`;
    },
    async listBuckets() {
      return {
        buckets: [...buckets].map(([name, b]) => ({
          name,
          region: b.region,
          creationDate: '2026-10-01T00:00:00.000Z',
          storageClass: 'Standard',
        })),
        isTruncated: false,
        nextMarker: null,
      };
    },
    async listV2(query) {
      const prefix = (query.prefix as string) ?? '';
      const delimiter = query.delimiter as string | undefined;
      const max = (query['max-keys'] as number) ?? 100;
      const after = (query['continuation-token'] as string) ?? '';
      const keys = [...store().keys()].filter((k) => k.startsWith(prefix)).sort();
      const objects: Awaited<ReturnType<OssClient['listV2']>>['objects'] = [];
      const prefixes = new Set<string>();
      let last = '';
      let truncated = false;
      for (const key of keys) {
        const rest = key.slice(prefix.length);
        const cut = delimiter ? rest.indexOf(delimiter) : -1;
        const entry = cut >= 0 ? prefix + rest.slice(0, cut + 1) : key;
        if (entry <= after || (cut >= 0 && prefixes.has(entry))) continue;
        if (objects.length + prefixes.size >= max) {
          truncated = true;
          break;
        }
        if (cut >= 0) prefixes.add(entry);
        else {
          const o = store().get(key)!;
          objects.push({ name: key, size: o.size, lastModified: o.lastModified, storageClass: o.storageClass });
        }
        // 续传标记取"目录"能覆盖的最大 key，下一页就不会再回到这个目录里
        last = cut >= 0 ? `${entry}￿` : key;
      }
      return { objects, prefixes: prefixes.size ? [...prefixes] : null, isTruncated: truncated, nextContinuationToken: truncated ? last : null };
    },
    async head(key) {
      return { res: { headers: { 'content-length': String(get(key).size) } } };
    },
    async getObjectTagging(key) {
      return { tag: { ...get(key).tags } };
    },
    async putObjectTagging(key, tag) {
      get(key).tags = { ...tag };
    },
    async deleteObjectTagging(key) {
      get(key).tags = {};
    },
    async copy(to, from) {
      store().set(to, { ...get(from), tags: { ...get(from).tags }, data: get(from).data });
    },
    async multipartUploadCopy(to, source) {
      store().set(to, { ...get(source.sourceKey), tags: {} });
    },
    async delete(key) {
      store().delete(key);
    },
    async put(key, body, options) {
      assertWritable(store(), key, options);
      store().set(key, { size: body.length, lastModified: new Date().toISOString(), storageClass: 'Standard', tags: {}, data: body });
    },
    async initMultipartUpload(key, options) {
      assertWritable(store(), key, options);
      const uploadId = `demo-${++uploadSeq}`;
      uploads.set(uploadId, new Map());
      return { uploadId };
    },
    async _uploadPart(_key, uploadId, partNumber, data) {
      const parts = uploads.get(uploadId);
      if (!parts) throw Object.assign(new Error('The specified upload does not exist.'), { status: 404, code: 'NoSuchUpload' });
      data.stream.resume();
      parts.set(partNumber, data.size);
      return { etag: `"demo-${partNumber}"` };
    },
    async completeMultipartUpload(key, uploadId, parts, options) {
      const stored = uploads.get(uploadId);
      if (!stored) throw Object.assign(new Error('The specified upload does not exist.'), { status: 404, code: 'NoSuchUpload' });
      assertWritable(store(), key, options);
      const size = parts.reduce((n, p) => n + (stored.get(p.number) ?? 0), 0);
      store().set(key, { size, lastModified: new Date().toISOString(), storageClass: 'Standard', tags: {} });
      uploads.delete(uploadId);
    },
    async abortMultipartUpload(_key, uploadId) {
      uploads.delete(uploadId);
    },
    async getStream(key) {
      const obj = get(key);
      // 上传对象保留了真实字节：直接回放内容（截图等图片仍回退像素图）
      if (obj.data) {
        const body = obj.data;
        return { stream: Readable.from([body]), res: { status: 200, headers: { 'content-length': String(body.length) } } };
      }
      const isImage = /\.(jpe?g|png)$/i.test(key);
      const body = isImage
        ? PIXEL_PNG
        : Buffer.from(JSON.stringify({ demo: true, key, size: obj.size, lastModified: obj.lastModified, tags: obj.tags }, null, 2));
      return { stream: Readable.from([body]), res: { status: 200, headers: { 'content-length': String(body.length) } } };
    },
  };
}
