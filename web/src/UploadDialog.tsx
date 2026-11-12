import { FilePlus2, FolderPlus, UploadCloud, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { useJobs } from './jobs';
import { cx, formatSize } from './lib';
import { Button, Checkbox, Input, Label, Modal } from './ui';
import { collectDropped, fromInput, normalizePrefix, uploadAll } from './upload';
import type { UploadItem } from './upload';

const PREVIEW = 6;

export function UploadDialog({
  bucket,
  prefix,
  initial,
  onClose,
}: {
  bucket: string;
  prefix: string;
  initial: UploadItem[];
  onClose: () => void;
}) {
  const jobs = useJobs();
  const [dest, setDest] = useState(prefix);
  const [items, setItems] = useState<UploadItem[]>(initial);
  const [overwrite, setOverwrite] = useState(false);
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const target = normalizePrefix(dest);
  const totalSize = useMemo(() => items.reduce((n, i) => n + i.file.size, 0), [items]);

  // 同一路径只保留最后一次选择的文件
  const add = (more: UploadItem[]) => setItems((list) => [...new Map([...list, ...more].map((i) => [i.path, i])).values()]);

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) add(fromInput(e.target.files));
    e.target.value = '';
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    void collectDropped(e.dataTransfer).then(add);
  };

  const submit = () => {
    void jobs.run(
      `上传 ${items.length} 个文件到 ${bucket}`,
      items.length,
      (ctx) => uploadAll(bucket, target, items, overwrite, ctx),
      () => window.dispatchEvent(new Event('oes:refresh')),
    );
    onClose();
  };

  return (
    <Modal
      title="上传文件"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={items.length === 0} onClick={submit}>
            <UploadCloud size={14} />
            上传{items.length > 0 && ` ${items.length.toLocaleString()} 个文件`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <section>
          <Label>上传到</Label>
          <div className="flex items-center gap-1.5">
            <span className="shrink-0 font-mono text-xs text-faint">{bucket}/</span>
            <Input mono aria-label="目标目录" placeholder="根目录" value={dest} onChange={(e) => setDest(e.target.value)} />
          </div>
        </section>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
          className={cx(
            'flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-6 transition-colors',
            over ? 'border-accent bg-accent-soft' : 'border-line',
          )}
        >
          <UploadCloud size={22} className="text-faint" />
          <p className="text-dim">把文件或文件夹拖到这里</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => fileInput.current?.click()}>
              <FilePlus2 size={13} />
              选择文件
            </Button>
            <Button size="sm" onClick={() => folderInput.current?.click()}>
              <FolderPlus size={13} />
              选择文件夹
            </Button>
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={pick} />
          <input ref={folderInput} type="file" multiple hidden onChange={pick} {...{ webkitdirectory: '' }} />
        </div>

        {items.length > 0 && (
          <section>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs text-dim">
                {items.length.toLocaleString()} 个文件 <span className="font-mono text-faint">· {formatSize(totalSize)}</span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => setItems([])}>
                <X size={12} />
                清空
              </Button>
            </div>
            <ul className="space-y-0.5 rounded-lg border border-line bg-bg p-2 font-mono text-[11px]">
              {items.slice(0, PREVIEW).map((i) => (
                <li key={i.path} className="flex gap-3">
                  <span className="min-w-0 flex-1 truncate" title={target + i.path}>
                    <span className="text-faint">{target}</span>
                    {i.path}
                  </span>
                  <span className="shrink-0 text-faint">{formatSize(i.file.size)}</span>
                </li>
              ))}
              {items.length > PREVIEW && <li className="text-faint">还有 {(items.length - PREVIEW).toLocaleString()} 个</li>}
            </ul>
          </section>
        )}

        <label className="flex cursor-pointer items-center gap-2 text-xs text-dim">
          <Checkbox label="覆盖同名文件" checked={overwrite} onChange={setOverwrite} />
          覆盖同名文件
        </label>
      </div>
    </Modal>
  );
}
