# OSS Embodied Studio

阿里云 OSS 上的具身智能数据标注网页工具：每个 bucket 一个 tab，批量打标签、批量筛选、一键规范化命名。

## 快速开始

```bash
npm install
npm run dev            # http://localhost:5180
```

首次打开会要求填写 AccessKey，也可以写在 `.env`（见 [.env.example](.env.example)）。

没有 AccessKey 也可以先看界面：`npm run demo` 使用内存里的示例数据，不访问阿里云。

生产运行：

```bash
npm run build
npm start              # 单进程同时提供页面和 API，默认 http://127.0.0.1:8787
```

## 功能

- **Bucket 分 tab**：自动列出账号下的 bucket，按各自地域连接；也可以用 `OSS_BUCKETS` 指定。
- **公网 / 内网 endpoint**：右上角切换"自动 / 公网 / 内网"。自动模式探测内网 endpoint，可达就走内网（ECS 同地域免流量费），否则走公网。预览和下载都由服务端转发，浏览器不需要直连 OSS，所以内网模式下同样可用。专有云或 VPC 网关用 `OSS_ENDPOINT` 固定地址。
- **上传**：点"上传"或直接把文件、文件夹拖进页面，文件夹会保留目录结构。8 MB 以上的文件自动分片并发上传，失败的分片会重试；默认不覆盖同名文件。上传经由服务端转发，所以内网 endpoint 下也能用。
- **批量筛选**：文件夹路径和文件名各一个输入框，支持"包含 / 通配符 / 正则"，逗号分隔多个模式，`!` 开头表示排除，可以直接粘贴多行清单；按修改时间、文件类型（视频 / 图像 / 轨迹 / Bag / 点云 / 元数据）筛选。
- **按标签筛选**：点"标签"打开左侧面板，按键列出每个值和文件数（条形长度即占比），点值筛选：同一个键里多选是"或"，不同键之间是"且"，"（无）"表示没有这个标签，"未标注"表示完全没有标签。每个键的计数只看满足其它键条件的文件，所以多选时其余值的数量仍然有参考意义。表格里的标签也可以直接点击筛选。
- **单个文件下载链接**：文件详情里选有效期后点"复制链接"，生成指向原文件的签名链接，不用先发布交付。
- **批量标签**：写入 OSS 原生对象标签（随对象保存，可用于生命周期和 RAM 策略）。支持合并、替换全部、移除指定键，内置 task / robot / scene / qc / success / split 等常用维度。
- **质检**：文件详情里点"通过 / 不通过 / 待复核"，不通过或待复核时再点原因。写入的是固定取值的标签 `qc`（`pass` / `fail` / `review`）、`qc_reason`（`blur`、`occluded`、`truncated` 等）和 `qc_by`（`human`，脚本或 AI 写入时用 `ai:模型名`），人和程序读写的是同一套值。`qc`、`qc_reason`、`success`、`split` 只接受约定的取值，其它键可以自由填写。
- **发布交付**：多选文件或文件夹（文件夹包含其中全部文件）后点"发布交付"，复制到交付目录（默认 `delivery/日期-时间/`，保留所选内容的目录结构，选中的文件夹名也会保留）。发布对话框里把选中的文件夹展开成一棵树，里面的子文件夹和文件默认全部勾选：取消勾选的不发布，每一层（文件夹、子文件夹、文件）都可以另起名字，名字里可以带 `/` 放进子目录；文件夹改名后里面的结构不变。文件夹里最多列出 5000 个文件，更多的不显示，按原名跟着文件夹一起发布。完成后直接生成下载链接，可以复制全部或导出 CSV（路径、大小、链接）。"总链接"把全部链接做成一个下载页发给对方：对方点开会下载一个 HTML 文件，打开后可以一键全部下载。"打包 zip"把整次交付打成一个保留目录结构的 zip，之后的链接、下载页里都会带上它。工具栏的"交付记录"里可以随时重新生成链接。
- **下载到本机（服务端落盘）**：工具栏点"下载到本机"，把当前目录（或任意前缀）下的全部文件流式下载到**运行 Studio 的这台机器**的本地磁盘，保留相对目录结构，可以再指定一个子目录。已存在且字节大小相同的文件自动跳过，目录里的 `_download/` 不下载，下载中显示文件数、字节进度和失败数。与"打包 zip"的区别：不产生 OSS 副本、不占额外存储，内网 endpoint 下免流量，代价是文件只落在服务端所在的那台机器上（云电脑 / ECS 本地磁盘），外面的人拿不到。落盘根目录默认 `~/Downloads/oss-studio`，用 `LOCAL_DOWNLOAD_ROOT` 修改。
- **规范化命名**：内置清洗（snake_case / kebab-case）、Episode 序号、日期前缀、按标签归档等规则；可用模板或正则自定义并保存。执行前实时预览，标出重名和已存在的目标；执行后可撤销。

