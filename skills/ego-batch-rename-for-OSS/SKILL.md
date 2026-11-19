---
name: ego-batch-rename-for-OSS
description: >
  OSS Embodied Studio 平台上的 EGO 数采批次改名（发布交付版）。命名规则、切片联动、
  客户上传规范与验收红线、操作纪律与 ego-batch-rename 完全一致；执行层改为调用平台的
  「发布交付」API，把会话前缀下的对象逐文件复制成客户规范名，源文件一律保留、不删除。
  当用户给出 bucket + 会话前缀（如 raw/202609241050-test/）并提到「OSS 上改名」「平台改名」
  「用发布交付改名」「OSS 批次改名」「交付改名」，或要求检查/验收 OSS 上的批次命名时使用。
  也支持只读检查模式（check/verify），不写入任何对象。
  本地文件夹的改名仍用 ego-batch-rename；本 skill 不影响、不修改原 skill。
agent_created: true
---

# 数采批次文件改名（OSS Embodied Studio 发布交付版）

> **两种用法，规则完全一致**：把本目录整体复制到 `~/.workbuddy/skills/ego-batch-rename-for-OSS/`
> 即可作为 WorkBuddy 用户级 skill 使用；也可以直接在仓库根目录按下面的相对路径运行脚本。
> 本文档的命令示例按「仓库根目录」给出。

> **与 `ego-batch-rename` 的关系**：本 skill 是它的 OSS 平台适配版，**规则不变**：
> 命名规则表、切片联动、客户上传规范与验收红线、操作纪律逐条沿用。
> 唯一替换的是「操作对象」和「执行动作」：
> 本地文件夹 → OSS bucket 里的会话前缀；`os.rename` 原地改名 → 平台 `POST /api/buckets/{bucket}/publish`
> 逐文件 `{source, target}` **复制到交付目录并按规范命名**。
> 这样做是用户明确指定的，也顺带满足了原纪律「不删除任何文件」——发布是复制，原对象保留。
> **不要改用 `/api/rename`**：那个接口会「复制后删除原对象」，违反纪律第 4 条。
> 两个 skill 独立目录，互不引用、互不影响；本地文件夹场景一律走原 skill。

## 何时使用

- 用户给出 **bucket + 会话前缀**（例如 `embodied-raw` 里的 `raw/202609241050-test/`），
  里面是刚上传的原始命名对象，要求按客户规范改名后交付。
- 用户说「OSS 上这批数据改下名」「用发布流程改名」「检查 OSS 上这批的命名」「验收交付目录」。
- **不适用**：本地磁盘上的批次文件夹（用 `ego-batch-rename`）、只想生成链接/打包 zip（用平台界面）。

## 平台前提

1. OSS Embodied Studio 服务已启动（默认 `http://127.0.0.1:8787`；演示实例 `8788` 用内存数据，可安全测试）。
2. 已配置 AccessKey（真实模式），或跑在 `OSS_DEMO=1` 的演示实例上。
3. 设置了 `APP_PASSWORD` 时，脚本用 `--password` 或环境变量 `OES_PASSWORD` 发 `Authorization: Bearer …`。
4. 脚本绕过系统代理直连本地服务；访问远程实例可加 `--use-proxy`，地址用 `--base` 或 `OES_BASE`。
5. 接口语义以 `GET /api/guide`（同 `/llms.txt`）为准；本 skill 对应版本要求发布接口支持
   `{"prefix":"…","items":[{"source":"…","target":"…"}]}` 的逐项改名（2026-11-12 之后的版本）。

## 批次结构（OSS 上的 key 布局）

