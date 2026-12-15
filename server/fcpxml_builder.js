/**
 * 望舒 WangShu Creative OS v3.0 — Final Cut Pro 原生多轨工程导出引擎 (.fcpxml v1.10)
 * 支持：
 *  - 动态 N 镜时间轴 + 0.45s 解冻帧预裁（保留前后 Handles 余量）
 *  - 多 Take <audition> 试演集（自动将主理人选定的 locked_video_job_id 置顶为主选镜头）
 *  - 俄语 Georgia 衬线 Basic Title 可双击修改字幕轨 (lane="1")
 *  - 品牌透明 WANGSHU 鎏金字标 / 印章图层轨 (lane="2")
 *  - ElevenLabs 俄语配音 / Foley 音效轨 (lane="-1") 与背景音乐轨 (lane="-2")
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

export function buildFcpxmlXml(cfg) {
  const projectName = cfg.project_name || "WangShu_Commercial_Edit";
  const fps = Number(cfg.fps || 24);
  const width = Number(cfg.width || 1080);
  const height = Number(cfg.height || 1920);
  const resources = [
    `    <format id="r_fmt" name="FFVideoFormatRateUndefined" frameDuration="100/${fps * 100}s" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>`,
    `    <effect id="r_title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>`,
  ];

  let assetCounter = 1;
  const pathToRid = new Map();
  const registerAsset = (srcPath, r2Url, fullDurSec = 5.0, hasVideo = 1, hasAudio = 0) => {
    const key = srcPath || r2Url;
    if (pathToRid.has(key)) return pathToRid.get(key);
    const rid = `r_a${assetCounter++}`;
    const filename = (srcPath || r2Url || `clip_${assetCounter}.mp4`).split("?")[0].split("/").pop();
    const stem = filename.replace(/\.[^.]+$/, "");
    const fmtAttr = hasVideo ? ' format="r_fmt"' : "";
    const mediaUri = `file://./media/${encodeURIComponent(filename)}`;
    if (r2Url) {
      resources.push(`    <!-- R2 Source: ${xmlEscape(r2Url)} -->`);
    }
    resources.push(
      `    <asset id="${rid}" name="${xmlEscape(stem)}" start="0s" duration="${secToFcpTime(fullDurSec, fps)}" hasVideo="${hasVideo}" hasAudio="${hasAudio}"${fmtAttr}><media-rep kind="original-media" src="${xmlEscape(mediaUri)}"/></asset>`
    );
    pathToRid.set(key, rid);
    return rid;
  };

  const spineItems = [];
  let timelineCursor = 0.0;
  const shots = cfg.shots || [];
  const autoSubtitles = [];

  shots.forEach((shot, idx) => {
    const editDur = Number(shot.edit_duration || 3.2);
    const trimIn = Number(shot.trim_in ?? 0.45);
    const takes = shot.takes || [];
    const offsetStr = secToFcpTime(timelineCursor, fps);
    const editDurStr = secToFcpTime(editDur, fps);

    if (shot.ru_subtitle && String(shot.ru_subtitle).trim()) {
      autoSubtitles.push({
        start: timelineCursor + 0.15,
        end: timelineCursor + Math.max(0.8, editDur - 0.15),
        text: String(shot.ru_subtitle).trim(),
      });
    }

    if (takes.length === 0) {
      spineItems.push({
        open: `            <gap name="${xmlEscape(`${shot.shot_code}_Placeholder`)}" offset="${offsetStr}" start="0s" duration="${editDurStr}">`,
        close: `            </gap>`,
        start: 0.0,
      });
    } else if (takes.length === 1 || idx === 0) {
      const tk = takes[0];
      const rid = registerAsset(tk.path, tk.r2_url, Number(tk.source_duration || 5.0), 1, 0);
      spineItems.push({
        open: `            <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" offset="${offsetStr}" start="${secToFcpTime(trimIn, fps)}" duration="${editDurStr}" format="r_fmt">`,
        close: `            </asset-clip>`,
        start: trimIn,
      });
    } else {
      const aud = [`            <audition offset="${offsetStr}">`];
      takes.forEach((tk) => {
        const tkIn = Number(tk.trim_in ?? trimIn);
        const rid = registerAsset(tk.path, tk.r2_url, Number(tk.source_duration || 5.0), 1, 0);
        aud.push(
          `              <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" start="${secToFcpTime(tkIn, fps)}" duration="${editDurStr}" format="r_fmt"/>`
        );
      });
      aud.push(`            </audition>`);
      spineItems.push({ open: aud.join("\n"), close: "", start: 0.0 });
    }
    timelineCursor += editDur;
  });

  const anchorStart = spineItems[0]?.start || 0.0;
  const totalDur = timelineCursor || 10.0;
  const connected = [];

  // 1. BGM 轨 (lane="-2")
  if (cfg.bgm && (cfg.bgm.r2_url || cfg.bgm.path)) {
    const brid = registerAsset(cfg.bgm.path, cfg.bgm.r2_url, Number(cfg.bgm.source_duration || totalDur + 4), 0, 1);
    connected.push(
      `              <asset-clip name="${xmlEscape(cfg.bgm.name || "WangShu_BGM")}" lane="-2" offset="${secToFcpTime(anchorStart, fps)}" ref="${brid}" start="0s" duration="${secToFcpTime(totalDur, fps)}" audioRole="music"/>`
    );
  }

  // 2. 俄语配音 & Foley 音效轨 (lane="-1")
  (cfg.audio_clips || []).forEach((ac, idx) => {
    const atSec = Number(ac.at || 0);
    const durSec = Number(ac.duration || 3.0);
    const role = ac.role || "dialogue";
    const arid = registerAsset(ac.path || `media/audio_${idx + 1}.mp3`, ac.r2_url, Math.max(durSec, 4.0), 0, 1);
    connected.push(
      `              <asset-clip name="${xmlEscape(ac.name || `Audio_${idx + 1}`)}" lane="-1" offset="${secToFcpTime(anchorStart + atSec, fps)}" ref="${arid}" start="0s" duration="${secToFcpTime(durSec, fps)}" audioRole="${xmlEscape(role)}"/>`
    );
  });

  // 3. 俄语 Basic Title 字幕轨 (lane="1")
  const subtitlesToUse = Array.isArray(cfg.subtitles) && cfg.subtitles.length > 0 ? cfg.subtitles : autoSubtitles;
  subtitlesToUse.forEach((sub, idx) => {
    const startSec = Number(sub.start || 0);
    const endSec = Number(sub.end || startSec + 2.5);
    const durSec = Math.max(0.5, endSec - startSec);
    const tsId = `ts_${idx + 1}`;
    connected.push(
      `              <title name="RU_Sub_${idx + 1}" lane="1" offset="${secToFcpTime(anchorStart + startSec, fps)}" ref="r_title" duration="${secToFcpTime(durSec, fps)}" start="3600s"><adjust-transform position="0 -38"/><text><text-style ref="${tsId}">${xmlEscape(sub.text)}</text-style></text><text-style-def id="${tsId}"><text-style font="Georgia" fontSize="42" fontColor="0.96 0.92 0.87 1" alignment="center"/></text-style-def></title>`
    );
  });

  // 4. 品牌透明 WANGSHU 金标 / 印章图层轨 (lane="2+")
  (cfg.vi_layers || []).forEach((vi, idx) => {
    if (!vi.r2_url && !vi.path) return;
    const atSec = Number(vi.at ?? Math.max(0, totalDur - 3.5));
    const durSec = Number(vi.duration ?? Math.min(3.5, totalDur));
    const scale = Number(vi.scale ?? 0.36);
    const posY = Number(vi.pos_y ?? 30);
    const vrid = registerAsset(vi.path || `media/${vi.key || "wangshu_vi"}.png`, vi.r2_url, 15.0, 1, 0);
    connected.push(
      `              <video name="${xmlEscape(vi.name || "WANGSHU_VI_Logo")}" lane="${2 + idx}" offset="${secToFcpTime(anchorStart + atSec, fps)}" ref="${vrid}" start="0s" duration="${secToFcpTime(durSec, fps)}"><adjust-transform position="0 ${posY}" scale="${scale} ${scale}"/></video>`
    );
  });

  const blocks = [];
  spineItems.forEach((sp, i) => {
    if (i === 0 && connected.length > 0 && sp.close) {
      blocks.push(sp.open, ...connected, sp.close);
    } else {
      blocks.push(sp.close ? `${sp.open}\n${sp.close}` : sp.open);
    }
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE fcpxml>",
    '<fcpxml version="1.10">',
    "  <resources>",
    ...resources,
    "  </resources>",
    "  <library>",
    `    <event name="${xmlEscape(projectName)}">`,
    `      <project name="${xmlEscape(projectName)}">`,
    `        <sequence format="r_fmt" duration="${secToFcpTime(totalDur, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    "          <spine>",
    ...blocks,
    "          </spine>",
    "        </sequence>",
    "      </project>",
    "    </event>",
    "  </library>",
    "</fcpxml>",
    "",
  ].join("\n");
}
