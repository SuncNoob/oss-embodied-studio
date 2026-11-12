import archiver from 'archiver';
import { openObject, uploadStream } from './oss';

/** 超过这个总大小就用 ZIP64，否则一些老的解压工具打不开 */
const ZIP64_THRESHOLD = 4_000_000_000;

/**
 * 把一批对象按顺序读出来，流式写成 zip 并分片上传回 OSS。
 * 不压缩（视频、点云本来就压不动，省 CPU），内存里只有一个上传分片。返回 zip 大小。
 */
export async function packZip(
  bucket: string,
  zipKey: string,
  files: { key: string; size: number; name: string }[],
  onFile: () => void,
): Promise<number> {
  const forceZip64 = files.reduce((n, f) => n + f.size, 0) > ZIP64_THRESHOLD;
  const archive = archiver('zip', { store: true, forceZip64 });
  const upload = uploadStream(bucket, zipKey, archive, 'application/zip');
  // 打包或上传任何一边出错，都要让另一边停下来
  const failed = new Promise<never>((_, reject) => {
    archive.on('error', reject);
    upload.catch(reject);
  });
  failed.catch(() => {});
  try {
    for (const file of files) {
      const { stream } = await openObject(bucket, file.key);
      const written = new Promise((resolve) => archive.once('entry', resolve));
      archive.append(stream, { name: file.name });
      await Promise.race([written, failed]);
      onFile();
    }
    await Promise.race([archive.finalize(), failed]);
    return await upload;
  } catch (err) {
    // 让 uploadStream 的读取抛错，从而放弃分片上传，不会留下半个 zip
    archive.destroy(err as Error);
    await upload.catch(() => {});
    throw err;
  }
}
