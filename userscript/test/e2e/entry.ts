// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import {
  captureStructuredDocument,
  planStructuredSlices,
  collectStructuredLinks,
  layoutStructuredLinks,
  androidColor,
  toNativeUri,
} from "../../src/structured";
import {
  rasterizeIndependentElement,
  textNodeLines,
  visibleTextParent,
  captureVisualDocument,
  normalizeImageResource,
  linearizeHorizontalRailsForCapture,
  TRANSPARENT_PIXEL,
  MAX_VISUAL_TEXT_RUNS_PER_SLICE,
} from "../../src/visual";
import { extractDocument, imageResource, imageSource } from "../../src/extractor";
import { computeContentGeometry, validatePrintOptions } from "../../src/print-options";
import { captureVisualCompleteDocument } from "../../src/raster-capture";
import { detectCaptureRisks, buildModeRiskRecord } from "../../src/mode-policy";
import { computeContentFingerprint } from "../../src/contract-v4";
import { preparePage, revealAnimatedContent } from "../../src/readiness";

declare global {
  interface Window { __bk: Record<string, unknown> }
}
window.__bk = {
  captureStructuredDocument,
  planStructuredSlices,
  collectStructuredLinks,
  layoutStructuredLinks,
  androidColor,
  toNativeUri,
  rasterizeIndependentElement,
  textNodeLines,
  visibleTextParent,
  captureVisualDocument,
  normalizeImageResource,
  linearizeHorizontalRailsForCapture,
  TRANSPARENT_PIXEL,
  MAX_VISUAL_TEXT_RUNS_PER_SLICE,
  extractDocument,
  imageResource,
  imageSource,
  computeContentGeometry,
  validatePrintOptions,
  captureVisualCompleteDocument,
  detectCaptureRisks,
  buildModeRiskRecord,
  computeContentFingerprint,
  preparePage,
  revealAnimatedContent,
};
