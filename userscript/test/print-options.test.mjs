import test from "node:test";
import assert from "node:assert/strict";
import po from "../dist/print-options.cjs";

const {
  DEFAULT_RATIO,
  paperDimensions,
  computeContentGeometry,
  validatePrintOptions,
  parsePageRange,
  printOptionsFromStorage,
  confirmPrintOptions,
} = po;

const { planVisualSlices } = (await import("../dist/visual.cjs")).default;

test("default A4 portrait content ratio is exactly 746/499", () => {
  const geo = computeContentGeometry(validatePrintOptions({}));
  assert.equal(geo.contentRatio, DEFAULT_RATIO);
});

test("A4 portrait geometry with default margins", () => {
  const geo = computeContentGeometry(validatePrintOptions({}));
  assert.equal(geo.contentLeft, 48);
  assert.equal(geo.contentTop, 48);
  assert.equal(geo.contentRight, 595 - 48);
  assert.equal(geo.contentBottom, 842 - Math.max(48, 28));
  assert.equal(geo.contentWidth, geo.contentRight - geo.contentLeft);
  assert.equal(geo.contentHeight, geo.contentBottom - geo.contentTop);
  assert.ok(geo.contentWidth >= 72);
  assert.ok(geo.contentHeight >= 72);
});

test("Letter landscape geometry", () => {
  const print = validatePrintOptions({ paper: "letter", orientation: "landscape" });
  assert.equal(print.paper, "letter");
  assert.equal(print.orientation, "landscape");
  const geo = computeContentGeometry(print);
  const { width, height } = paperDimensions("letter", "landscape");
  assert.equal(width, 792);
  assert.equal(height, 612);
  assert.equal(geo.contentWidth, width - 48 - 48);
  assert.equal(geo.contentHeight, height - Math.max(48, 28) - 48);
  assert.ok(geo.contentRatio !== DEFAULT_RATIO);
});

test("zero margins yield larger content area", () => {
  const print = validatePrintOptions({ margins: { top: 0, right: 0, bottom: 0, left: 0 } });
  const geo = computeContentGeometry(print);
  assert.equal(geo.contentLeft, 0);
  assert.equal(geo.contentTop, 0);
  assert.equal(geo.contentWidth, 595);
  assert.equal(geo.contentHeight, 842 - 28);
});

test("custom margins are preserved and validated", () => {
  const print = validatePrintOptions({ margins: { top: 24, right: 36, bottom: 48, left: 60 } });
  const geo = computeContentGeometry(print);
  assert.equal(geo.contentLeft, 60);
  assert.equal(geo.contentTop, 24);
  assert.equal(geo.contentRight, 595 - 36);
  assert.equal(geo.contentBottom, 842 - Math.max(48, 28));
});

test("margin bottom less than 28 still uses 28 for contentBottom", () => {
  const print = validatePrintOptions({ margins: { top: 10, right: 10, bottom: 10, left: 10 } });
  const geo = computeContentGeometry(print);
  assert.equal(geo.contentBottom, 842 - 28);
});

test("extreme but valid margins still produce adequate content area", () => {
  const print = validatePrintOptions({ margins: { top: 144, right: 144, bottom: 144, left: 144 } });
  const geo = computeContentGeometry(print);
  assert.ok(geo.contentWidth >= 72);
  assert.ok(geo.contentHeight >= 72);
});

test("invalid paper throws", () => {
  assert.throws(() => validatePrintOptions({ paper: "foo" }), /纸张必须是 a4 或 letter/);
});

test("invalid orientation throws", () => {
  assert.throws(() => validatePrintOptions({ orientation: "foo" }), /方向必须是 portrait 或 landscape/);
});

test("invalid margins throw", () => {
  assert.throws(() => validatePrintOptions({ margins: { top: 200, right: 200, bottom: 200, left: 200 } }), /边距必须是 0–144 pt 之间的四个数值/);
  assert.throws(() => validatePrintOptions({ margins: { top: -5, right: 48, bottom: 48, left: 48 } }), /边距必须是 0–144 pt 之间的四个数值/);
  assert.throws(() => validatePrintOptions({ margins: { top: NaN, right: 48, bottom: 48, left: 48 } }), /边距必须是 0–144 pt 之间的四个数值/);
});

