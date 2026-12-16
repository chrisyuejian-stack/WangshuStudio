/**
 * 望舒 WangShu Creative OS v3.1 — Final Cut Pro 原生多轨工程导出引擎 (.fcpxml v1.10)
 * 支持：
 *  - 动态 N 镜时间轴 + 0.45s 解冻帧预裁（保留前后 Handles 余量）
 *  - 全分镜（含第 0 镜）多 Take <audition> 试演集，自动将 primary Take 置顶为主选镜头并无损挂载连结轨道
 *  - 俄语 Georgia 衬线 Basic Title 可双击修改字幕轨 (lane="1")
 *  - 品牌透明 WANGSHU 鎏金字标 / 印章图层轨 (lane="2+")
 *  - ElevenLabs 俄语配音 / Foley 音效轨 (lane="-1") 与背景音乐轨 (lane="-2")
 *  - collectFcpxmlMediaManifest(cfg) 与 XML 1:1 对齐的离线媒资打包清单
 */

export function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function secToFcpTime(seconds, fps = 24) {
  const frames = Math.round(Number(seconds || 0) * fps);
  return frames <= 0 ? "0s" : `${frames * 100}/${fps * 100}s`;
}

function orderShotTakes(takes = []) {
  if (!Array.isArray(takes) || takes.length <= 1) {
    return Array.isArray(takes) ? takes.slice() : [];
  }
  const primaryIdx = takes.findIndex(
    (tk) => tk?.is_primary === true || tk?.primary === true || tk?.role === "primary"
  );
  if (primaryIdx <= 0) return takes.slice();
  return [takes[primaryIdx], ...takes.slice(0, primaryIdx), ...takes.slice(primaryIdx + 1)];
}

const SHOT_MODE_META = {
  ai_story: { role: "video.ai-story", label: "AI剧情" },
  live_relight: { role: "video.live-relight", label: "实拍融合" },
  hybrid_inpaint: { role: "video.hybrid-inpaint", label: "局部换物" },
};

function resolveShotModeMeta(shotMode) {
  const key = String(shotMode || "ai_story").trim().toLowerCase();
  if (SHOT_MODE_META[key]) {
    return { shotMode: key, ...SHOT_MODE_META[key] };
  }
  return { shotMode: "ai_story", ...SHOT_MODE_META.ai_story };
}