```
<会话前缀>/                        ← 例如 raw/202609241050-test/，前缀本身不改名
├── VID_YYYYMMDD_HHMMSS.mp4        ← exo 身外相机视频（散放，或 exo1/ 目录）
├── ego/                           ← 双目采集器 / 头带设备产出的全部文件
│   ├── Orbbec_Ego_<序列号>_<设备时间戳>_camera_left_partNNNN.mp4
│   ├── Orbbec_Ego_..._camera_left_partNNNN_pts.csv
│   ├── Orbbec_Ego_..._camera_right_partNNNN.mp4
│   ├── Orbbec_Ego_..._camera_right_partNNNN_pts.csv
│   ├── Orbbec_Ego_..._audio.wav          或 ..._audio_002.wav（切片时）
│   ├── Orbbec_Ego_..._audio_pts.csv      或 ..._audio_002_pts.csv
│   ├── Orbbec_Ego_..._imu.csv            或 ..._imu_002.csv（切片时）
│   ├── Orbbec_Ego_..._capture.json       （头带设备输出）
│   ├── Orbbec_Ego_..._calibration_camera.yaml
│   └── Orbbec_Ego_..._calibration_imu.yaml
├── wrist_left/                    ← 腕部相机，1~N 段切片，命名 YYYYMMDDHHMMSS_NNNNNN.MP4
└── wrist_right/                   ← 同上
```

ego 文件共用前缀 `Orbbec_Ego_<序列号>_<设备时间戳>_`，其中**设备时间戳通常是 `19700101_000327`
这类 epoch 值，不含有效信息**，是改名的首要清理对象。
头带设备的设备前缀可能与 Orbbec 不同——**识别文件一律以角色名模式为准**
（`camera_left/right`、`audio`、`imu`、`capture`、`calibration_*`），不要依赖固定前缀。

## ⚠️ 时间信息不可信（必须先取证）

对任何批次，**不要假设可以从文件或对象元数据推断采集时间**。已验证的事实：

1. **视频容器内没有拍摄时间**：全部 MP4 的 `mvhd.creation_time` 均为 `0`（未写入）。
2. **文件系统时间不可信**：ego 文件常为 `1980-01-01`；拷贝过来的文件 mtime = 拷贝时刻。
3. **OSS 的 `lastModified` 是上传时间**：排序会乱序，wrist 的 `000002` 可能晚于 `000003`。
4. **设备时钟可能未校准**：出现过同批文件内嵌时间相差 9 个月的情况（`VID_2025120422_0905`）。

→ **wrist 排序依据只用「文件名前缀的日期时间戳 + 序号」**；
→ **exo 只用「落盘时间」定一个一致顺序**；两者都不能用文件名时间给 wrist 排序。

OSS 侧取证：`POST /api/buckets/{bucket}/list`（`recursive:true`）拿到 `key/size/lastModified`，
本 skill 的 `check` 会在报告里列出 exo 的文件名内日期差异并提示人工复核。
需要读文件头时可用 `GET /api/buckets/{bucket}/raw?key=…`（支持 Range）；
**容器 creation_time 与内容级校验需下载到本地**再用原 skill 的取证脚本跑。

## 命名规则（客户已确认，2026-09-24）— 原文保留

| 位置 | 规则 | 示例 |
|---|---|---|
| `ego/` 视频 | 去设备前缀，加 `ego_`，去掉 `camera_` 与 `part` 字样，编号补足 4 位 | `…_camera_left_part0001.mp4` → `ego_left_0001.mp4` |
| `ego/` 视频配套 pts | 跟随所属视频：`<新视频名>_pts.csv` | → `ego_left_0001_pts.csv` |
| `ego/` 音频 | 无切片 → `ego_audio.wav`；**有切片时全部编号统一补足 4 位，无编号的首段归为 0001** | 不切片：`audio.wav` → `ego_audio.wav`；切片：→ `ego_audio_0001.wav`、`ego_audio_0002.wav` |
| `ego/` 音频 pts | 同上成对 | → `ego_audio_pts.csv`（不切片）；切片：→ `ego_audio_0001_pts.csv`、`ego_audio_0002_pts.csv` |
| `ego/` IMU | 加 `ego_` 前缀；源带编号则保留并补足 4 位 | `imu.csv` → `ego_imu.csv`；`imu_0001.csv` → `ego_imu_0001.csv` |
| `ego/` capture 配置 | 加 `ego_` 前缀，其余原样（头带设备输出） | `capture.json` → `ego_capture.json` |
| `ego/` meta 元数据 | 归一名为 `ego_meta.json`（与 assemble skill R-04 一致）；源 `meta*.json` 或设备原始 meta 均归入 | `meta_EGO_SN123.json` → `ego_meta.json` |
| `ego/` 标定 | 加 `ego_` 前缀，其余原样 | → `ego_calibration_camera.yaml`、`ego_calibration_imu.yaml` |
| 根目录 exo 视频 | `exo1.mp4`、`exo2.mp4`，**两者是并列关系、不代表特定机位**，按落盘时间先后任意编一个一致顺序即可 | `VID_20260921_102837.mp4` → `exo1.mp4` |
| `wrist_left/`、`wrist_right/` | **多段形态**：目录内**就地**按生成时间从早到晚命名为 `1.MP4`、`2.MP4`… | `20260921102738_000001.MP4` → `1.MP4` |
| 根目录 `wrist_left.MP4`、`wrist_right.MP4` | **单段形态**（客户已确认 2026-09-26）：每侧只有 1 个视频时，可直接放在会话根目录、按左右命名，**不要求建目录** | 整段未切片 → `wrist_left.MP4` / `wrist_right.MP4` |