test("missing fields use defaults", () => {
  const print = validatePrintOptions({ paper: "letter" });
  assert.equal(print.paper, "letter");
  assert.equal(print.orientation, "portrait");
  assert.deepEqual(print.margins, { top: 48, right: 48, bottom: 48, left: 48 });
  assert.equal(print.pageRange, "all");
});

test("page range normalizes all and empty to all", () => {
  assert.equal(validatePrintOptions({ pageRange: "" }).pageRange, "all");
  assert.equal(validatePrintOptions({ pageRange: "all" }).pageRange, "all");
  assert.equal(validatePrintOptions({ pageRange: "  ALL  " }).pageRange, "all");
});

test("page range parses single pages", () => {
  assert.equal(validatePrintOptions({ pageRange: "5" }).pageRange, "5");
  assert.equal(validatePrintOptions({ pageRange: "1,3,5" }).pageRange, "1,3,5");
});

test("page range parses and normalizes ranges", () => {
  assert.equal(validatePrintOptions({ pageRange: "1-3" }).pageRange, "1-3");
  assert.equal(validatePrintOptions({ pageRange: "1-3,5" }).pageRange, "1-3,5");
});

test("page range merges overlapping intervals", () => {
  assert.equal(validatePrintOptions({ pageRange: "1-5,3-7" }).pageRange, "1-7");
  assert.equal(validatePrintOptions({ pageRange: "1,2,3" }).pageRange, "1-3");
});

test("page range rejects invalid input", () => {
  assert.throws(() => validatePrintOptions({ pageRange: "0" }), /超出范围|无效/);
  assert.throws(() => validatePrintOptions({ pageRange: "-1" }), /超出范围|无效/);
  assert.throws(() => validatePrintOptions({ pageRange: "3-1" }), /逆序/);
  assert.throws(() => validatePrintOptions({ pageRange: "1-3,abc" }), /格式无效/);
  assert.throws(() => validatePrintOptions({ pageRange: "1..3" }), /格式无效/);
});

test("page range rejects empty segments", () => {
  assert.throws(() => validatePrintOptions({ pageRange: "1,,2" }), /空段/);
  assert.throws(() => validatePrintOptions({ pageRange: ",1" }), /空段/);
  assert.throws(() => validatePrintOptions({ pageRange: "1," }), /空段/);
  assert.throws(() => validatePrintOptions({ pageRange: "," }), /空段/);
});

test("page range rejects excessive parts", () => {
  const many = Array.from({ length: 101 }, (_, i) => String(i + 1)).join(",");
  assert.throws(() => validatePrintOptions({ pageRange: many }), /段数过多/);
});

test("page range rejects huge page numbers", () => {
  assert.throws(() => validatePrintOptions({ pageRange: "100001" }), /超出范围/);
  assert.throws(() => validatePrintOptions({ pageRange: "1-100001" }), /超出范围/);
});

test("parsePageRange returns merged intervals", () => {
  assert.deepEqual(parsePageRange("all"), []);
  assert.deepEqual(parsePageRange(""), []);
  assert.deepEqual(parsePageRange("1,3,5"), [[1, 1], [3, 3], [5, 5]]);
  assert.deepEqual(parsePageRange("1-3,5"), [[1, 3], [5, 5]]);
  assert.deepEqual(parsePageRange("1-5,3-7"), [[1, 7]]);
});

test("parsePageRange returns empty for invalid input", () => {
  assert.deepEqual(parsePageRange("0"), []);
  assert.deepEqual(parsePageRange("abc"), []);
  assert.deepEqual(parsePageRange("3-1"), []);
});

test("parsePageRange returns empty for empty segments", () => {
  assert.deepEqual(parsePageRange("1,,2"), []);
  assert.deepEqual(parsePageRange(",1"), []);
  assert.deepEqual(parsePageRange("1,"), []);
  assert.deepEqual(parsePageRange(","), []);
});

