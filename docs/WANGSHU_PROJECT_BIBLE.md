# 望舒（WangShu）项目全细节圣经（Project Bible）

本文档沉淀了 **WangShu（望舒）** 品牌视觉规范、主力 SKU 物理规格、签约模特资产库、Notion 内容中台结构、商用视频 SOP v3.1 工作流以及首支微电影 `B02-B2_v3` 的完整实战细节，供团队成员与 Antigravity 迭代开发时直接查阅。

---

## 1. 品牌定位与视觉禁区

- **品牌名称**：WangShu（望舒）
- **定位**：中高档新中式彩妆，强调**现代东方奢侈美学**（克制、留白、高定电影质感、建筑感材质如暖洞石/暗胡桃木/哑光黑丝绒）。
- **目标市场**：俄罗斯及中亚地区全年龄段女性（视频字幕常用俄语 Georgia 衬线体）。
- **视觉绝对禁区（CI 自动拦截）**：
  - 禁用元素：`古装`、`汉服`、`发冠`、`花钿`、`影楼`、`红灯笼`、`亚克力`（廉价透明亚克力底座）、`未定稿纸盒`
  - 禁用功效宣称：`100%不掉色`、`治疗唇炎`
  - **否定语境豁免规则**：当禁词前 12 字内出现 `不使用 / 不靠 / 严禁 / 无 / 拒绝 / 禁止 / 非 / 而非 / 不要 / 避免 / 未出现` 时，视为合规声明而非违规。

---

## 2. 首款主打 SKU：`WS-LIP-001`

| 属性 | 规格细节 |
| --- | --- |
| 外壳材质与色号 | 暖象牙瓷白 `#F4EBDE` 方形管身 |
| 外壳尺寸 | `20.5 × 20.5 × 68.5 mm` |
| 顶部旋钮 | `12 mm` 镜面亮金圆顶旋钮 |
| 总高度与比例 | 总高 `80.5 mm`，**`3.93 : 1` 细长比例** |
| 内部结构 | 抽拉式平滑阶梯镜面金圆柱内管，带定位小凸点 |
| 正面丝印工艺 | 香槟亮金 `#DEBA76` 折角窗框、单框「望舒」印章、双梅花斜枝、祥云与 `WANGSHU` 衬线字标 |

- **R2 官方母版白底图**：
  - 正面：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png`
  - 抽出双管：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png`
- **手持比例参考与透明金标 VI**：完整 R2 URL 见 `config/handheld_refs_registry.json` 与 `config/brand_vi_registry.json`。

---

## 3. 签约数字模特库（R2 锁脸基准）

- **R2 公开域名**：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev`（R2 Bucket: `beauty-content-hub`）
- **在役签约模特（仅限以下 3 位）**：
  1. **`EU-03 · Mila`（白种摩登年轻时尚）**
     - 主基准图（3/4 左侧）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`
     - **硬性连续性约束**：平滑自然圆润下巴，**严禁出现下巴沟/下巴凹陷**（英文 Prompt 强制加：`Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.`）。
  2. **`EU-01 · Alina`（东欧清冷知性大女主）**
     - 主基准图（正面）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-01/20261214_220555_EU-01_01_front.png`
  3. **`AS-03 · Yue 月`（东方清冷骨相高定）**
     - 主基准图（正面）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/AS-03/20261214_220618_AS-03_01_front.png`
- **已淘汰禁用模特**：`EU-02`、`AS-01`、`AS-02`（CI 与云端同步已自动拦截过滤）。

---

## 4. Notion 内容中台 OS 结构（API `2025-09-03`）

完整 ID 见 `config/notion_ids.json`：
- **脚本库（PR 流程）**：Database `4365ccb8-2511-8174-a617-fc5e1c1ecfbb` / Data Source `4365ccb8-2511-812c-a321-000bd3e84496`
  - 状态流转：`草稿` → `PR待审` → `需修改（CI/评审打回）` / `已合并-待执行` → `AI执行中` → `已完成`
- **AI 素材库（DB 4）**：Database `4365ccb8-2511-819d-ac98-e28c264fc2aa` / Data Source `4365ccb8-2511-8181-a83b-000b4e6769ba`
  - 字段：`素材名称`（Title）、`资产类型`（`视频首帧` / `AI视频片段`）、`审核状态`（`待筛选` / `已入选`）、`R2源文件URL`（URL）、`生成模型`、`提示词快照`
- **签约数字模特库（DB 7）**：Database `4365ccb8-2511-81cc-86e6-fe25b8a7dbd1` / Data Source `4365ccb8-2511-81f7-9de0-000be52d1d00`

---

## 5. 商用视频 SOP v3.1 生产流水线

1. **Step 1 · 脚本 PR 与品牌 CI 巡检**：脚本在 Notion 标为 `PR待审`，经云端 CI 检查禁词与淘汰模特后放行。
2. **Step 2 · 树状锚定连续性母板生成**：
   - 先基于签约模特 R2 基准图生成 **锚点母板 `M-A`**（锁定场景光影、服化道、人物骨相）。
   - 再以 `M-A` 的 R2 成图为输入，树状衍生 **`M-B`、`M-C`、`M-D`**（确保跨镜头服化道与3200K光影高度统一，同时精确控制妆效变化如「素唇 → 经典缎光正红」）。
3. **Step 3 · 云端 PWA 审片、AB 对比与在线微调**：
   - 团队在 PWA 审片台进行 4 槽位 AB 同屏比对、多人批注。
   - 对不满意镜头（如 `M-B` 构图微调）发起 Flux Kontext 在线微调，形成版本树，最终每镜互斥锁定 1 张终稿。
4. **Step 4 · Runway 视频化生成**：
   - 将锁定母板批量送入 `Runway Gen-4.5` / `Gen-4 Turbo`（5s 含前后 Handles 余量）或 `Aleph 2.0`（视频级换产品/局部替换），成片自动转存 R2。
5. **Step 5 · Final Cut Pro 原生多轨工程导出**：
   - 在 PWA 直接下载 `.fcpxml`（v1.10），默认 `24fps`、预裁前 `0.45s` 解冻帧、多版本自动编入 `<audition>` 试演集，并支持可双击修改的俄语 `Basic Title` 字幕层与透明 `WANGSHU` 金标层。

---

## 6. 标杆项目案例：`B02-B2_v3`（《门开之前 / За секунду до выхода》）

- **Notion Page ID**：`4375ccb8-2511-8180-b120-d0a52c1dfeab`
- **主角与造型**：`EU-03 · Mila`，哑光黑丝绒 V 领西装裙，3200K 暖洞石剧院前厅 + 暗胡桃木门缝金色光线。
- **已归档连续性母板 R2 资产**：
  - `M-A`（镜1起势·素唇）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082627_B02-B2_v3_MA_vestibule_bare_lips.png`
  - `M-B`（镜3A·100mm 微距·素唇修复版）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_083037_B02-B2_v3_MB_100mm_macro_bare_lips.png`
  - `M-C`（镜3B·50mm 镜前·经典缎光正红）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MC_50mm_mirror_red_lips.png`
  - `M-D`（镜4·35mm 推门步入金色散景·正红唇）：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MD_35mm_door_exit_red_lips.png`
  - 2×2 审片总图 v2：`https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/drafts/continuity_masters/B02-B2_v3/20261215_083043_B02-B2_v3_continuity_master_2x2.jpg`