> **wrist 两种形态并列可选**（2026-09-26 客户确认）：单段时根目录放 `wrist_left.MP4`+`wrist_right.MP4`，
> 或多段时放 `wrist_left/1.MP4…`+`wrist_right/1.MP4…`，**两种都合规，不互相转换、不报错**。
> 约束只剩两条：① 左右**成对**（都放或都不放）；② 一侧**内部形态统一**（不要左侧是文件、右侧是目录）。
> 因此改名时**不要**把根目录单文件擅自塞进 `wrist_left/1.MP4`，也不要把 `wrist_left/1.MP4` 拉平到根目录。

**不改动项**：目录名（`ego/`、`wrist_left/`、`wrist_right/`）、扩展名大小写（`.MP4` 保持大写）、
根批次文件夹名（OSS 上即**会话前缀本身不进入改名范围**，改名只作用于交付目录内的相对路径）。

## 切片（特殊情况）规则 — 原文保留

- 视频：`camera_left_part0002.mp4` → `ego_left_0002.mp4`（编号递增，不足 4 位补零，超 9999 自动扩位）
- 配套 pts 必须**跟随所属视频**一起改名，保持 `<新视频名>_pts.csv` 从属关系
- IMU 切片：**编号完全跟随源文件**，源带编号则保留并补足 4 位 —— `imu_0001.csv` → `ego_imu_0001.csv`、
  `imu_0002.csv` → `ego_imu_0002.csv`；无编号的 `imu.csv`（不切片）→ `ego_imu.csv`。
  **不自行制造编号**：源文件没有切片，就不要给它编 0001。
- 音频切片：编号**统一补足 4 位**，无编号的首段归为 0001 —— `audio.wav` + `audio_002.wav` →
  `ego_audio_0001.wav` + `ego_audio_0002.wav`，与各自 pts 成对处理（旧规则"保留原 002 编号"已废弃）
- capture 配置（头带设备）：`capture.json` → `ego_capture.json`，不参与切片联动
- **不做文件数量硬校验**（切片数会变）；按「角色 + part 编号」配对
- 出现**孤儿文件**（pts 找不到对应视频，或反之）→ **停下询问用户**，不擅自命名

> 已验证样本（2026-09-24 人工确认，头带设备多 Part 批次，采集日期 2026-09-17）：
> `ego_left_0001/0002`、`ego_right_0001/0002`、`ego_audio_0001/0002`、`ego_imu_0001`、
> `ego_capture.json`、`ego_calibration_camera/imu.yaml` —— 上述规则与人工改名结果完全一致。

## 客户上传规范与验收红线（Orbbec / OB111，2026-08-26 版）— 原文保留

