# ego-assemble-rename-for-OSS

EGO 数采「组装 + 改名 + 发布交付」一体化 skill（OSS Embodied Studio 组装版）。
把流程中的 **步骤 3（多源组装）与步骤 4（重命名）在同一次 `/publish` 里完成**：
以 EGO 头环会话为基准，把跨目录的腕戴运动相机片段配对进同一个会话，
并直接以客户规范名落成 `delivery/<会话名>/` 交付目录。源对象一律只读、不删、不改名。

## 什么时候用这个 skill

- 采集员 APP 已把数据上传到 OSS，源是 **APP 原始上传态**：站点根下有
  `EGO_<站点>_<员工>_<日期>_<时间>[_附加]` 会话目录（内含 `partNNNN/` 分段、
  根目录散放标定 / `meta_*.json` / `_upload_info.json`）和
  `Wrist_<日期>_<上传时间>_left|right` 片段文件夹（内含 `_manifest.json`）；
- 要把头环与左右手片段**组装成会话**并**按客户规范命名后交付**；
- 站点根示例：`MAIN_3files/`。

**不要用本 skill 的场景**：目录已经手工规范成 `ego/ + wrist_left/ + wrist_right/`
的会话，只需改名复核 —— 用原 `ego-batch-rename-for-OSS`（本 skill 与它并存，
原版冻结不动）。

## 与 ego-batch-rename-for-OSS 的分工

| | ego-batch-rename-for-OSS（原） | 本 skill |
|---|---|---|
| 输入 | 单个**已规范**会话目录 | **站点根**（APP 原始上传态） |
| 组装（跨目录配对） | ❌ | ✅ |
| 结构归一化（part0001/ → ego/） | ❌（判白名单外并中止） | ✅ |
| 命名依据 | 文件名正则 | `meta.files` 角色表驱动 |
| 批次 | 单会话 | 多会话逐批一次 publish |

## 前置条件

1. OSS Embodied Studio 在线（默认 `http://127.0.0.1:8787`，demo 用 8788），
   `data/credentials.json` 已配置（`/api/status` 的 `configured:true`）。
2. Python 3.9+（仅标准库）。
3. 规格依据：`assemble-rename-spec-v1.md`（规则 R1–R16）。

## 命令

```bash
S=~/.workbuddy/skills/ego-assemble-rename-for-OSS/scripts/ego_oss_assemble.py

# 1) 只读体检站点根：逐会话输出配对结果与验收预检
python3 $S check --bucket upload-test-ego --prefix MAIN_3files/

# 2) 只读生成组装+改名计划（多会话批次，落 /tmp，不写 OSS）
python3 $S plan --bucket upload-test-ego --prefix MAIN_3files/ \
                [--session EGO_xxx_... ] [--delivery-root delivery/] [--out /tmp/xx.json]

# 3) 执行发布（先 dry-run，人工确认清单后加 --apply）
python3 $S publish --plan /tmp/ego-oss-assemble-plan-xxx.json            # dry-run
python3 $S publish --plan /tmp/ego-oss-assemble-plan-xxx.json --apply --verify

# 4) 只读复检交付目录（对照计划，对象集合须完全一致）
python3 $S verify --plan /tmp/ego-oss-assemble-plan-xxx.json

# 5) 取下载链接
python3 $S links --delivery-id <交付记录id> [--expires 604800] [--out /tmp/links.json]
```

参数：`--window`（配对窗口，默认 90s）、`--gap-limit`（连续补齐阈值，默认 30s）、
`--session`（可多次，只处理指定会话）、`--base`（服务地址）、`--use-proxy`（默认绕过代理）。

## 输入数据模型（读取 ≠ 交付，R16）

| 对象 | 形态 | 关键字段 | 是否交付 |
|---|---|---|---|
| 站点根 | `<站点><员工代码>`，如 `MAIN_3files` | — | — |
| EGO 会话目录 | `EGO_<站点>_<员工>_<YYYYMMDD>_<HHMMSS>[_附加]`（大小写不敏感） | 目录名即交付根名 | 交付根名沿用 |
| `meta_*.json` | 每会话 1 个；**设备录制元数据** | `device.name`（EGO/EGO-4B）、`files`（角色→相对路径）、`recording.start_time`、`statistics.video_*_frame_count` | ✅ `metadata/meta.json` |
| `_upload_info.json` | 每会话 1 个；**APP 上传态** | `session`、`taskNote`、`fileCount` | ❌ 不交付（R16） |
| `Wrist_…/_manifest.json` | 每文件夹 1 个；**APP 上传态** | `wrist`、`files[].name/durationMs/objectKey` | ❌ 不交付（R16） |
| `Wrist_…/*.MP4` | 片段文件 | 文件名内 14 位时间戳 | ✅ 按配对结果交付 |

> R16 边界：「不交付」≠「不读取」。`_manifest.json` 的 `durationMs` 是时长补齐的
> 唯一来源、`meta.start_time` 是配对基准——配对阶段必须读，只是绝不复制进交付目录。

## 组装规则（R1–R8）

