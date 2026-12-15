/**
 * 望舒 WangShu Creative OS v3.1 — 离线/静态预览完整种子数据
 * 当检测到 /api/health 可用时自动切换至真实 Cloudflare D1 + R2 云端数据库。
 */

export const DEMO_USERS = {
  chris: { pass: "wangshu2026", role: "主理人" },
  director: { pass: "mila2026", role: "视觉导演" },
  editor: { pass: "fcp2026", role: "FCP后期" },
};

const R2 = "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev";

export const INITIAL_SEED = {
  skus: [
    {
      id: "WS-LIP-001",
      code: "WS-LIP-001",
      name_zh: "望舒凝脂描金方管唇膏",
      name_ru: "Помада WANGSHU в фарфоровом футляре с золотым куполом",
      category: "唇部彩妆",
      hero_shade: "#01 经典缎光正红",
      shades_json: JSON.stringify([
        { code: "#01", name: "经典缎光正红（涂后）", hex: "#9E1B24", prompt: "rich luminous CLASSIC SATIN TRUE-RED lipstick" },
        { code: "BARE", name: "素唇（涂前原生对照）", hex: "#CFA098", prompt: "completely natural BARE SOFT-NUDE LIPS with zero red pigment" },
      ]),
      specs_json: JSON.stringify({
        shell_material: "暖象牙瓷白 #F4EBDE 方形管身",
        shell_size_mm: "20.5 × 20.5 × 68.5 mm",
        top_finial_mm: "12 mm 镜面亮金圆顶旋钮",
        total_height_mm: "80.5 mm",
        slender_ratio: "3.93 : 1 细长比例",
        inner_structure: "抽拉式平滑阶梯镜面金圆柱内管，带定位小凸点",
        front_craft: "香槟亮金 #DEBA76 折角窗框、单框「望舒」印章、双梅花斜枝、祥云与 WANGSHU 衬线字标",
      }),
      prompt_anchor:
        "WangShu WS-LIP-001 luxury lipstick: slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total height 80.5mm), champagne-gold (#DEBA76) plum blossom, single-frame seal and WANGSHU serif wordmark; pull-out stepped mirror-gold cylindrical inner tube.",
      selling_points: "东方温润白瓷方管触感 × 12mm 鎏金圆顶建筑美学；经典缎光正红契合俄罗斯与中亚高定晚宴及通勤（严禁宣称 100%不掉色 或 治疗唇炎）。",
      cover_r2_url: `${R2}/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png`,
      status: "在售主力",
      updated_at: "2026-12-15T12:00:00Z",
    },
  ],
  skuAssets: [
    { id: "sa_ws001_pack_01", sku_id: "WS-LIP-001", asset_role: "packshot", sub_key: "01_front", title: "官方母版白底图 · 闭合正面（3.93:1）", usage_note: "管身正面丝印纹样锚定", r2_url: `${R2}/sku/WS-LIP-001/master-packshots/20261214_212030_WS-LIP-001_master_01_front.png` },
    { id: "sa_ws001_pack_04", sku_id: "WS-LIP-001", asset_role: "packshot", sub_key: "04_open_dual_tube", title: "官方母版白底图 · 抽出双管阶梯金内管", usage_note: "开盖与抽拉金内管结构锚定", r2_url: `${R2}/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png` },
    { id: "sa_ws001_hand_01", sku_id: "WS-LIP-001", asset_role: "handheld_ref", sub_key: "01_closed_front", title: "手持闭合正面比例参考 (80.5mm)", usage_note: "单手指尖轻捏真实尺度", r2_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231102_WS-LIP-001_handheld_01_closed_front.jpg` },
    { id: "sa_ws001_hand_02", sku_id: "WS-LIP-001", asset_role: "handheld_ref", sub_key: "02_closed_3quarter", title: "手持闭合半侧面比例参考", usage_note: "展示方管厚薄与指尖尺度", r2_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231108_WS-LIP-001_handheld_02_closed_3quarter.jpg` },
    { id: "sa_ws001_hand_05", sku_id: "WS-LIP-001", asset_role: "handheld_ref", sub_key: "05_inner_tube_upright", title: "手持镜面金内管竖直上妆参考", usage_note: "对镜上妆握持真实比例", r2_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231126_WS-LIP-001_handheld_05_inner_tube_upright.jpg` },
    { id: "sa_ws001_hand_06", sku_id: "WS-LIP-001", asset_role: "handheld_ref", sub_key: "06_pullout_demo", title: "手持抽拉内管实拍参考", usage_note: "内管从瓷白方管抽出动作参考", r2_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231131_WS-LIP-001_handheld_06_pullout_demo.jpg` },
    { id: "sa_vi_01", sku_id: "GLOBAL_VI", asset_role: "brand_vi", sub_key: "01_wangshu_wordmark_gold", title: "WANGSHU 英文鎏金主字标（透明底）", usage_note: "海报横版主 Logo / 片尾主标", r2_url: `${R2}/brand/vi/20261214_223757_01_wangshu_wordmark_gold_transparent.png` },
    { id: "sa_vi_02", sku_id: "GLOBAL_VI", asset_role: "brand_vi", sub_key: "02_wangshu_seal_gold_single", title: "「望舒」单框鎏金印章（透明底）", usage_note: "与管身一致的高定落款", r2_url: `${R2}/brand/vi/20261214_223758_02_wangshu_seal_gold_single_transparent.png` },
    { id: "sa_vi_04", sku_id: "GLOBAL_VI", asset_role: "brand_vi", sub_key: "04_wangshu_seal_red_single", title: "「望舒」单框朱红阳文印章（透明底）", usage_note: "现代东方点睛红印角标", r2_url: `${R2}/brand/vi/20261214_223758_04_wangshu_seal_red_single_transparent.png` },
    { id: "sa_vi_06", sku_id: "GLOBAL_VI", asset_role: "brand_vi", sub_key: "06_wangshu_seal_red_inverse", title: "「望舒」朱红底白字阴文印章（透明底）", usage_note: "高辨识度满底红印", r2_url: `${R2}/brand/vi/20261214_223759_06_wangshu_seal_red_inverse_transparent.png` },
  ],
  models: [
    {
      code: "EU-03",
      title: "EU-03 · Mila · 白种摩登年轻时尚（硬性约束：圆润无沟下巴）",
      primary_r2_url: `${R2}/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`,
      angles_json: JSON.stringify({
        "00_master": `${R2}/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`,
        "02_3quarter_left": `${R2}/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`,
      }),
    },
    {
      code: "EU-01",
      title: "EU-01 · Alina · 东欧清冷知性大女主",
      primary_r2_url: `${R2}/models/signed/EU-01/20261214_220555_EU-01_01_front.png`,
      angles_json: JSON.stringify({
        "01_front": `${R2}/models/signed/EU-01/20261214_220555_EU-01_01_front.png`,
      }),
    },
    {
      code: "AS-03",
      title: "AS-03 · Yue 月 · 东方清冷骨相高定",
      primary_r2_url: `${R2}/models/signed/AS-03/20261214_220618_AS-03_01_front.png`,
      angles_json: JSON.stringify({
        "01_front": `${R2}/models/signed/AS-03/20261214_220618_AS-03_01_front.png`,
      }),
    },
  ],
  projects: [
    {
      id: "B02-B2_v3",
      code: "B02-B2_v3",
      title: "单时空微电影《门开之前 / За секунду до выхода》",
      sku_id: "WS-LIP-001",
      campaign_type: "video",
      aspect_ratio: "9:16",
      model_id: "EU-03",
      model_name: "EU-03 · Mila · 白种摩登年轻时尚",
      model_ref_url: `${R2}/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`,
      notion_page_id: "4375ccb8-2511-8180-b120-d0a52c1dfeab",
      status: "AI执行中",
      sheet_r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_083043_B02-B2_v3_continuity_master_2x2.jpg`,
      script_body: "【SOP v3.1】3200K 暖洞石剧院前厅 + 暗胡桃木门缝金光，EU-03 Mila 身着哑光黑丝绒西装裙，素唇起势 -> 经典缎光正红定场推门而出。",
      vi_overlay_key: "01_wangshu_wordmark_gold",
    },
    {
      id: "IMG-WS001-KV1",
      code: "IMG-WS001-KV1",
      title: "WS-LIP-001 冬季剧院高定平面 KV & 电商视觉组图",
      sku_id: "WS-LIP-001",
      campaign_type: "image",
      aspect_ratio: "4:5",
      model_id: "EU-03",
      model_name: "EU-03 · Mila · 白种摩登年轻时尚",
      model_ref_url: `${R2}/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png`,
      notion_page_id: "",
      status: "制作中",
      sheet_r2_url: "",
      script_body: "面向俄罗斯 VK / Ozon 的高定平面视觉：模特持管主视觉 + 暖洞石建筑感静物 + 缎光唇妆微距落版海报。",
      vi_overlay_key: "01_wangshu_wordmark_gold",
    },
  ],
  shots: [
    { id: "B02-B2_v3_M-A", project_id: "B02-B2_v3", code: "M-A", sort_order: 1, title: "母板 A (镜1锚点) · 35mm 洞石前厅起势 · 哑光黑丝绒 + 素唇深呼吸", lip_state: "素唇（涂前）", default_motion_prompt: "Subtle handheld 35mm cinema breathing motion in warm travertine vestibule.", edit_duration: 3.2, include_product: 0, ru_subtitle: "Тишина за секунду до выхода." },
    { id: "B02-B2_v3_M-B", project_id: "B02-B2_v3", code: "M-B", sort_order: 2, title: "母板 B (镜3A锚点) · 100mm 鼻下极微距 · 严格素唇基准", lip_state: "素唇（涂前）", default_motion_prompt: "Locked 100mm macro cinema frame, calm steady breath under warm tungsten lighting.", edit_duration: 2.4, include_product: 0, ru_subtitle: "" },
    { id: "B02-B2_v3_M-C", project_id: "B02-B2_v3", code: "M-C", sort_order: 3, title: "母板 C (镜3B锚点) · 50mm 镜前特写 · 经典缎光正红唇定场", lip_state: "经典缎光正红（涂后）", default_motion_prompt: "Intimate 50mm close-up, she lifts her calm blue-grey eyes toward her mirror reflection.", edit_duration: 3.4, include_product: 1, product_ref_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231126_WS-LIP-001_handheld_05_inner_tube_upright.jpg`, ru_subtitle: "Один штрих — и образ завершён." },
    { id: "B02-B2_v3_M-D", project_id: "B02-B2_v3", code: "M-D", sort_order: 4, title: "母板 D (镜4锚点) · 35mm 推门步入金色大厅散景", lip_state: "经典缎光正红（涂后）", default_motion_prompt: "Smooth 35mm tracking shot pushing open dark walnut door into golden chandelier bokeh.", edit_duration: 4.0, include_product: 0, ru_subtitle: "WANGSHU · Восточная роскошь" },
    { id: "IMG-WS001-KV1_KV-1", project_id: "IMG-WS001-KV1", code: "KV-1", sort_order: 1, title: "版位 1 · 模特持管主视觉海报（EU-03 + 手持方管融合）", lip_state: "经典缎光正红（涂后）", edit_duration: 0, include_product: 1, aspect_ratio: "4:5", product_ref_url: `${R2}/sku/WS-LIP-001/handheld-scale-refs/20261214_231102_WS-LIP-001_handheld_01_closed_front.jpg`, ru_subtitle: "Шёлковый алый · Фарфор и золото" },
    { id: "IMG-WS001-KV1_KV-2", project_id: "IMG-WS001-KV1", code: "KV-2", sort_order: 2, title: "版位 2 · 暖洞石建筑感静物台面（双管抽出阶梯金内管）", lip_state: "产品高定静物", edit_duration: 0, include_product: 1, aspect_ratio: "1:1", product_ref_url: `${R2}/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png`, ru_subtitle: "WANGSHU · WS-LIP-001" },
  ],
  variants: [
    { id: "var_b02_ma_v1", project_id: "B02-B2_v3", shot_id: "B02-B2_v3_M-A", shot_code: "M-A", version: 1, parent_variant_id: "", r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_082627_B02-B2_v3_MA_vestibule_bare_lips.png`, prompt: "9:16 European cinema still inside warm travertine vestibule, EU-03 Mila in matte-black velvet blazer, bare lips, smooth rounded chin with NO chin cleft.", tweak_note: "树状基准母板 M-A", engine: "fal:flux-kontext", status: "locked", created_by: "ai-pipeline", locked_by: "chris", sku_id: "WS-LIP-001", seed: 420811, estimated_cost_usd: 0.04, qc_status: "ok", take_role: "primary" },
    { id: "var_b02_mb_v2", project_id: "B02-B2_v3", shot_id: "B02-B2_v3_M-B", shot_code: "M-B", version: 2, parent_variant_id: "var_b02_ma_v1", r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_083037_B02-B2_v3_MB_100mm_macro_bare_lips.png`, prompt: "Luxury cosmetics editorial 100mm macro close-up portrait of EU-03 Mila, natural uncolored lips, smooth rounded chin with no cleft.", tweak_note: "100mm 微距素唇修复版", engine: "fal:flux-kontext", status: "needs_tweak", created_by: "ai-pipeline", locked_by: "", sku_id: "WS-LIP-001", seed: 420812, estimated_cost_usd: 0.04, qc_status: "ok", take_role: "candidate" },
    { id: "var_b02_mc_v1", project_id: "B02-B2_v3", shot_id: "B02-B2_v3_M-C", shot_code: "M-C", version: 1, parent_variant_id: "var_b02_ma_v1", r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MC_50mm_mirror_red_lips.png`, prompt: "50mm cinema close-up of EU-03 Mila with classic satin true-red lipstick.", tweak_note: "镜前经典缎光正红唇定场", engine: "fal:flux-kontext", status: "candidate", created_by: "ai-pipeline", locked_by: "", sku_id: "WS-LIP-001", seed: 420813, estimated_cost_usd: 0.04, qc_status: "ok", take_role: "candidate" },
    { id: "var_b02_md_v1", project_id: "B02-B2_v3", shot_id: "B02-B2_v3_M-D", shot_code: "M-D", version: 1, parent_variant_id: "var_b02_ma_v1", r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MD_35mm_door_exit_red_lips.png`, prompt: "35mm tracking shot of EU-03 Mila pushing open dark walnut door into golden foyer bokeh.", tweak_note: "推门步入金色大厅散景", engine: "fal:flux-kontext", status: "locked", created_by: "ai-pipeline", locked_by: "chris", sku_id: "WS-LIP-001", seed: 420814, estimated_cost_usd: 0.04, qc_status: "ok", take_role: "primary" },
    { id: "var_img_kv1_v1", project_id: "IMG-WS001-KV1", shot_id: "IMG-WS001-KV1_KV-1", shot_code: "KV-1", version: 1, parent_variant_id: "", r2_url: `${R2}/drafts/continuity_masters/B02-B2_v3/20261215_082644_B02-B2_v3_MC_50mm_mirror_red_lips.png`, prompt: "Luxury cosmetics KV portrait of EU-03 Mila.", tweak_note: "人物妆效基准图（可多图融合手持方管）", engine: "fal:flux-kontext", status: "candidate", created_by: "system", locked_by: "", sku_id: "WS-LIP-001", aspect_ratio: "4:5", seed: 51001, estimated_cost_usd: 0.04, qc_status: "ok" },
    { id: "var_img_kv2_v1", project_id: "IMG-WS001-KV1", shot_id: "IMG-WS001-KV1_KV-2", shot_code: "KV-2", version: 1, parent_variant_id: "", r2_url: `${R2}/sku/WS-LIP-001/master-packshots/20261214_212235_WS-LIP-001_master_04_open_dual_tube.png`, prompt: "Official master packshot open dual tube.", tweak_note: "官方双管母版基准", engine: "master-packshot", status: "locked", created_by: "system", locked_by: "chris", sku_id: "WS-LIP-001", aspect_ratio: "1:1", seed: null, estimated_cost_usd: 0, qc_status: "ok" },
  ],
  comments: [
    { id: "cmt_seed_1", variant_id: "var_b02_mb_v2", project_id: "B02-B2_v3", author: "chris", role: "主理人", body: "M-B v2 已修复黑屏，可在节点画布直接连线做 M-B -> M-C 首尾帧丝滑衔接。", created_at: "2026-12-15T08:31:10Z" },
  ],
  jobs: [],
  presets: [
    { id: "preset_ws_light_3200k", category: "光影场景", title: "3200K 暖洞石剧院光影", prompt_text: "Intimate dimly lit luxury European theater powder vestibule with warm honed travertine stone walls, minimalist frameless mirror catching warm 3200K golden tungsten wall-sconce light, heavy dark walnut door with golden foyer light seam, deep velvety shadows, subtle 35mm film grain.", scope: "global" },
    { id: "preset_ws_macro_100mm", category: "镜头构图", title: "100mm 鼻下唇部微距（安全防黑帧）", prompt_text: "Luxury cosmetics editorial 100mm macro close-up portrait framing cleanly from nose tip down to smooth gently rounded chin and matte-black velvet lapel, shallow cinematic depth of field, authentic skin texture.", scope: "image" },
    { id: "preset_ws_eu03_chin", category: "锁脸护栏", title: "EU-03 圆润无沟下巴兜底词", prompt_text: "EU-03 Mila, sleek honey-brown straight hair, calm blue-grey eyes. Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.", scope: "global" },
    { id: "preset_ws_lip001_spec", category: "SKU规格", title: "WS-LIP-001 细长方管物理规格", prompt_text: "WangShu WS-LIP-001 luxury lipstick: slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total 80.5mm), champagne-gold (#DEBA76) plum blossom and WANGSHU serif wordmark.", scope: "global" },
    { id: "preset_ws_satin_red", category: "唇妆质感", title: "经典缎光正红唇（涂后定场）", prompt_text: "Lips freshly coated in rich luminous classic satin true-red lipstick (#9E1B24) with refined warm tungsten specular sheen contrasting against matte-black velvet blazer.", scope: "image" },
    { id: "preset_ws_bare_lips", category: "唇妆质感", title: "严格素唇原生对照（涂前）", prompt_text: "Completely natural bare soft-nude lips with zero red pigment, delicate authentic natural lip texture, calm relaxed resting mouth.", scope: "image" },
    { id: "preset_ws_motion_mirror", category: "电影运镜", title: "50mm 镜前缓慢推近定场", prompt_text: "Subtle 50mm cinema push-in. She finishes pressing her luminous satin red lips together, lowers her hand smoothly out of frame, and lifts her calm poised gaze toward her mirror reflection.", scope: "video" },
    { id: "preset_ws_motion_door", category: "电影运镜", title: "35mm 推门步入金色散景（衔接转场）", prompt_text: "Smooth 35mm tracking cinema shot. She pushes open the dark walnut vestibule door and glides forward into warm defocused golden chandelier bokeh of the theater foyer.", scope: "video" },
  ],
  costSummary: { project_cost_usd: 0.16, today_team_cost_usd: 0.24, total_cost_usd: 0.24 },
  providers: [
    { id: "fal:flux-kontext", name: "Flux Pro Kontext（单图连续性微调）", vendor: "fal.ai", capability: "image.edit", mediaOutput: "image", secretKey: "FAL_KEY", ready: false, badge: "主力母板", description: "单图连续性微调衍生，支持 Seed 复现与 Webhook 自动归档。", supportedRatios: ["9:16", "4:5", "1:1", "16:9"], maxRefImages: 1, pricing: { unit: "image", usd: 0.04 } },
    { id: "fal:flux-kontext-multi", name: "Flux Kontext Max Multi（模特 + SKU 多图融合）", vendor: "fal.ai", capability: "image.multi_ref", mediaOutput: "image", secretKey: "FAL_KEY", ready: false, badge: "SKU 同框旗舰", description: "同时输入模特锁脸图 + SKU 白底/手持尺度图，精准合成人货同框大片。", supportedRatios: ["9:16", "4:5", "1:1", "16:9"], maxRefImages: 4, pricing: { unit: "image", usd: 0.08 } },
    { id: "fal:birefnet", name: "BiRefNet v2（商品高精抠透明底）", vendor: "fal.ai", capability: "image.utility", mediaOutput: "transparent_png", secretKey: "FAL_KEY", ready: false, badge: "电商抠图", description: "一键提取商品边缘干净的透明 PNG。", supportedRatios: ["原图比例"], maxRefImages: 1, pricing: { unit: "image", usd: 0.01 } },
    { id: "fal:clarity-upscaler", name: "Clarity Upscaler（4K 高清纹理放大）", vendor: "fal.ai", capability: "image.utility", mediaOutput: "image", secretKey: "FAL_KEY", ready: false, badge: "4K 超分", description: "提升白瓷、金顶与唇妆微距高清细节。", supportedRatios: ["原图比例"], maxRefImages: 1, pricing: { unit: "image", usd: 0.03 } },
    { id: "runway:gen4.5", name: "Runway Gen-4.5（旗舰电影级 / 支持首尾帧）", vendor: "Runway", capability: "video.i2v", mediaOutput: "video", secretKey: "RUNWAYML_API_SECRET", ready: false, badge: "电影主力", description: "支持单首帧 I2V 与 first+last 双帧衔接。", supportedRatios: ["9:16", "16:9"], supportedDurations: [5, 10], maxRefImages: 2, supportsEndFrame: true, pricing: { unit: "second", usd: 0.12 } },
    { id: "runway:gen4_turbo", name: "Runway Gen-4 Turbo（极速试拍 / 支持首尾帧）", vendor: "Runway", capability: "video.i2v", mediaOutput: "video", secretKey: "RUNWAYML_API_SECRET", ready: false, badge: "极速试拍", description: "快速验证运镜走位，支持首尾帧衔接。", supportedRatios: ["9:16", "16:9"], supportedDurations: [5, 10], maxRefImages: 2, supportsEndFrame: true, pricing: { unit: "second", usd: 0.05 } },
    { id: "fal:kling-v3-pro", name: "可灵 Kling 3.0 Pro（手部持管 & 首尾帧视频）", vendor: "fal.ai", capability: "video.i2v", mediaOutput: "video", secretKey: "FAL_KEY", ready: false, badge: "手部/产品强项", description: "共用 FAL_KEY，擅长手部拿握口红结构稳定与首尾帧过渡。", supportedRatios: ["9:16", "16:9"], supportedDurations: [5, 10], maxRefImages: 2, supportsEndFrame: true, pricing: { unit: "second", usd: 0.14 } },
    { id: "fal:veo3.1-fast", name: "Google Veo 3.1 Fast（自然物理光影视频）", vendor: "fal.ai", capability: "video.i2v", mediaOutput: "video", secretKey: "FAL_KEY", ready: false, badge: "光影动态", description: "共用 FAL_KEY，擅长散景流动与真实物理反射。", supportedRatios: ["9:16", "16:9"], supportedDurations: [4, 6, 8], maxRefImages: 1, pricing: { unit: "second", usd: 0.10 } },
    { id: "fal:veo3.1-flf", name: "Google Veo 3.1 Fast FLF（首尾帧丝滑衔接）", vendor: "fal.ai", capability: "video.flf", mediaOutput: "video", secretKey: "FAL_KEY", ready: false, badge: "首尾帧衔接", description: "接收首帧 + 尾帧母板，生成两镜之间丝滑过渡的视频片段。", supportedRatios: ["9:16", "16:9"], supportedDurations: [4, 6, 8], maxRefImages: 2, supportsEndFrame: true, pricing: { unit: "second", usd: 0.10 } },
    { id: "fal:flux3-extend", name: "Flux 3 Extend Video（尾帧向后无缝续写）", vendor: "fal.ai", capability: "video.extend", mediaOutput: "video", secretKey: "FAL_KEY", ready: false, badge: "尾帧续写", description: "接收已有视频 Take 的 R2 URL，从尾帧自然向后续写下一段剧情。", supportedRatios: ["原视频比例"], supportedDurations: [5, 8], maxRefImages: 0, supportsSourceVideo: true, pricing: { unit: "second", usd: 0.12 } },
    { id: "runway:aleph2", name: "Runway Aleph 2.0（实拍视频换产品 / 换场景）", vendor: "Runway", capability: "video.v2v", mediaOutput: "video", secretKey: "RUNWAYML_API_SECRET", ready: false, badge: "真品实拍替换", description: "实拍手持动作结合首帧替换为高定场景。", supportedRatios: ["原视频比例"], supportedDurations: [5], maxRefImages: 1, supportsSourceVideo: true, pricing: { unit: "second", usd: 0.15 } },
    { id: "elevenlabs:tts", name: "ElevenLabs Multilingual v2（俄语高定旁白）", vendor: "ElevenLabs", capability: "audio.tts", mediaOutput: "audio", secretKey: "ELEVENLABS_API_KEY", ready: false, badge: "俄语旁白", description: "生成俄语高定独白 MP3 直入 FCPXML 音轨。", supportedRatios: [], maxRefImages: 0, pricing: { unit: "request", usd: 0.05 } },
    { id: "elevenlabs:sfx", name: "ElevenLabs Foley（磁吸开盖 / 环境音效）", vendor: "ElevenLabs", capability: "audio.sfx", mediaOutput: "audio", secretKey: "ELEVENLABS_API_KEY", ready: false, badge: "高定拟音", description: "生成瓷管抽拉阻尼与环境音效。", supportedRatios: [], maxRefImages: 0, pricing: { unit: "request", usd: 0.05 } },
    { id: "wangshu:director", name: "望舒 AI 创意分镜与摄影 Prompt 导演", vendor: "WangShu / OpenAI", capability: "assist.prompt", mediaOutput: "json", secretKey: "内置常驻", ready: true, badge: "内置常驻", description: "自动注入 SKU 物理规格与锁脸红线编排双轨分镜。", supportedRatios: ["9:16", "4:5", "1:1", "16:9"], maxRefImages: 0, pricing: { unit: "request", usd: 0 } },
  ],
};
