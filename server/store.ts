import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config';

function file(name: string): string {
  return path.join(config.dataDir, name);
}

export async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file(name), 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw err;
  }
}

/** mode 用于含密钥的文件，例如 0o600 */
export async function writeJson(name: string, value: unknown, mode?: number): Promise<void> {
  const target = file(name);
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode });
  await rename(tmp, target);
}

export async function listJson(dir: string): Promise<string[]> {
  try {
    return (await readdir(file(dir))).filter((f) => f.endsWith('.json')).map((f) => `${dir}/${f}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}
