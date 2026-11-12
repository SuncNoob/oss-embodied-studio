import { formatSize } from './format';
import type { Tags } from './types';

export interface PageFile {
  path: string;
  size: number;
  url: string;
  /** 复制前的原文件 */
  source?: string;
  tags?: Tags;
}

/** 下载页里那份机器可读清单的格式名，字段有不兼容的改动时加版本号 */
export const MANIFEST_SCHEMA = 'oss-embodied-studio/delivery@1';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * 交付的下载页：一个不依赖任何外部资源的 HTML 文件，里面是这次交付全部文件的签名链接。
 * OSS 默认域名会强制下载 HTML，所以收件人是先下载这个文件，再在本机打开。
 * 页面里的 <script id="manifest" type="application/json"> 是同一份内容的 JSON，给脚本和 AI 读。
 */
export function renderDeliveryPage(title: string, files: PageFile[], expiresAt: string, zip?: { size: number; url: string }): string {
  const total = files.reduce((n, f) => n + f.size, 0);
  const rows = files
    .map((f) => `<tr><td><a href="${escape(f.url)}">${escape(f.path)}</a></td><td>${formatSize(f.size)}</td></tr>`)
    .join('\n');
  // 放进 <script> 的数据要防止提前出现 </script>
  const manifest = JSON.stringify({ schema: MANIFEST_SCHEMA, name: title, expiresAt, zip: zip ?? null, files }).replace(/</g, '\\u003c');
  return `<!doctype html>
<!-- 机器可读清单（JSON）在 id 为 manifest 的 script 标签里，files[] 里是 path、size、url、tags、source -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
:root { color-scheme: light dark; --bg: #fafafa; --fg: #18181b; --dim: #71717a; --line: #e4e4e7; --accent: #18181b; --accent-ink: #fff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0c0e; --fg: #f4f4f5; --dim: #a1a1aa; --line: #27272a; --accent: #f4f4f5; --accent-ink: #18181b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 40px 16px; }
h1 { margin: 0; font-size: 20px; font-weight: 600; word-break: break-all; }
.meta { margin: 6px 0 20px; color: var(--dim); }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
button, .button { display: inline-flex; align-items: center; text-decoration: none; height: 34px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); font: inherit; cursor: pointer; }
.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
table { width: 100%; border-collapse: collapse; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
td { padding: 8px 4px; border-top: 1px solid var(--line); vertical-align: top; }
td:last-child { text-align: right; white-space: nowrap; color: var(--dim); padding-left: 16px; }
a { color: inherit; word-break: break-all; }
details { margin-top: 24px; color: var(--dim); }
pre { padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; color: var(--fg); }
</style>
</head>
<body>
<main>
<h1>${escape(title)}</h1>
<p class="meta">${files.length} 个文件 · ${formatSize(total)} · 链接有效至 <time datetime="${expiresAt}">${expiresAt}</time></p>
<div class="actions">
${zip ? `<a class="button primary" href="${escape(zip.url)}">下载 zip · ${formatSize(zip.size)}</a>\n` : ''}<button${zip ? '' : ' class="primary"'} id="all">逐个下载全部</button>
<button id="copy">复制全部链接</button>
</div>
<table>
${rows}
</table>
<details>
<summary>命令行下载</summary>
<p>把"复制全部链接"的内容存成 links.txt，然后运行：</p>
<pre>wget -c --content-disposition -i links.txt</pre>
</details>
</main>
<script id="manifest" type="application/json">${manifest}</script>
<script>
const urls = JSON.parse(document.getElementById('manifest').textContent).files.map((f) => f.url);
const time = document.querySelector('time');
time.textContent = new Date(time.dateTime).toLocaleString();
document.getElementById('all').onclick = async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  for (let i = 0; i < urls.length; i++) {
    button.textContent = (i + 1) + ' / ' + urls.length;
    const a = document.createElement('a');
    a.href = urls[i];
    a.click();
    await new Promise((r) => setTimeout(r, 800));
  }
  button.textContent = '逐个下载全部';
  button.disabled = false;
};
document.getElementById('copy').onclick = (e) => {
  const text = urls.join('\\n') + '\\n';
  const area = document.createElement('textarea');
  area.value = text;
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
  e.currentTarget.textContent = '已复制';
};
</script>
</body>
</html>
`;
}