test("printOptionsFromStorage reads saved values exactly", () => {
  const storage = new Map();
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const defaults = printOptionsFromStorage(read);
  assert.equal(defaults.paper, "a4");
  assert.equal(defaults.orientation, "portrait");
  assert.deepEqual(defaults.margins, { top: 48, right: 48, bottom: 48, left: 48 });
  assert.equal(defaults.pageRange, "all");
  storage.set("printPaper", "letter");
  storage.set("printOrientation", "landscape");
  storage.set("printMargins", "none");
  storage.set("printPageRange", "1-5,10");
  const custom = printOptionsFromStorage(read);
  assert.equal(custom.paper, "letter");
  assert.equal(custom.orientation, "landscape");
  assert.deepEqual(custom.margins, { top: 0, right: 0, bottom: 0, left: 0 });
  assert.equal(custom.pageRange, "1-5,10");
});

test("printOptionsFromStorage parses comma margins", () => {
  const storage = new Map();
  storage.set("printMargins", "10,20,30,40");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const custom = printOptionsFromStorage(read);
  assert.deepEqual(custom.margins, { top: 10, right: 20, bottom: 30, left: 40 });
});

test("printOptionsFromStorage falls back to defaults on corrupted paper", () => {
  const storage = new Map();
  storage.set("printPaper", "foo");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const result = printOptionsFromStorage(read);
  assert.equal(result.paper, "a4");
  assert.equal(result.orientation, "portrait");
});

test("printOptionsFromStorage falls back to defaults on corrupted orientation", () => {
  const storage = new Map();
  storage.set("printOrientation", "foo");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const result = printOptionsFromStorage(read);
  assert.equal(result.paper, "a4");
  assert.equal(result.orientation, "portrait");
});

test("printOptionsFromStorage falls back to defaults on corrupted margins", () => {
  const storage = new Map();
  storage.set("printMargins", "10,20,30,999");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const result = printOptionsFromStorage(read);
  assert.deepEqual(result.margins, { top: 48, right: 48, bottom: 48, left: 48 });
});

test("printOptionsFromStorage falls back to defaults on corrupted page range", () => {
  const storage = new Map();
  storage.set("printPageRange", "1,,2");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const result = printOptionsFromStorage(read);
  assert.equal(result.pageRange, "all");
});

test("printOptionsFromStorage falls back when margin string has empty segment", () => {
  const storage = new Map();
  storage.set("printMargins", "10,,30,40");
  const read = (key, fallback) => storage.has(key) ? storage.get(key) : fallback;
  const result = printOptionsFromStorage(read);
  assert.deepEqual(result.margins, { top: 48, right: 48, bottom: 48, left: 48 });
});

test("confirmPrintOptions produces concise summary", () => {
  const summary = confirmPrintOptions(validatePrintOptions({}));
  assert.ok(summary.includes("A4"));
  assert.ok(summary.includes("纵向"));
  assert.ok(summary.includes("48,48,48,48"));
  assert.ok(summary.includes("all"));
});

test("planVisualSlices uses custom ratio when provided", () => {
  const defaultPlan = planVisualSlices(500, 2000, []);
  const narrowPlan = planVisualSlices(500, 2000, [], undefined, 0.5);
  const widePlan = planVisualSlices(500, 2000, [], undefined, 2.0);
  assert.ok(narrowPlan.slices[0].height < defaultPlan.slices[0].height);
  assert.ok(widePlan.slices[0].height > defaultPlan.slices[0].height);
});

test("planVisualSlices ratio defaults preserve old behavior", () => {
  const plan = planVisualSlices(400, 1000, []);
  assert.ok(Math.abs(plan.slices[0].height - 400 * DEFAULT_RATIO) < 0.0001);
});

test("Letter landscape ratio changes slice heights", () => {
  const print = validatePrintOptions({ paper: "letter", orientation: "landscape" });
  const geo = computeContentGeometry(print);
  const a4Portrait = planVisualSlices(500, 2000, []);
  const letterLandscape = planVisualSlices(500, 2000, [], undefined, geo.contentRatio);
  assert.ok(Math.abs(letterLandscape.slices[0].height - 500 * geo.contentRatio) < 0.0001);
  assert.ok(letterLandscape.slices[0].height !== a4Portrait.slices[0].height);
});