function compileFcpxmlInternal(cfg = {}) {
  const projectName = cfg.project_name || "WangShu_Commercial_Edit";
  const fps = Number(cfg.fps || 24);
  const width = Number(cfg.width || 1080);
  const height = Number(cfg.height || 1920);
  const lutPreset = String(cfg.lut_preset || "wangshu_3200k").trim() || "wangshu_3200k";
  const gradeSummary = `LUT=${lutPreset} | Grade=3200K warm travertine + 35mm grain 12% + sharpness match`;
  const resources = [
    `    <format id="r_fmt" name="FFVideoFormatRateUndefined" frameDuration="100/${fps * 100}s" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>`,
    `    <effect id="r_title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>`,
  ];

  let assetCounter = 1;
  const pathToRid = new Map();
  const manifestByFilename = new Map();

  const registerAsset = (
    srcPath,
    r2Url,
    fullDurSec = 5.0,
    hasVideo = 1,
    hasAudio = 0,
    kind = "video",
    opts = {}
  ) => {
    const cleanUrl = String(r2Url || "").trim();
    const cleanPath = String(srcPath || "").trim();
    const isUpscaled = Boolean(opts?.isUpscaled);
    const key = isUpscaled ? (cleanUrl || cleanPath) : (cleanUrl || cleanPath);
    if (pathToRid.has(key)) {
      const existing = pathToRid.get(key);
      if (cleanUrl && manifestByFilename.has(existing.filename) && !manifestByFilename.get(existing.filename).r2_url) {
        manifestByFilename.get(existing.filename).r2_url = cleanUrl;
      }
      return existing.rid;
    }
    const rid = `r_a${assetCounter++}`;
    const raw = String(cleanPath || cleanUrl || `clip_${assetCounter}.mp4`).split("?")[0].split("#")[0];
    let filename = raw.split("/").pop() || `clip_${assetCounter}.mp4`;

    // 若同名文件已指向不同的 R2 URL，自动追加唯一后缀消除覆盖冲突，确保 XML 与 manifest 1:1 严格一致
    if (
      manifestByFilename.has(filename) &&
      cleanUrl &&
      manifestByFilename.get(filename).r2_url &&
      manifestByFilename.get(filename).r2_url !== cleanUrl
    ) {
      const extMatch = filename.match(/(\.[^.]+)$/);
      const ext = extMatch ? extMatch[1] : "";
      const rawStem = ext ? filename.slice(0, -ext.length) : filename;
      const is4kStem = /_4k$/i.test(rawStem);
      const baseStem = is4kStem ? rawStem.replace(/_4k$/i, "") : rawStem;
      const rawTag = String(opts?.uniqueTag || rid).replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "") || rid;
      let candidate = is4kStem ? `${baseStem}_${rawTag}_4k${ext}` : `${baseStem}_${rawTag}${ext}`;
      let suffixNum = 2;
      while (
        manifestByFilename.has(candidate) &&
        manifestByFilename.get(candidate).r2_url &&
        manifestByFilename.get(candidate).r2_url !== cleanUrl
      ) {
        candidate = is4kStem
          ? `${baseStem}_${rawTag}_${suffixNum}_4k${ext}`
          : `${baseStem}_${rawTag}_${suffixNum}${ext}`;
        suffixNum++;
      }
      filename = candidate;
    }

    const stem = filename.replace(/\.[^.]+$/, "");
    const fmtAttr = hasVideo ? ' format="r_fmt"' : "";
    const mediaUri = `file://./media/${encodeURIComponent(filename)}`;
    if (cleanUrl) {
      resources.push(`    <!-- R2 Source: ${xmlEscape(cleanUrl)} -->`);
    }
    resources.push(
      `    <asset id="${rid}" name="${xmlEscape(stem)}" start="0s" duration="${secToFcpTime(fullDurSec, fps)}" hasVideo="${hasVideo}" hasAudio="${hasAudio}"${fmtAttr}><media-rep kind="original-media" src="${xmlEscape(mediaUri)}"/></asset>`
    );
    pathToRid.set(key, { rid, filename });
    if (!manifestByFilename.has(filename)) {
      manifestByFilename.set(filename, {
        filename,
        media_path: `media/${filename}`,
        r2_url: cleanUrl || "",
        kind,
      });
    } else if (cleanUrl && !manifestByFilename.get(filename).r2_url) {
      manifestByFilename.get(filename).r2_url = cleanUrl;
    }
    return rid;
  };

  const spineItems = [];
  let timelineCursor = 0.0;
  const shots = cfg.shots || [];
  const autoSubtitles = [];

  const clampTakeTiming = (rawIn, rawDur, fullDurSec) => {
    const safeFull = Number(fullDurSec || 0);
    let safeIn = Math.max(0, Number(rawIn || 0));
    let safeDur = Math.max(1 / fps, Number(rawDur || 3.2));
    if (safeFull > 0) {
      const fullFrames = Math.max(1, Math.round(safeFull * fps));
      let durFrames = Math.max(1, Math.min(fullFrames, Math.round(safeDur * fps)));
      let inFrames = Math.max(0, Math.round(safeIn * fps));
      if (inFrames + durFrames > fullFrames) {
        inFrames = Math.max(0, fullFrames - durFrames);
      }
      safeIn = inFrames / fps;
      safeDur = durFrames / fps;
    }
    return { safeIn, safeDur };
  };

  const resolveTakeTiming = (tk, fallbackTrimIn, fallbackEditDur, fullDurSec) => {
    const hasCustomIn = tk?.trim_in_sec != null && tk.trim_in_sec !== "" && Number.isFinite(Number(tk.trim_in_sec));
    const hasCustomOut = tk?.trim_out_sec != null && tk.trim_out_sec !== "" && Number.isFinite(Number(tk.trim_out_sec));
    const rawIn = hasCustomIn
      ? Math.max(0, Number(tk.trim_in_sec))
      : Math.max(0, Number(tk?.trim_in ?? fallbackTrimIn));
    let rawDur = fallbackEditDur;
    if (hasCustomOut && Number(tk.trim_out_sec) > rawIn) {
      rawDur = Number(tk.trim_out_sec) - rawIn;
    } else if (hasCustomIn && Number(fullDurSec) > rawIn) {
      rawDur = Math.min(fallbackEditDur, Number(fullDurSec) - rawIn);
    }
    return clampTakeTiming(rawIn, rawDur, fullDurSec);
  };

  const preferUpscaled = cfg.prefer_upscaled !== false;
  const resolveTakeMedia = (tk, shotCode = "") => {
    const upscaledUrl = String(tk?.upscaled_r2_url || "").trim();
    const useUpscaled = Boolean(preferUpscaled && upscaledUrl);
    const r2Url = useUpscaled ? upscaledUrl : String(tk?.r2_url || "").trim();
    let srcPath = String(tk?.path || "").trim();
    if (useUpscaled) {
      if (srcPath) {
        if (!/_4k\.[^.]+$/i.test(srcPath)) {
          srcPath = /\.[^.]+$/.test(srcPath)
            ? srcPath.replace(/\.[^.]+$/, "_4k.mp4")
            : `${srcPath}_4k.mp4`;
        }
      } else {
        const rawUrl = upscaledUrl.split("?")[0].split("#")[0];
        const baseName = rawUrl.split("/").pop() || "clip_4k.mp4";
        srcPath = /_4k\.[^.]+$/i.test(baseName)
          ? `media/${baseName}`
          : `media/${baseName.replace(/\.[^.]+$/, "")}_4k.mp4`;
      }
    }
    const uniqueTag = [tk?.shot_code || shotCode, tk?.job_id].filter(Boolean).join("_");
    return { srcPath, r2Url, isUpscaled: useUpscaled, uniqueTag };
  };

  shots.forEach((shot) => {
    const editDur = Math.max(1 / fps, Number(shot.edit_duration || 3.2));
    const trimIn = Math.max(0, Number(shot.trim_in ?? 0.45));
    const takes = orderShotTakes(shot.takes || []);
    const offsetStr = secToFcpTime(timelineCursor, fps);
    const itemTimelineOffset = timelineCursor;
    let spineDur = editDur;
    const { shotMode, role, label: zhLabel } = resolveShotModeMeta(shot.shot_mode);
    const trackComment = `            <!-- TrackRole: ${shotMode} (${role}) | LUT: ${xmlEscape(lutPreset)} | FilmGrainMatch: 3200K_35mm_subtle -->`;
    const noteText = `Track=${shotMode} (${zhLabel}) | Role=${role} | ${gradeSummary}`;
    const keywordValue = `${zhLabel} (${shotMode})`;

    if (takes.length === 0) {
      const editDurStr = secToFcpTime(editDur, fps);
      spineItems.push({
        type: "gap",
        comment: trackComment,
        open: `            <gap name="${xmlEscape(`${shot.shot_code}_Placeholder`)}" offset="${offsetStr}" start="0s" duration="${editDurStr}">`,
        noteLine: `              <note>${xmlEscape(noteText)}</note>`,
        tailLines: [
          `              <keyword start="0s" duration="${editDurStr}" value="${xmlEscape(keywordValue)}"/>`,
        ],
        close: `            </gap>`,
        start: 0.0,
        timelineOffset: itemTimelineOffset,
      });
    } else if (takes.length === 1) {
      const tk = takes[0];
      const fullDurSec = Number(tk.source_duration || 5.0);
      const { safeIn: tkIn, safeDur: clipDur } = resolveTakeTiming(tk, trimIn, editDur, fullDurSec);
      const media = resolveTakeMedia(tk, shot.shot_code);
      const rid = registerAsset(media.srcPath, media.r2Url, fullDurSec, 1, tk.has_audio ? 1 : 0, "video", {
        isUpscaled: media.isUpscaled,
        uniqueTag: media.uniqueTag,
      });
      const startStr = secToFcpTime(tkIn, fps);
      const durStr = secToFcpTime(clipDur, fps);
      spineDur = clipDur;
      spineItems.push({
        type: "clip",
        comment: trackComment,
        open: `            <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" offset="${offsetStr}" start="${startStr}" duration="${durStr}" format="r_fmt">`,
        noteLine: `              <note>${xmlEscape(noteText)}</note>`,
        tailLines: [
          `              <keyword start="${startStr}" duration="${durStr}" value="${xmlEscape(keywordValue)}"/>`,
          `              <metadata><md key="com.apple.proapps.studio.reel" value="${xmlEscape(role)}"/></metadata>`,
        ],
        close: `            </asset-clip>`,
        start: tkIn,
        timelineOffset: itemTimelineOffset,
      });
    } else {
      const firstTk = takes[0];
      const firstFullDur = Number(firstTk.source_duration || 5.0);
      const { safeIn: firstTkIn, safeDur: firstClipDur } = resolveTakeTiming(
        firstTk,
        trimIn,
        editDur,
        firstFullDur
      );
      const firstMedia = resolveTakeMedia(firstTk, shot.shot_code);
      const firstRid = registerAsset(
        firstMedia.srcPath,
        firstMedia.r2Url,
        firstFullDur,
        1,
        firstTk.has_audio ? 1 : 0,
        "video",
        {
          isUpscaled: firstMedia.isUpscaled,
          uniqueTag: firstMedia.uniqueTag,
        }
      );
      const firstStartStr = secToFcpTime(firstTkIn, fps);
      const firstDurStr = secToFcpTime(firstClipDur, fps);
      spineDur = firstClipDur;
      const otherLines = takes.slice(1).map((tk) => {
        const tkFullDur = Number(tk.source_duration || 5.0);
        const { safeIn: tkIn, safeDur: tkClipDur } = resolveTakeTiming(
          tk,
          trimIn,
          editDur,
          tkFullDur
        );
        const media = resolveTakeMedia(tk, shot.shot_code);
        const rid = registerAsset(media.srcPath, media.r2Url, tkFullDur, 1, tk.has_audio ? 1 : 0, "video", {
          isUpscaled: media.isUpscaled,
          uniqueTag: media.uniqueTag,
        });
        const tkStartStr = secToFcpTime(tkIn, fps);
        const tkDurStr = secToFcpTime(tkClipDur, fps);
        return [
          `              <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" start="${tkStartStr}" duration="${tkDurStr}" format="r_fmt">`,
          `                <note>${xmlEscape(noteText)}</note>`,
          `                <keyword start="${tkStartStr}" duration="${tkDurStr}" value="${xmlEscape(keywordValue)}"/>`,
          `                <metadata><md key="com.apple.proapps.studio.reel" value="${xmlEscape(role)}"/></metadata>`,
          `              </asset-clip>`,
        ].join("\n");
      });
      spineItems.push({
        type: "audition",
        comment: trackComment,
        offsetStr,
        firstOpenTag: `              <asset-clip name="${xmlEscape(firstTk.name)}" ref="${firstRid}" start="${firstStartStr}" duration="${firstDurStr}" format="r_fmt">`,
        firstNoteLine: `                <note>${xmlEscape(noteText)}</note>`,
        firstTailLines: [
          `                <keyword start="${firstStartStr}" duration="${firstDurStr}" value="${xmlEscape(keywordValue)}"/>`,
          `                <metadata><md key="com.apple.proapps.studio.reel" value="${xmlEscape(role)}"/></metadata>`,
        ],
        otherLines,
        start: firstTkIn,
        timelineOffset: itemTimelineOffset,
      });
    }

    if (shot.ru_subtitle && String(shot.ru_subtitle).trim()) {
      autoSubtitles.push({
        start: timelineCursor + 0.15,
        end: timelineCursor + Math.max(0.8, spineDur - 0.15),
        text: String(shot.ru_subtitle).trim(),
      });
    }

    timelineCursor += spineDur;
  });

  const firstNonGapIdx = spineItems.findIndex((sp) => sp.type !== "gap");
  const anchorIdx = firstNonGapIdx >= 0 ? firstNonGapIdx : 0;
  const anchorItem = spineItems[anchorIdx] || null;
  const anchorTimelineOffset = anchorIdx > 0 ? Number(anchorItem?.timelineOffset || 0) : 0;
  const anchorStart = Math.max(0, Number(anchorItem?.start || 0.0));
  const totalDur = timelineCursor || 10.0;
  const toAnchorOffset = (rawAt) => {
    const safeRel = anchorIdx > 0 ? Math.max(0, Number(rawAt || 0) - anchorTimelineOffset) : Math.max(0, Number(rawAt || 0));
    return secToFcpTime(anchorStart + safeRel, fps);
  };
  const bedDurSec = anchorIdx > 0 ? Math.max(1 / fps, totalDur - anchorTimelineOffset) : totalDur;
  const connected = [];

  // 1. BGM 轨 (lane="-2")
  if (cfg.bgm && (cfg.bgm.r2_url || cfg.bgm.path)) {
    const brid = registerAsset(cfg.bgm.path, cfg.bgm.r2_url, Number(cfg.bgm.source_duration || totalDur + 4), 0, 1, "audio");
    connected.push(
      `              <asset-clip name="${xmlEscape(cfg.bgm.name || "WangShu_BGM")}" lane="-2" offset="${toAnchorOffset(0)}" ref="${brid}" start="0s" duration="${secToFcpTime(bedDurSec, fps)}" audioRole="music"/>`
    );
  }

  // 1B. 环境底噪 / Room Tone 轨 (lane="-3")
  if (cfg.room_tone && (cfg.room_tone.r2_url || cfg.room_tone.path)) {
    const rtRid = registerAsset(
      cfg.room_tone.path || "media/room_tone.mp3",
      cfg.room_tone.r2_url,
      Number(cfg.room_tone.source_duration || totalDur + 4),
      0,
      1,
      "audio"
    );
    connected.push(
      `              <asset-clip name="${xmlEscape(cfg.room_tone.name || "WangShu_RoomTone")}" lane="-3" offset="${toAnchorOffset(0)}" ref="${rtRid}" start="0s" duration="${secToFcpTime(bedDurSec, fps)}" audioRole="effects.room-tone"/>`
    );
  }

  // 2. 俄语配音 & Foley 音效轨 (lane="-1") — 支持 L-Cut / J-Cut 安全钳制，杜绝负偏移
  (cfg.audio_clips || []).forEach((ac, idx) => {
    const rawAt = Number(ac.at || 0) + Number(ac.audio_offset_sec || 0);
    const durSec = Number(ac.duration || 3.0);
    const role = ac.role || "dialogue";
    const arid = registerAsset(ac.path || `media/audio_${idx + 1}.mp3`, ac.r2_url, Math.max(durSec, 4.0), 0, 1, "audio");
    connected.push(
      `              <asset-clip name="${xmlEscape(ac.name || `Audio_${idx + 1}`)}" lane="-1" offset="${toAnchorOffset(rawAt)}" ref="${arid}" start="0s" duration="${secToFcpTime(durSec, fps)}" audioRole="${xmlEscape(role)}"/>`
    );
  });

  // 3. 俄语 Basic Title 字幕轨 (lane="1") — 严格遵循 Apple FCPXML DTD 子元素顺序：<text> -> <text-style-def> -> <adjust-transform>
  const subtitlesToUse = Array.isArray(cfg.subtitles) && cfg.subtitles.length > 0 ? cfg.subtitles : autoSubtitles;
  subtitlesToUse.forEach((sub, idx) => {
    const startSec = Number(sub.start || 0);
    const endSec = Number(sub.end || startSec + 2.5);
    const durSec = Math.max(0.5, endSec - startSec);
    const tsId = `ts_${idx + 1}`;
    connected.push(
      `              <title name="RU_Sub_${idx + 1}" lane="1" offset="${toAnchorOffset(startSec)}" ref="r_title" duration="${secToFcpTime(durSec, fps)}" start="3600s"><text><text-style ref="${tsId}">${xmlEscape(sub.text)}</text-style></text><text-style-def id="${tsId}"><text-style font="Georgia" fontSize="42" fontColor="0.96 0.92 0.87 1" alignment="center"/></text-style-def><adjust-transform position="0 -38"/></title>`
    );
  });

  // 4. 品牌透明 WANGSHU 金标 / 印章图层轨 (lane="2+")
  (cfg.vi_layers || []).forEach((vi, idx) => {
    if (!vi.r2_url && !vi.path) return;
    const atSec = Number(vi.at ?? Math.max(0, totalDur - 3.5));
    const durSec = Number(vi.duration ?? Math.min(3.5, totalDur));
    const scale = Number(vi.scale ?? 0.36);
    const posY = Number(vi.pos_y ?? 30);
    const fallbackKey = String(vi.key || "wangshu_vi");
    const fallbackPath = fallbackKey.includes(".") ? `media/${fallbackKey}` : `media/${fallbackKey}.png`;
    const vrid = registerAsset(vi.path || fallbackPath, vi.r2_url, 15.0, 1, 0, "image");
    connected.push(
      `              <video name="${xmlEscape(vi.name || "WANGSHU_VI_Logo")}" lane="${2 + idx}" offset="${toAnchorOffset(atSec)}" ref="${vrid}" start="0s" duration="${secToFcpTime(durSec, fps)}"><adjust-transform position="0 ${posY}" scale="${scale} ${scale}"/></video>`
    );
  });

  const blocks = [];
  spineItems.forEach((sp, i) => {
    if (sp.comment) blocks.push(sp.comment);
    if (sp.type === "audition") {
      const audLines = [`            <audition offset="${sp.offsetStr}">`];
      audLines.push(sp.firstOpenTag);
      if (sp.firstNoteLine) audLines.push(sp.firstNoteLine);
      if (i === anchorIdx && connected.length > 0) {
        for (const c of connected) {
          audLines.push(`  ${c}`);
        }
      }
      if (Array.isArray(sp.firstTailLines)) audLines.push(...sp.firstTailLines);
      audLines.push(`              </asset-clip>`);
      audLines.push(...sp.otherLines);
      audLines.push(`            </audition>`);
      blocks.push(audLines.join("\n"));
    } else if (i === anchorIdx && connected.length > 0) {
      blocks.push(
        sp.open,
        ...(sp.noteLine ? [sp.noteLine] : []),
        ...connected,
        ...(sp.tailLines || []),
        sp.close
      );
    } else {
      blocks.push(
        [sp.open, ...(sp.noteLine ? [sp.noteLine] : []), ...(sp.tailLines || []), sp.close].join("\n")
      );
    }
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE fcpxml>",
    '<fcpxml version="1.10">',
    "  <resources>",
    ...resources,
    "  </resources>",
    "  <library>",
    `    <event name="${xmlEscape(projectName)}">`,
    `      <project name="${xmlEscape(projectName)}">`,
    `        <!-- WangShu Master Color & Grain Grade: LUT=${xmlEscape(lutPreset)} | 3200K warm travertine + 35mm film grain 12% + sharpness match -->`,
    `        <sequence format="r_fmt" duration="${secToFcpTime(totalDur, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    `          <note>${xmlEscape(`WangShu Master Grade | ${gradeSummary}`)}</note>`,
    "          <spine>",
    ...blocks,
    "          </spine>",
    `          <metadata><md key="com.apple.proapps.studio.lutPreset" value="${xmlEscape(lutPreset)}"/><md key="com.apple.proapps.studio.filmGrainMatch" value="3200K_35mm_subtle"/></metadata>`,
    "        </sequence>",
    "      </project>",
    "    </event>",
    "  </library>",
    "</fcpxml>",
    "",
  ].join("\n");

  return {
    xml,
    manifest: Array.from(manifestByFilename.values()),
  };
}

export function buildFcpxmlXml(cfg) {
  return compileFcpxmlInternal(cfg).xml;
}

export function collectFcpxmlMediaManifest(cfg) {
  return compileFcpxmlInternal(cfg).manifest;
}

function bashSingleQuote(str) {
  return `'${String(str || "").replace(/'/g, `'\\''`)}'`;
}