### 给脚本和 AI 用的接口

网页用的 HTTP 接口可以直接给脚本和 AI 调用。接口说明在 `GET /api/guide`（也在 `/llms.txt`），是一份 Markdown：有哪些接口、标签约定、改名规则，都带 curl 例子，内容直接取自代码。

- 列文件时可以带上标签并按标签筛选，例如找出还没质检的文件。
- `GET /api/tag-schema` 返回标签约定的 JSON。
- 改名可以直接提交"原名 → 新名"的对应关系，也可以先用 `/rename/plan` 预览按规则改名的结果。
- 发布交付时每一项都可以指定新名字，也可以从选中的文件夹里排除或改名其中的子文件夹和文件。
- 打标签、改名、发布是后台任务，用 `GET /api/jobs/{id}?wait=30` 等结果，不用反复轮询。
- 「下载到本机」先用 `POST /api/buckets/{bucket}/pull-local/plan`（body `{prefix, sub?}`）预演：返回目标目录、文件清单和总大小；`POST /api/buckets/{bucket}/pull-local` 开始下载并返回 `{jobId}`，进度（含字节进度与跳过数）用 `GET /api/jobs/{jobId}` 查。两个接口都只读 OSS。
- 设置了 `APP_PASSWORD` 时，请求带 `Authorization: Bearer <APP_PASSWORD>`。
- 交付的链接接口可以带上每个文件的标签和原文件路径；总链接的下载页里也嵌了同一份内容的 JSON（`id` 为 `manifest` 的 script 标签）。

### 命名模板

| 占位符 | 含义 |
| --- | --- |
| `{stem}` `{ext}` `{name}` | 文件名（不含扩展名）、扩展名（含点，小写）、完整文件名 |
| `{parent}` `{dir}` | 所在目录名、完整目录路径 |
| `{seq:6}` | 序号，补零到 6 位。按目标目录分别计数、自然排序；同名不同扩展名的文件（如 `.mp4` + `.hdf5` + `.json`）共用一个序号 |
| `{date:YYYYMMDD}` | 修改时间，可用 `YYYY MM DD HH mm ss` |
| `{tag:task=unknown}` | 标签值，缺失时用 `=` 后的默认值 |
| `\|snake` `\|kebab` `\|lower` `\|upper` | 过滤器，例如 `{stem\|snake}` |

例：`{tag:task=untagged|snake}/{date:YYYYMMDD}/episode_{seq:6}{ext}`

## EGO 批次改名 skill（发布交付版）

[`skills/ego-batch-rename-for-OSS/`](skills/ego-batch-rename-for-OSS/) 是一套面向 EGO 数采批次的改名与验收流程：既可以直接在仓库里跑脚本，也可以把目录整体复制到 `~/.workbuddy/skills/` 作为 WorkBuddy 用户级 skill 使用。它执行的是**对客交付的命名规范**，与平台内置的「规范化命名」（snake_case / Episode 序号等通用规则）不是同一套规则。

命名规则表、切片联动、客户上传规范与验收红线、操作纪律，与本地文件夹版 `ego-batch-rename` 逐条一致；唯一替换的是执行层：本地 `os.rename` → 平台 `POST /api/buckets/{bucket}/publish`，逐文件 `{source, target}` **复制到新的交付目录**并按规范命名。**源对象一律保留**，所以这里不用 `/api/rename`（那个接口成功后会删除原对象）。