```
<会话文件夹>/                    ← 文件夹名任意，客户端不读取
  ego/                          ← 必须恰好命名为 ego，只放下列文件（白名单）
    ego_left_0001.mp4      ego_left_0001_pts.csv
    ego_right_0001.mp4     ego_right_0001_pts.csv
    ego_left_0002.mp4 …    ← 多段：从 0001 连续，左右眼段号一致
    ego_imu.csv
    ego_audio.wav          ego_audio_pts.csv
    ego_calibration_camera.yaml
    ego_calibration_imu.yaml
    ego_capture.json       ← 可选
    ego_meta.json          ← 可选（orbi hard work 项目要求，2026-11-19 补）
  exo1.mp4  exo2.mp4 …     ← 或 exo1/ 目录（目录内分段按自然序拼接）
  wrist_left/  wrist_right/   ← 可选，但必须成对（多段形态）
  # 或：单段形态（每侧仅 1 个视频，客户 2026-09-26 确认并列合规）
  wrist_left.MP4  wrist_right.MP4
```

- **`ego/` 是白名单目录**：不得放 `.DS_Store`、`Thumbs.db`、说明文档、截图等任何无关文件。
- **左右眼段号必须一致**：左眼有 0001/0002，右眼也必须 0001/0002；错配即拒。
- **wrist 成对**：两侧都放或都不放，只有一侧会被拒绝。形态二选一，**两者并列合规**。
- **设备原始名文件不得留在 `ego/` 或会话根目录**：客户端只列出需改的名字，不代为改名。
- **exo 两种形态**：散放 `exo1.mp4`/`exo2.mp4`，或 `exo1/`、`exo2/` 目录；上传后客户端统一命名为 `exocam1.mp4…`。
- **Device Type 无需关注**：不属于本流程的改名或验收范围，不必在检查报告里提及。

**10 条会被拒绝的情况（验收清单）**：设备文件散放在会话文件夹里 · `ego` 目录名不是 `ego` ·
`ego/` 内有原始名文件 · 只有单眼 · 左右眼段号不一致 · 缺 pts 或任一附属文件 ·
序列号与 `ego_calibration_camera.yaml` 不符 · 左右眼帧数相差 >30 帧 ·
一个 `ego/` 目录里放了两次采集 · `ego/` 内有无关文件。

> 规范未明示之处（已向客户确认，2026-09-24）：① **IMU 是否切片取决于源文件**；
> ② **exo1/exo2 是并列关系，无特定逻辑**，按落盘时间先后编一致顺序即可；
> ③ **wrist 单段形态**（2026-09-26 确认）两种形态并列合规，不要互相转换。
> 仍待确认：音频切片时首段无编号是否归为 0001 —— 现行按"无编号首段归 0001"执行。

## 检查模式（只读，不写任何对象）

当用户要求「检查 OSS 上 xxx 批次」「核对命名状态」「验收交付目录」时，**只读不改**：
脚本只调用 `POST /api/buckets/{bucket}/list`，不调用 `publish`/`rename`/`upload`。

1. **逐文件比对命名规则表**（含切片联动）：每个对象标记 ✅ / ❌（写明期望名）/ ⚠️。
2. **配对完整性**：视频 ↔ pts、音频 ↔ pts 双向配对；切片编号是否连续。
3. **角色完整性**：应有角色缺失的标出。
4. **`ego/` 白名单**：混入无关文件 → 会被客户端拒绝。
5. **左右眼齐平**：段号集合是否完全一致；是否只有单眼。
6. **wrist 成对 + 形态**：目录形态与根目录单文件形态均判合规，只在两侧形态不一致时提示（⚠️ 非阻塞）。
7. **原始名残留**：`ego/` 或会话根目录是否仍有 `Orbbec_Ego_*` 原始名对象。
8. **疑似双批次**：目标名冲突 / 段号重复 → 提示「一个 ego 目录放了两次采集」。
9. **不该动的是否被动过**：目录名、扩展名大小写是否仍符合约定。
10. 报告结尾给出「如需修正，预期的改名清单」，但**等用户明确要求后才转改名流程**。

按上传规范逐条输出验收结论，另加两条**需人工确认项**：
**左右眼帧数差是否 >30 帧**、**序列号是否与 `ego_calibration_camera.yaml` 一致**。
OSS 侧不下载大文件做内容级校验；需要时把对象下载到本地，再跑
`python3 ~/.workbuddy/skills/ego-batch-rename/scripts/check_naming.py <本地目录>`（需本地安装原 skill）
（它会补上首帧时间一致性、pts 行数代理帧数、截断特征、序列号一致性）。