function sanitizeSyncFilename(name, fallback = "media_file") {
  const cleaned = String(name || "")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[\\/]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned || fallback;
}

export function buildMediaSyncScript(cfg = {}, manifest = null) {
  const items = (Array.isArray(manifest) ? manifest : collectFcpxmlMediaManifest(cfg)).filter(
    (item) => item && item.r2_url && item.filename
  );
  const projectName = String(cfg?.project_name || "WangShu_Commercial_Edit")
    .replace(/[\x00-\x1f\x7f\r\n]+/g, " ")
    .trim();
  const lines = [
    "#!/usr/bin/env bash",
    "# WangShu Creative OS v4.0 — Final Cut Pro 离线母带同步脚本（绕开浏览器 200MB ZIP 内存限制）",
    `# 工程: ${projectName}`,
    "# 用法: 将本脚本与导出的 .fcpxml 置于同一目录，在 macOS 终端运行: bash sync_media.sh",
    "set -euo pipefail",
    "",
    "mkdir -p media",
    `echo ${bashSingleQuote(`[WangShu] 正在同步 ${items.length} 个离线媒资至 ./media/ ...`)}`,
  ];

  items.forEach((item, idx) => {
    const safeName = sanitizeSyncFilename(item.filename, `media_${idx + 1}`);
    const relPath = `media/${safeName}`;
    lines.push(
      `echo ${bashSingleQuote(`[${idx + 1}/${items.length}] 下载 ${safeName} ...`)}`
    );
    lines.push(
      `curl -fSL --retry 3 -o ${bashSingleQuote(relPath)} ${bashSingleQuote(item.r2_url)}`
    );
  });

  lines.push(
    'echo "[WangShu] 全部媒资同步完成！请在 Final Cut Pro 中直接导入同目录下的 .fcpxml 文件。"',
    ""
  );
  return lines.join("\n");
}


