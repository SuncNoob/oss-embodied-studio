import { LINK_EXPIRY_MAX } from '../shared/delivery';
import { MANIFEST_SCHEMA } from '../shared/delivery-page';
import { BUILTIN_RULES, TEMPLATE_TOKENS } from '../shared/rules';
import { TAG_SCHEMA } from '../shared/tag-schema';
import { MAX_TAGS } from '../shared/types';

const cell = (s: string) => s.replace(/\|/g, '\\|');

/** 给脚本和 AI 读的接口说明。标签约定和内置规则直接取自代码，不会和实际行为不一致 */
export function renderGuide({ base, authRequired, maxBatch }: { base: string; authRequired: boolean; maxBatch: number }): string {
  const auth = authRequired ? ` -H 'Authorization: Bearer <APP_PASSWORD>'` : '';
  const curl = (path: string, body?: string) =>
    body === undefined ? `curl -s${auth} ${base}${path}` : `curl -s${auth} -H 'Content-Type: application/json' ${base}${path} -d '${body}'`;
  const tagRows = TAG_SCHEMA.map((t) => {
    const values = t.values.map((v) => (v.label === v.value ? `\`${v.value}\`` : `\`${v.value}\` ${v.label}`)).join('、');
    return `| \`${t.key}\` | ${cell(t.description)} | ${values || '—'} | ${t.closed ? '只能用这些值' : '可以写别的值'} |`;
  }).join('\n');
  const ruleRows = BUILTIN_RULES.map((r) => {
    const detail = r.rule.type === 'template' ? r.rule.template : r.rule.type === 'regex' ? `/${r.rule.pattern}/${r.rule.flags} → ${r.rule.replacement}` : r.rule.style;
    return `| \`${r.id}\` | ${cell(r.description ?? r.name)} | \`${cell(detail)}\` |`;
  }).join('\n');
  const tokenRows = TEMPLATE_TOKENS.map((t) => `| \`${cell(t.token)}\` | ${cell(t.label)} |`).join('\n');

  return `# OSS Embodied Studio 接口说明

阿里云 OSS 上的具身智能数据工具：列文件、打标签（含质检）、改名、发布交付。这份说明给脚本和 AI 用，网页用的是同一套接口。

- 地址：\`${base}\`，请求体和返回都是 JSON。
- 认证：${authRequired ? '每个请求带 `Authorization: Bearer <APP_PASSWORD>`。' : '这个实例没有设置密码，不需要认证。'}
- 出错时返回 4xx 或 5xx，内容是 \`{"error":{"code":"…","message":"…"}}\`。
- 文件用 key（bucket 里的完整路径）表示；文件夹以 \`/\` 结尾。
- 打标签、改名、发布、打包会立刻返回一个任务 \`{"id","status","total","done","failed","errors"}\`。用 \`GET /api/jobs/{id}?wait=30\` 等它结束（最多等 60 秒，返回时 \`status\` 还是 \`running\` 就再请求一次）。\`status\` 为 \`done\` 且 \`failed\` 为 0 才是全部成功，\`errors\` 里是失败的文件和原因。
- 一次请求最多 ${maxBatch.toLocaleString('en-US')} 个文件。

## 接口

| 方法和路径 | 作用 |
| --- | --- |
| \`GET /api/buckets\` | 列出 bucket |
| \`POST /api/buckets/{bucket}/list\` | 列文件，可以按路径、文件名、时间、标签筛选 |
| \`GET /api/tag-schema\` | 标签约定（下面"标签"一节的 JSON 版） |
| \`POST /api/buckets/{bucket}/tags/query\` | 读一批文件的标签，\`{"keys":[…]}\`，最多 1000 个 |
| \`POST /api/buckets/{bucket}/tags/apply\` | 批量写标签，返回任务 |
| \`POST /api/buckets/{bucket}/rename/plan\` | 预览按规则改名的结果，不改动文件 |
| \`POST /api/buckets/{bucket}/rename\` | 按给定的对应关系改名，返回任务 |
| \`GET /api/history\`、\`POST /api/history/{id}/undo\` | 改名记录、撤销一次改名 |
| \`POST /api/buckets/{bucket}/publish\` | 复制到交付目录，可以给每一项另起名字，返回任务 |
| \`GET /api/buckets/{bucket}/deliveries\` | 交付记录 |
| \`POST /api/deliveries/{id}/links\` | 这次交付每个文件的下载链接 |
| \`POST /api/deliveries/{id}/zip\` | 打成一个 zip，返回任务 |
| \`POST /api/deliveries/{id}/page\` | 总链接：一个包含全部链接的下载页 |
| \`POST /api/buckets/{bucket}/pull-local/plan\` | 预演「下载到本机」：要下载哪些文件、落在哪个目录、总大小，只读 |
| \`POST /api/buckets/{bucket}/pull-local\` | 把前缀下的文件下载到运行本服务的这台机器，返回任务 |
| \`POST /api/buckets/{bucket}/link\` | 单个文件的下载链接，\`{"key","expires"}\` |
| \`GET /api/buckets/{bucket}/raw?key=…\` | 读文件内容，支持 \`Range\`；加 \`&download=1\` 按附件下载 |
| \`GET /api/jobs/{id}?wait=30\` | 任务进度 |

## 列文件

\`\`\`bash
${curl('/api/buckets/{bucket}/list', '{"prefix":"raw/","recursive":true,"withTags":true,"tags":{"qc":[null,"review"]},"limit":500}')}
\`\`\`

- \`prefix\`：只看这个目录下的文件。\`recursive\` 为 true 时包含子目录；为 false 时只列这一层，子目录在返回的 \`folders\` 里。
- \`filter\`：\`{"pathPatterns":[…],"namePatterns":[…],"mode":"contains|glob|regex","exts":["mp4"],"from":"ISO 时间","to":"ISO 时间"}\`。多个模式之间是"或"，\`!\` 开头表示排除。
- \`withTags\`：每个文件带上 \`tags\`。
- \`tags\`：按标签筛选。同一个键的值之间是"或"，不同键之间是"且"，\`null\` 表示没有这个键。上面的例子是"还没质检或待复核"。\`untagged\` 为 true 时只要完全没有标签的文件。
- 返回 \`{"objects":[{"key","size","lastModified","tags"}],"folders":[…],"nextToken","scanned"}\`。\`nextToken\` 不是 null 就把它作为 \`token\` 再请求下一页；按标签筛选时一页可能不满 \`limit\` 条。\`tagsFailed\` 里是标签没读到的文件。

## 标签

写入的是 OSS 对象标签。每个文件最多 ${MAX_TAGS} 个，键和值只能用字母、数字、空格和 \`+ - = . _ : /\`，不支持中文。

| 键 | 含义 | 取值 | |
| --- | --- | --- | --- |
${tagRows}

不在表里的键可以自由使用。写标签：

\`\`\`bash
${curl('/api/buckets/{bucket}/tags/apply', '{"keys":["raw/a.mp4"],"set":{"qc":"fail","qc_reason":"blur","qc_by":"ai:<模型名>"},"remove":[]}')}
\`\`\`

- \`set\` 和原有标签合并，同名键被覆盖；\`remove\` 里的键被删掉；\`"replace":true\` 时清掉原有标签、只保留 \`set\`。
- 质检的写法：通过写 \`qc=pass\` 并移除 \`qc_reason\`；不通过或待复核写 \`qc\` 和 \`qc_reason\`；\`qc_by\` 写明是谁判断的。

## 改名

OSS 没有原地改名：改名是复制到新 key、成功后删除原文件。目标已存在时那一项失败，不会覆盖。

知道每个文件的新名字时直接提交对应关系：

\`\`\`bash
${curl('/api/buckets/{bucket}/rename', '{"items":[{"from":"raw/IMG 0001.MP4","to":"raw/episode_000001.mp4"}]}')}
\`\`\`

想按规则批量改时先预览。请求体和列文件相同，另外给 \`ruleId\` 或 \`rule\`：

\`\`\`bash
${curl('/api/buckets/{bucket}/rename/plan', '{"prefix":"raw/","recursive":true,"rule":{"type":"template","template":"{tag:task=untagged|snake}/episode_{seq:6}{ext}","scope":"name"}}')}
\`\`\`

返回 \`{"plan":[{"from","to","status","reason"}],"summary":{"ok","unchanged","invalid","conflict"},"nextToken"}\`。把 \`status\` 为 \`ok\` 的条目作为 \`items\` 交给 \`/rename\`。预览只在这次列出的文件里检查重名，执行时服务端会再检查一遍。任务结束后的 \`journalId\` 可以用来撤销。

\`rule\` 有三种：\`{"type":"clean","style":"snake|kebab"}\`、\`{"type":"template","template":"…"}\`、\`{"type":"regex","pattern":"…","flags":"g","replacement":"…"}\`。\`scope\` 为 \`name\`（默认）时只改文件名，为 \`path\` 时改整个 key。

| ruleId | 作用 | 内容 |
| --- | --- | --- |
${ruleRows}

| 模板占位符 | 含义 |
| --- | --- |
${tokenRows}

## 发布交付

把文件复制到交付目录（原文件保留），然后生成下载链接。

\`\`\`bash
${curl('/api/buckets/{bucket}/publish', '{"prefix":"delivery/batch_01/","items":[{"source":"raw/day1/","target":"kitchen"},{"source":"raw/notes.txt","target":"README.txt"},{"source":"raw/keep.mp4"}]}')}
\`\`\`

- \`source\`：文件的 key，或以 \`/\` 结尾的文件夹（包含其中全部文件）。
- \`target\`：在交付目录里的相对路径，可以带子目录；文件夹的 \`target\` 是新的文件夹路径，里面的结构不变。不写就保留原路径（去掉所有 \`source\` 共同的上级目录）。
- 要改文件夹里面某个子文件夹或文件的名字，就再加一项，\`source\` 写它自己、\`target\` 写完整的相对路径。每个文件由包含它的最具体的一项决定。
- \`"exclude":true\`：不发布这一项，用来从文件夹里去掉某个子文件夹或文件，例如 \`{"source":"raw/day1/imu/","exclude":true}\`。
- 两个不同的文件得到同一个目标路径时整个请求被拒绝；目标已存在时那一项失败。
- 任务结束后的 \`deliveryId\` 用来取链接：

\`\`\`bash
${curl('/api/deliveries/{deliveryId}/links', `{"expires":${LINK_EXPIRY_MAX},"tags":true}`)}
\`\`\`

返回 \`{"links":[{"key","size","url","source","tags"}],"zip":{"size","url"}|null}\`。\`expires\` 是秒，60 到 ${LINK_EXPIRY_MAX}（7 天）。链接指向公网，过期后重新请求即可。

\`/page\` 返回的总链接是一个 HTML 下载页，里面 \`id\` 为 \`manifest\` 的 script 标签是同一份内容的 JSON（格式 \`${MANIFEST_SCHEMA}\`）：\`{"schema","name","expiresAt","zip","files":[{"path","size","url","source","tags"}]}\`。

## 下载到本机

给运行本服务的那台机器（云电脑 / ECS）整目录拉数据时用这个，不产生 OSS 副本、不占额外存储：

\`\`\`bash
${curl('/api/buckets/{bucket}/pull-local/plan', '{"prefix":"delivery/batch_01/","sub":"batch_01"}')}
\`\`\`

预演返回 \`{"root","target","files":[{"key","rel","size"}],"totalBytes"}\`：\`root\` 是落盘根目录（\`LOCAL_DOWNLOAD_ROOT\`，默认 \`~/Downloads/oss-studio\`），\`target\` 是本次目录（\`root\` 加 \`sub\`），\`rel\` 是相对 \`target\` 的路径。

\`\`\`bash
${curl('/api/buckets/{bucket}/pull-local', '{"prefix":"delivery/batch_01/","sub":"batch_01"}')}
\`\`\`

- 返回 \`{"jobId"}\`，用 \`GET /api/jobs/{jobId}\` 看进度：\`total\`/\`done\` 是文件数，\`bytesTotal\`/\`bytesDone\` 是字节，\`skipped\` 是本地已存在且大小相同而跳过的数量，\`failed\` 与 \`errors\` 是失败项。
- 只读 OSS，不写不删；\`_download/\`（下载页与 zip）自动排除。重复调用同一个前缀就是续传：下好的文件按大小跳过。
- \`sub\` 只能是 \`root\` 下面的相对子目录：\`..\`、绝对路径、盘符、UNC 都会被拒绝（\`InvalidPath\`）；对象名里 Windows 不允许的字符换成 \`_\`。
`
}