## 操作纪律（照做，不得省略）

1. **先出清单**：把「旧 key 相对路径 → 新文件名」完整列成表格（含目录），交用户核对；
   **用户确认后才执行**，绝不直接批量发布。
2. **预检**：逐个校验源对象存在、目标名未被占用；任一项失败 → 中止，不做部分执行。
   脚本在 publish 时会重列源对象并比对 digest，源数据变了就拒绝执行旧计划。
3. **不移动源对象、不改会话目录结构**：OSS 没有原地改名，按用户指定改用**发布交付**复制到交付目录；
   交付目录内保持 `ego/`、`wrist_left/`、`wrist_right/` 与根目录的相对结构，会话前缀本身不变。
4. **不删除任何文件**：发布是复制，源对象全部保留；禁止调用 `/api/rename`（它会删源对象）。
5. 用户没有明确的项目标识时**不要自行编造**（本规则已确认：文件名中不含任务号/日期前缀）。
6. **不在会话前缀内留任何新增对象**（沿用 2026-09-24 用户要求）：改名清单、日志、说明一律不写回
   bucket；计划 JSON 只落本地 `/tmp`，结果只在对话里输出。交付目录是新建的，不算污染会话。
   改名完成后再跑一遍 `verify` 复检即可，不留痕。

## 执行流程（OSS 发布流程映射）

```
check  →  plan  →  【把清单交用户确认】 →  publish --apply →  verify →  links（可选）
```

```bash
S=skills/ego-batch-rename-for-OSS/scripts/ego_oss_rename.py   # 从仓库根目录运行
BASE=http://127.0.0.1:8787          # 演示实例用 8788
BUCKET=embodied-raw
SESS=raw/202609241050-test/         # 会话前缀，务必以 / 结尾

# 1) 只读体检（有 ❌ 是正常的：说明还没改名）
python3 $S check  --base $BASE --bucket $BUCKET --prefix $SESS

# 2) 只读生成改名清单 + 计划 JSON（默认写入 /tmp，绝不写进 bucket）
python3 $S plan   --base $BASE --bucket $BUCKET --prefix $SESS \
                  --delivery-prefix delivery/20261112-1630/ --out /tmp/ego-plan.json

# 3) 把上一步的表格交用户核对，得到明确确认后
python3 $S publish --plan /tmp/ego-plan.json --apply --verify

# 4) 需要交付链接时（发布返回的 deliveryId）
python3 $S links  --base $BASE --delivery-id <deliveryId> --expires 604800 --out /tmp/links.json
```

**发布 API 的映射关系**（脚本已实现，不要手工拼错）：

| 原 skill | 本 skill（OSS Studio） |
|---|---|
| `os.rename(旧路径, 新路径)` | `POST /api/buckets/{bucket}/publish`，`items:[{source: <完整 key>, target: <交付目录内相对路径>}]` |
| 批次根目录 | `session_prefix`（源），`delivery_prefix`（目标，默认 `delivery/<时间戳>/`） |
| 逐条改名清单 | 逐文件 `items`，**每个文件都显式给 target**，不走文件夹继承，避免命名歧义 |
| 预检「目标不存在」 | 先列 `delivery_prefix` 下已有对象，有同名即拒绝（平台本身也拒绝覆盖） |
| 改名成功/失败清单 | `GET /api/jobs/{id}?wait=30` 的 `done / failed / errors` |
| 改名后复检 | `verify` 对交付目录跑同一套验收逻辑 |
| 撤销 | 交付是复制，不需要撤销；源对象仍在。交付目录如需废弃，由用户在平台另行处理 |

**平台侧硬约束**：一次最多 50,000 个文件；目标 key 不能含 `.`/`..`、换行、以 `/` 开头、
放进保留的 `_download/`；两个源映射到同一个目标时整个请求被拒绝；目标已存在时那一项失败。
脚本在提交前全部预检。

## 常见坑（原表保留 + OSS 新增）

