// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { buildDefaultEnvelope } from "./contract-v4";
import type { ModeRiskRecord, SelectedMode, SnapshotEnvelope } from "./contract-v4";

export { buildDefaultEnvelope };
export type { ModeRiskRecord, SelectedMode, SnapshotEnvelope };

export interface RiskAssessment {
  features: string[];
  risky: boolean;
  reasons: Record<string, string>;
  promptText: string;
  semanticLimitations: string[];
  wideGamutDetected: boolean;
}

export const FEATURE_LABELS: Record<string, string> = {
  "cross-origin-iframe": "跨域 iframe（页面脚本受同源策略隔离，语义模式读不到内部文字与控件）",
  "same-origin-iframe": "同源 iframe（结构化模式默认只记录区域与账本，不展开跨文档语义流）",
  "embedded-object": "嵌入对象 `<object>` / `<embed>`（无法拆成独立 DOM 文本）",
  "closed-shadow-suspected": "疑似封闭 Shadow DOM 自定义组件（内部结构对脚本不可见）",
  "canvas-present": "Canvas / WebGL 画布（画面由像素或 GPU 着色器绘制，内部文字不在 DOM 文本节点中）",
  "tainted-canvas": "被跨源图像污染的 Canvas（像素读取被浏览器安全策略拒绝）",
  "cross-origin-media": "跨源或无封面媒体（视频当前帧/跨源画面在克隆中可能空白或黑块）",
  "external-svg-use": "跨源外部 SVG `<use>` 引用（图标引用跨域加载）",
  "paint-worklet-or-blend": "Paint Worklet / 混合模式 / backdrop-filter 复杂绘制（超出 PDF 基础图形白名单）",
  "wide-gamut-color": "广色域颜色（display-p3 / rec2020，默认 sRGB 参照会发生色域映射或裁剪，标记 L2）",
};

export const FEATURE_LIMIT_CODES: Record<string, string[]> = {
  "cross-origin-iframe": ["OPAQUE_REGION"],
  "same-origin-iframe": ["OPAQUE_REGION"],
  "embedded-object": ["OPAQUE_REGION"],
  "closed-shadow-suspected": ["OPAQUE_REGION"],
  "canvas-present": ["OPAQUE_REGION", "FALLBACK_BLANK_REJECTED"],
  "tainted-canvas": ["FALLBACK_BLANK_REJECTED", "OPAQUE_REGION"],
  "cross-origin-media": ["OPAQUE_REGION"],
  "external-svg-use": ["OPAQUE_REGION"],
  "paint-worklet-or-blend": ["BLEND_RASTERIZED"],
  "wide-gamut-color": ["WIDE_GAMUT_L2"],
};

function safeRectVisible(el: Element, view: Window): boolean {
  try {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const s = view.getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  } catch {
    return false;
  }
}

/**
 * Read-only risk detection. NEVER calls getContext('2d') or getContext('webgl') on page canvases
 * (doing so would permanently lock a WebGL canvas to a 2D context or vice versa). Bounded scan.
 */