从仓库根目录运行：

```bash
S=skills/ego-batch-rename-for-OSS/scripts/ego_oss_rename.py
BASE=http://127.0.0.1:8787          # 演示实例用 8788

# 1) 只读体检 / 只读生成改名清单（计划 JSON 只落 /tmp，不写进 bucket）
python3 $S check --base $BASE --bucket <bucket> --prefix raw/202609241050-test/
python3 $S plan  --base $BASE --bucket <bucket> --prefix raw/202609241050-test/ \
                 --delivery-prefix delivery/20261112-1630/ --out /tmp/ego-plan.json

# 2) 把清单交人确认后再执行；--verify 会在发布后复检交付目录
python3 $S publish --plan /tmp/ego-plan.json --apply --verify
```

`check` / `plan` 只读；`publish` 必须带 `--apply`，提交前会重列源对象比对 digest、检查目标重名和交付目录同名。设置了 `APP_PASSWORD` 时加 `--password`（或 `OES_PASSWORD`）。完整规则、常见坑与只读验收说明见 [SKILL.md](skills/ego-batch-rename-for-OSS/SKILL.md)。

端到端自测只在 `OSS_DEMO=1` 的演示实例上跑，不会访问真实阿里云：

```bash
python3 skills/ego-batch-rename-for-OSS/tests/e2e_test.py --base http://127.0.0.1:8788
```

它会构造切片、pts 联动、单段 / 多段 wrist、exo 定序、孤儿 pts 等用例，跑完 `check → plan → publish → verify`，断言改名符合规则、发布 `failed=0`、源对象不变，并覆盖计划过期、交付目录同名、段号错配等拦截场景。

> 边界：左右眼帧数差、首帧时间一致性、序列号一致性、拷贝截断这类**内容级**验收，OSS 侧不下载大文件、不会自动做；需要时把对象下载到本地再跑本地版 skill 的 `check_naming.py`。

## EGO 组装改名 skill

[`skills/ego-assemble-rename-for-OSS/`](skills/ego-assemble-rename-for-OSS/) 处理的是采集 APP 刚上传完的原始目录：以 EGO 头环会话为基准，把分散在其他目录的腕戴相机片段配对进同一个会话，并在同一次发布里按对客规范命名，落成 `delivery/<会话名>/`。目录已经整理成 `ego/ + wrist_left/ + wrist_right/`、只需要改名时，用上面的 `ego-batch-rename-for-OSS`。

```bash
S=skills/ego-assemble-rename-for-OSS/scripts/ego_oss_assemble.py

python3 $S check --base $BASE --bucket <bucket> --prefix <站点根>/
python3 $S plan  --base $BASE --bucket <bucket> --prefix <站点根>/ --out /tmp/ego-asm-plan.json
python3 $S publish --plan /tmp/ego-asm-plan.json --apply --verify
```

`check` / `plan` 只读，`publish` 不带 `--apply` 只做预检；源对象同样一律保留。配对规则与参数见 [SKILL.md](skills/ego-assemble-rename-for-OSS/SKILL.md)。自测：

```bash
python3 skills/ego-assemble-rename-for-OSS/tests/e2e_test.py --base http://127.0.0.1:8788
```

两个 skill 的自测都会往 bucket 里写测试对象，所以开始前会先确认目标是 `OSS_DEMO=1` 的演示实例，不是就拒绝运行。

## 需要知道的行为