| 坑 | 后果 | 规避 |
|---|---|---|
| 用文件系统时间 / OSS `lastModified` 给 wrist 排序 | 第 2、3 段颠倒 | 用文件名前缀时间 + 序号 |
| 只改视频不改 pts | 客户侧配对失败 | pts 跟随视频改名 |
| 音频切片沿用源文件 2 位编号（`_002`） | 与视频 4 位编号不一致 | 音频编号补足 4 位，无编号首段归 0001 |
| 假设视频内有拍摄时间 | 读不到，方案卡死 | 先取证确认 |
| exo 视频按文件名时间定序 | 时钟未校准的机器会排错 | 按落盘时间定序，并提示异常时间戳 |
| 目录名也被改名 | 破坏客户目录约定 | `ego/`、`wrist_*` 目录名一律不动（连字符错标除外） |
| `ego/` 混入无关文件 | 客户端直接拒绝 | 计划阶段就报阻塞，不静默排除 |
| 左右眼段号不一致 / wrist 只放一侧 | 客户端拒绝 | 计划阶段预检 |
| **把单文件 wrist 强行塞进目录**，或反向拉平 | 无谓改动 | 单段保持根目录，多段才用目录，**不要互相转换** |
| 只在 `ego/` 改、根目录还留着原始名文件 | 客户端拒绝 | 根目录原始名对象一并处理 |
| 一个 `ego/` 里混入两批采集 | 客户端拒绝 | 目标名冲突检查会拦下 |
| 给不切片的 IMU 自行编 0001 | 下游溯源对不上 | IMU 编号完全跟随源文件 |
| **误用 `/api/rename`** | **源对象被删除**，违反纪律第 4 条 | 只用 `/publish` |
| **只提交需改名的文件** | 交付目录缺文件（已合规的没发布） | `items` 必须覆盖会话下**全部**对象 |
| **把会话前缀写进 target** | 交付目录里多出一层 `raw/2026…/` | target 是相对交付目录的路径 |
| **交付目录复用** | 平台拒绝覆盖，或部分文件失败 | 每次用新的时间戳前缀；脚本会预检同名 |
| **计划过期** | 源数据变了还按旧清单发 | publish 重列源对象比对 digest |
| **忘记绕过代理 / 发错实例** | 请求 502，或把演示数据发到生产 | `--base` 明确指定；publish 继承 plan 里的 base |

## 测试

端到端自测脚本（只在 `OSS_DEMO=1` 的演示实例上跑，**不会访问真实阿里云**）：

```bash
python3 skills/ego-batch-rename-for-OSS/tests/e2e_test.py --base http://127.0.0.1:8788
```

它会往演示 bucket 的独立前缀上传一组模拟原始命名对象（含切片、pts 联动、单段/多段 wrist、
exo 定序、孤儿 pts 负例），跑完 `check → plan → publish → verify` 并断言：
改名结果符合规则、发布任务 `failed=0`、源对象数量不变、孤儿/错配被拦下。
还覆盖计划过期（digest）、交付目录同名、左右眼段号错配、`verify` 别名、下载链接、原 skill 文件哈希不变。

> 2026-11-12 实测：在 `http://127.0.0.1:8788` 演示实例上连续两次运行均 **46/46 通过，退出码 0**；
> 脚本兼容 Python 3.9 / 3.13。

## 多批次与嵌套前缀

真实交付目录常是 `raw/<日期>/<采集组>/<批次>/`，**嵌套层数不固定**。
本 skill 以用户给出的**会话前缀**为界，一次只处理一个会话；
批量处理时对每个前缀分别跑一次 `check`/`plan`，不要把一个上级前缀当成一个批次
（否则多个 `ego/` 会混在一起，触发「两次采集」检查）。

原 skill 已实测的 6 类错标（角色↔扩展名错配、标定错标、音频被标成 pts、视频 pts 缺 `_pts`、
wrist 目录连字符、结构误判）与「命名正确但内容错误」的 2 类坑（混入上次采集残留、拷贝被截断），
判据核心都是**按文件内容定角色**，OSS 侧不下大文件不自动判定；
需要时用 `raw` 接口取文件头或下载到本地跑原 skill 的 `check_naming.py`。