| # | 规则 |
|---|---|
| R1 | 站点根按顶层目录分组：`EGO_*` 为会话，`Wrist_*_left\|right` 为腕戴运动相机文件夹（大小写不敏感） |
| R2 | 设备类型以 `meta.device.name` 为准：`EGO`（双目 9 角色）/ `EGO-4B`（四目 13 角色） |
| R3 | 配对基准 = `meta.recording.start_time`（naive ISO），窗口 **±90s** |
| R4 | 窗口内**所有**片段纳入（按开始时间排序），不是只取最靠近的 1 个 |
| R5 | 连续补齐：从窗口内最后一段往后，`gap = 下一段.start − 当前段.end` 落在 **−30s…+30s** 才继续纳入（防止把下一会话串批） |
| R6 | 仅匹配到单侧 → **两侧全部丢弃 + 告警**，走 3.3 |
| R7 | 两侧都无 → 正常 3.3 分支（只出 ego 文件），**不告警** |
| R8 | 未被任何会话匹配的片段 = 孤立片段，**信息级提示，不阻塞** |
| — | 3.3 分支**不建空 wrist 目录**（OSS 无空目录；wrist 本就可选） |

## 命名规则（R9–R14，写法 A 扁平）

交付根：`delivery/<EGO 会话目录名>/`（规则 4.1 同名；平台不覆盖，重跑需先归档释放前缀）。

**ego/ 内（由 `meta.files` 角色驱动；段号取源路径 `part(\d+)` 补 4 位；扩展名沿用源文件）：**

| 角色（双目 9） | 目标名 |
|---|---|
| `video_left` / `video_left_pts` | `ego_left_0001.mp4` / `ego_left_0001_pts.csv` |
| `video_right` / `video_right_pts` | `ego_right_0001.mp4` / `ego_right_0001_pts.csv` |
| `audio` / `audio_pts` | `ego_audio_0001.wav` / `ego_audio_0001_pts.csv`（无段号则整段 `ego_audio.wav`） |
| `imu` | `ego_imu_0001.csv`（无段号则 `ego_imu.csv`） |
| `calibration_camera` / `calibration_imu` | `ego_calibration_camera.yaml` / `ego_calibration_imu.yaml`（四目 `params_*` 文件名不同，角色名一致） |
| `meta_*.json` | `metadata/meta.json` |

**四目额外 4 角色：**

| 角色 | 目标名 |
|---|---|
| `video_left_side` / `video_left_side_pts` | `ego_left_side_0001.mp4` / `ego_left_side_0001_pts.csv` |
| `video_right_side` / `video_right_side_pts` | `ego_right_side_0001.mp4` / `ego_right_side_0001_pts.csv` |

**wrist（R11 编号）：** 按 14 位时间戳从早到晚重编 `wrist_left/1.MP4, 2.MP4…`、
`wrist_right/1.MP4…`；丢弃 DJI 的 `0091` 等原生序号；扩展名大小写不动。
14 位时间戳只在**文件名 basename** 上提取（兼容 `DJI_…_0091_D.MP4` 前缀/后缀），
**禁止扫完整 key 或整个 manifest JSON**。

## 验收预检（R15–R16）

- 段号齐平：双目左右眼段号一致；四目四路一致（不一致 = 阻塞）；
- `meta.files` 角色完整（缺角色 / 多角色 / 指向对象不存在 = 阻塞）；
- 视频帧数极差 >30 帧 = **告警**（`video_*_frame_count`，不算 audio）；
- `meta_*.json` 必须恰好 1 个，`start_time` 可解析（否则阻塞）；
- 会话内 `meta.files` 未登记的对象 = 白名单外（阻塞；`_upload_info.json` 除外，见 R16）；
- 目标名重复（跨批次也不允许撞交付 key）= 阻塞；
- R16：`items[]` 不得出现 `_upload_info.json` / `_manifest.json` 作为 source，
  也不得出现 `metadata/upload_info.json` 作为 target；**只在清单层排除，不删源**。

## 操作纪律（红线）

1. **先清单，后确认，再执行**：`plan` 输出 → 交用户核对 → 用户明确同意 → `publish --apply`。
2. **源只读**：不删、不改名、不往会话前缀写任何对象；`/publish` 是复制不是移动。
3. 计划只落 `/tmp`（或显式 `--out`），不进 OSS、不进交付目录。
4. `publish` 自动预检：站点 digest 不一致 → 拒绝；交付目录同名 → 拒绝（O1：重跑需先归档）。
5. 发布后 `--verify`：交付对象集合必须与计划**完全一致**才算完成。
6. demo（8788）验证通过才允许对生产（8787）执行 publish。

## 常见坑

- **设备时钟偏移**：EGO 设备时钟普遍比腕戴相机晚约 10s（四目约 5s），±90s 窗口足够；
  若收紧窗口须先做时钟校准。
- **右手 DJI 命名**：`DJI_20261112191105_0091_D.MP4` 不符合 `日期_序号` 格式，
  用 14 位时间戳通用提取，序号丢弃重编。
- **交付 409**：平台不覆盖；同一会话重跑 = 先归档/下线旧交付再重新 plan。
- **APP 版本变化**：`meta` / `_manifest` 是 APP 上传产物，字段可能变化；本脚本对
  缺 `durationMs` 按 0 处理（靠窗口判定）、缺 `objectKey` 时回退 `relativePath`。
- **publish 误发实例**：`publish` 继承计划文件里的 `base`，计划在 8788 生成就不会发到 8787。
- **多份 meta**：一个会话只能有 1 个 `meta_*.json`；出现多份（如重传残留）会阻塞，先人工甄别。