- OSS 没有原地重命名。这里的重命名是**复制到新 key，成功后删除原对象**；目标已存在时拒绝，不会覆盖。超过 1 GB 的对象走分片复制并重新写入标签。归档类型的对象需要先解冻。
- 每次重命名成功的条目记录在 `data/journal/`，撤销就是按记录改回去。
- OSS 对象标签每个对象最多 10 个，只允许字母、数字、空格和 `+ - = . _ : /`，不支持中文。所以质检结论和原因用英文代号保存，界面上显示中文。
- 上传失败或取消时会主动清理已传的分片。但如果上传中途直接关掉页面，未完成的分片会留在 bucket 里并持续计费，建议给 bucket 配一条"自动删除未完成的分片上传"的生命周期规则。
- 发布交付是**复制**，原文件保留，交付目录会占用同样的存储空间；同 bucket 内复制不收流量费。目标已存在时拒绝。交付记录保存在 `data/deliveries/`。
- 下载链接是 OSS 签名链接，始终指向公网 endpoint（给外部的人用），最长有效 7 天，过期后在交付记录里重新生成即可。下载走公网流出流量计费。链接里带有 AccessKey ID（不含 Secret），建议用只读交付目录的 RAM 用户。
- 总链接的下载页存在交付目录的 `_download/` 下，每次生成一个新文件，之前发出的总链接各自到期失效。OSS 默认域名会强制下载 HTML，所以对方是先下载再打开；给 bucket 绑定自定义域名后可以直接在浏览器里打开。
- 打包 zip 由服务端完成：从 OSS 依次读出每个文件，不压缩地写成 zip（超过 4 GB 自动用 ZIP64），边打包边分片上传回交付目录的 `_download/`。zip 会再占用一份同样大小的存储；服务端读取的流量在公网 endpoint 下计费，部署在同地域 ECS 走内网则免费。打包失败会清掉已传的分片，不会留下半个 zip。每次交付只打包一次。
- 发布文件夹时会跳过其中的 `_download/`（生成的下载页和 zip）。
- 「下载到本机」也跳过 `_download/`。它由服务端流式落盘：每个文件先写 `.part` 再原子改名成正式文件，中途失败不会留下半个正式文件；目标已存在且字节大小相同时跳过；单个文件失败只清理它自己的 `.part` 并记入任务的失败列表，不影响其它文件；固定 3 个并发。对象名里 Windows 不允许的字符（`< > : " | ? *` 和控制字符）替换成 `_`，保留名（CON、COM1 等）加 `_` 前缀；子目录与对象路径里的 `..`、绝对路径、盘符、UNC 一律拒绝，最终路径始终限制在 `LOCAL_DOWNLOAD_ROOT`（默认 `~/Downloads/oss-studio`）之内。
- 单文件上限约 640 GB（64 MB × 10000 片）。
- 列举对象的接口不返回标签，页面在文件加载后每批 200 个读取（每个文件一次请求）。标签面板顶部显示已统计的文件数；列表还没加载完时可以点"加载全部"，标签筛选和统计只作用于已加载的文件。单个文件读取失败会自动重试，仍然失败的会单独列出、可以重试，不影响其它文件。

## 配置

AccessKey 可以在页面里配置（首次打开，或点右上角的 AccessKey 更换）：保存前会实际请求一次 OSS，验证通过才生效。保存在 `data/credentials.json`（仅当前用户可读），优先于 `.env`。Secret 不会再返回给浏览器；只改地域时 Secret 可以留空。

其他配置见 [.env.example](.env.example)。建议使用只授予目标 bucket 权限的 RAM 用户，需要的权限：
`oss:ListBuckets`（或改用 `OSS_BUCKETS`）、`oss:ListObjects`、`oss:GetObject`、`oss:PutObject`（含复制）、`oss:DeleteObject`、`oss:GetObjectTagging`、`oss:PutObjectTagging`、`oss:DeleteObjectTagging`、`oss:AbortMultipartUpload`。

服务默认只监听 `127.0.0.1`。部署到服务器给团队使用时设置 `APP_HOST=0.0.0.0`，并且**必须**设置 `APP_PASSWORD`，否则任何能访问端口的人都能修改 bucket。

## 开发

```bash
npm test          # 命名规则与筛选的单元测试
npm run typecheck
```

- `shared/` 命名规则引擎、筛选逻辑、标签约定（`tag-schema.ts`）和交付改名，前后端共用
- `server/` Hono API、OSS 访问、后台任务与重命名记录、接口说明（`guide.ts`）
- `web/` React + Tailwind 前端，不依赖任何外部 CDN，可在纯内网环境使用
