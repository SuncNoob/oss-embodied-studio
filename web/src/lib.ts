import { Box, Braces, Database, FileArchive, FileText, Film, Image, Radar, Waypoints } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { extOf } from '../../shared/filters';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export { formatSize } from '../../shared/format';

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatTime(iso: string): string {
  return timeFormat.format(new Date(iso)).replace(/\//g, '-');
}

/**
 * 复制到剪贴板，返回是否成功。navigator.clipboard 只在 https / localhost 下可用，
 * 而且异步请求之后浏览器可能拒绝写入，这两种情况都退回 execCommand。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试 execCommand
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}

export interface Modality {
  id: string;
  label: string;
  icon: LucideIcon;
  color: string;
  exts: string[];
}

/** 具身智能数据里常见的文件类型 */
export const MODALITIES: Modality[] = [
  { id: 'video', label: '视频', icon: Film, color: '#ff8a5c', exts: ['mp4', 'mov', 'avi', 'mkv', 'webm'] },
  { id: 'image', label: '图像', icon: Image, color: '#6cb6ff', exts: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'tiff', 'exr'] },
  {
    id: 'traj',
    label: '轨迹',
    icon: Waypoints,
    color: '#c4a5ff',
    exts: ['hdf5', 'h5', 'npz', 'npy', 'parquet', 'zarr', 'tfrecord', 'pkl', 'pt', 'safetensors'],
  },
  { id: 'bag', label: 'Bag', icon: Database, color: '#ffd166', exts: ['bag', 'mcap', 'db3'] },
  { id: 'cloud', label: '点云', icon: Radar, color: '#5eead4', exts: ['pcd', 'ply', 'las', 'laz'] },
  {
    id: 'meta',
    label: '元数据',
    icon: Braces,
    color: '#9ba2ad',
    exts: ['json', 'jsonl', 'yaml', 'yml', 'csv', 'txt', 'md', 'xml', 'urdf', 'toml'],
  },
];

const BY_EXT = new Map(MODALITIES.flatMap((m) => m.exts.map((e) => [e, m] as const)));
const ARCHIVE: Modality = { id: 'archive', label: '压缩包', icon: FileArchive, color: '#9ba2ad', exts: [] };
const MODEL: Modality = { id: 'model', label: '模型', icon: Box, color: '#9ba2ad', exts: [] };
const OTHER: Modality = { id: 'other', label: '文件', icon: FileText, color: '#626974', exts: [] };

export function modalityOf(name: string): Modality {
  const ext = extOf(name);
  const found = BY_EXT.get(ext);
  if (found) return found;
  if (['zip', 'tar', 'gz', 'zst', '7z'].includes(ext)) return ARCHIVE;
  if (['onnx', 'ckpt', 'pth', 'stl', 'obj', 'glb'].includes(ext)) return MODEL;
  return OTHER;
}

const IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);
const VIDEO = new Set(['mp4', 'webm', 'mov']);
const TEXT = new Set(['json', 'jsonl', 'yaml', 'yml', 'csv', 'txt', 'md', 'xml', 'urdf', 'toml', 'log']);

export function previewKind(name: string): 'image' | 'video' | 'text' | null {
  const ext = extOf(name);
  if (IMAGE.has(ext)) return 'image';
  if (VIDEO.has(ext)) return 'video';
  if (TEXT.has(ext)) return 'text';
  return null;
}

/** datetime-local 输入框的值（本地时间）转 ISO */
export function localToIso(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function isoToLocal(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}