export function detectCaptureRisks(document: Document): RiskAssessment {
  const features = new Set<string>();
  const view = document.defaultView || (typeof window !== "undefined" ? window : null);
  const base = document.baseURI || document.location?.href || "https://localhost/";

  const frames = Array.from(document.querySelectorAll("iframe"));
  for (let i = 0; i < Math.min(frames.length, 64); i++) {
    const frame = frames[i] as HTMLIFrameElement;
    if (!view || !safeRectVisible(frame, view)) continue;
    const src = (frame.getAttribute("src") || "").trim();
    let crossOrigin = true;
    try {
      const u = new URL(src || base, base);
      crossOrigin = u.origin !== new URL(base).origin;
      if (!crossOrigin) {
        try { const _ = frame.contentDocument; if (!_ || frame.contentDocument !== _) { /* access ok */ } }
        catch { crossOrigin = true; }
      }
    } catch { crossOrigin = true; }
    features.add(crossOrigin ? "cross-origin-iframe" : "same-origin-iframe");
  }

  let objectCount = 0;
  for (const el of Array.from(document.querySelectorAll("object, embed"))) {
    if (objectCount++ >= 32) break;
    if (!view || safeRectVisible(el, view)) features.add("embedded-object");
  }

  let canvasCount = 0;
  let probedCanvases = 0;
  for (const canvas of Array.from(document.querySelectorAll("canvas"))) {
    if (canvasCount++ >= 64) break;
    if (view && !safeRectVisible(canvas, view)) continue;
    features.add("canvas-present");
    if (probedCanvases++ >= 16) continue;
    if (canvas.width <= 0 || canvas.height <= 0) continue;
    try {
      // Comment #4: never encode the full page canvas via its own toDataURL(). Draw a 1x1 sample
      // onto a tiny clean probe canvas; a tainted source taints the destination, so only the 1x1
      // probe encoding throws SecurityError. Page canvases are never passed to getContext().
      const probe = document.createElement("canvas");
      probe.width = 2;
      probe.height = 2;
      try {
        const pctx = typeof probe.getContext === "function" ? probe.getContext("2d") : null;
        if (!pctx || typeof pctx.drawImage !== "function" || typeof probe.toDataURL !== "function") continue;
        pctx.drawImage(canvas, 0, 0, 1, 1);
        probe.toDataURL();
      } finally {
        probe.width = 1;
        probe.height = 1;
      }
    } catch {
      features.add("tainted-canvas");
    }
  }

  let closedSuspects = 0;
  let mediaScanned = 0;
  let blendScanned = 0;
  const allElements = Array.from(document.querySelectorAll("*"));
  for (let i = 0; i < Math.min(allElements.length, 3000); i++) {
    const el = allElements[i];
    const tag = el.tagName;
    if (tag.includes("-") && !(el as HTMLElement).shadowRoot && el.childElementCount === 0 &&
      !(el.textContent || "").trim() && closedSuspects < 64 && (!view || safeRectVisible(el, view))) {
      closedSuspects++;
      features.add("closed-shadow-suspected");
    }
    if ((tag === "VIDEO" || tag === "AUDIO") && mediaScanned < 32) {
      mediaScanned++;
      if (view && safeRectVisible(el, view)) {
        try {
          const src = (el as HTMLMediaElement).currentSrc || el.getAttribute("src") || "";
          const video = el as HTMLVideoElement;
          if (!src || (video.readyState !== undefined && video.readyState < 2) || (src && new URL(src, base).origin !== new URL(base).origin)) {
            features.add("cross-origin-media");
          }
        } catch { features.add("cross-origin-media"); }
      }
    }
    if (blendScanned < 600) {
      blendScanned++;
      try {
        const inline = (el as HTMLElement).style;
        const blend = inline && inline.mixBlendMode ? inline.mixBlendMode : (view ? view.getComputedStyle(el).mixBlendMode : "normal");
        const filter = inline && inline.backdropFilter ? inline.backdropFilter : (view ? view.getComputedStyle(el).backdropFilter : "none");
        if ((blend && blend !== "normal") || (filter && filter !== "none") || (inline && /paint\(/.test(inline.cssText))) {
          features.add("paint-worklet-or-blend");
        }
      } catch { /* style unavailable */ }
    }
  }

  for (const use of Array.from(document.querySelectorAll("use")).slice(0, 64)) {
    const href = use.getAttribute("href") || use.getAttribute("xlink:href") || "";
    if (!href || !href.startsWith("#")) {
      try {
        if (new URL(href || base, base).origin !== new URL(base).origin) features.add("external-svg-use");
      } catch { features.add("external-svg-use"); }
    }
  }

  let wideGamut = false;
  try {
    const inlineWide = Array.from(document.querySelectorAll("[style]")).slice(0, 2000)
      .some(el => /display-p3|rec2020/i.test((el as HTMLElement).getAttribute("style") || ""));
    wideGamut = inlineWide;
    if (!wideGamut) {
      for (const sheet of Array.from(document.styleSheets || []).slice(0, 30)) {
        try {
          const rules = sheet.cssRules;
          const sample = rules ? Array.from(rules).slice(0, 300).map(r => r.cssText).join("\n") : "";
          if (/display-p3|rec2020|@color-profile/i.test(sample)) { wideGamut = true; break; }
        } catch { /* cross-origin stylesheet unreadable */ }
      }
    }
  } catch { /* non-DOM harness */ }
  if (wideGamut) features.add("wide-gamut-color");

  const orderedFeatures = Array.from(features).sort();
  const risky = orderedFeatures.length > 0;
  const reasons: Record<string, string> = {};
  const semanticLimitations: string[] = [];
  for (const f of orderedFeatures) {
    reasons[f] = FEATURE_LABELS[f] || f;
    const codes = FEATURE_LIMIT_CODES[f] || [];
    for (const code of codes) if (!semanticLimitations.includes(code)) semanticLimitations.push(code);
  }

  const promptText = [
    risky
      ? `本页检测到 ${orderedFeatures.length} 类需要视觉保真或受信任栅格面的内容特征，请选择生成模式（不会自动替你切换）：`
      : "未检测到必须视觉保真的风险特征。",
    "",
    "命中的特征：",
    ...orderedFeatures.map(f => `- ${reasons[f] || f}`),
    "",
    "两种模式的效果与代价：",
    "1) 语义模式（structured）：文字可选可搜、链接可点、标题生成 PDF 书签、支持部分表单域，PDF 体积小。",
    "   局限：跨域 iframe、封闭 Shadow DOM、Canvas/WebGL 内部像素与文字、复杂 blend/worklet 绘制可能缺失或需局部降级；",
    "   不承诺与原网页像素一致（只承诺文本/链接/排版几何与 losses 账本）。若你选语义模式，所有限制会显式列出并写入 losses 账本。",
    "2) 视觉完备模式（visual-complete）：通过受信任栅格捕获面（如 Chrome 调试协议截图或扩展截图）截取浏览器合成后的像素，",
    "   外观最接近原网页并叠加可搜索文字层；代价是 PDF 体积更大、依赖受信任截图入口（纯油猴入口没有受信任面时会明确提示不可用，不会拿克隆冒充）。",
    wideGamut ? "另：页面含广色域颜色，默认统一按 sRGB 输出并记 L2 账本（广色域 ICC 捕获需真机+阅读器验证后才开放）。" : "",
  ].filter(Boolean).join("\n");

  return { features: orderedFeatures, risky, reasons, promptText, semanticLimitations, wideGamutDetected: wideGamut };
}

export function buildModeRiskRecord(
  assessment: Pick<RiskAssessment, "features" | "risky">,
  chosenMode: SelectedMode,
  promptShown: boolean,
  choiceSource: ModeRiskRecord["choiceSource"],
  limitationsPresented: boolean,
): ModeRiskRecord {
  const limitCodes: string[] = [];
  if (chosenMode === "semantic") {
    for (const f of assessment.features) {
      for (const code of FEATURE_LIMIT_CODES[f] || []) {
        if (!limitCodes.includes(code) && limitCodes.length < 50) limitCodes.push(code);
      }
    }
  }
  return {
    riskFeatures: assessment.risky ? assessment.features.slice() : [],
    promptShown: Boolean(promptShown),
    selectedMode: chosenMode,
    choiceSource,
    limitationsPresented: chosenMode === "semantic" && assessment.risky ? Boolean(limitationsPresented) : false,
    semanticLimitCodes: chosenMode === "semantic" ? limitCodes : [],
  };
}
