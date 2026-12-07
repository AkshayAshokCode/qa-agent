#!/usr/bin/env node
// Measured layout checks for a mobile screen, from its accessibility tree.
// The mobile counterpart of src/layout-audit.js. Plain Node, no dependencies.
//
//   node mobile-layout-audit.mjs android <uiautomator.xml> --density <dpi>
//       (adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml; dpi from: adb shell wm density)
//   node mobile-layout-audit.mjs ios <describe-ui.json>
//       (axe describe-ui --udid <udid> > ui.json)
//   Add --screenshot <screen.png> (taken at the same moment) to also check for cut-off text.
//
// Prints { platform, unit, screen, issues } as JSON. Units are dp (Android) or pt (iOS).
// The trees hold each element's full text even when the screen shows "…" or loses
// lines, so cut-off text is found by reading the screenshot (Apple Vision, via
// screen-text.swift) and comparing it with the tree.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [platform, file, ...rest] = process.argv.slice(2);
if (!["android", "ios"].includes(platform) || !file) {
  console.error("Usage: mobile-layout-audit.mjs android <ui.xml> --density <dpi> | ios <describe-ui.json>");
  process.exit(2);
}
const arg = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };

const MIN_TAP = platform === "android" ? 48 : 44; // Material and Apple HIG minimums
const CLICKABLE_IOS = /^(Button|Link|Switch|Toggle|TextField|SecureTextField|SearchField|TextView|Slider|Stepper|SegmentedControl|Tab|Cell|CheckBox|PopUpButton|MenuItem|Picker|DatePicker)$/i;

// ---- Parse into one element model: { label, text, type, clickable, scrollable, rect, parent, children }

function decode(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function parseAndroid(xml, density) {
  const scale = density / 160;
  const root = { children: [], rect: null };
  const stack = [root];
  for (const m of xml.matchAll(/<node\b([^>]*?)(\/?)>|<\/node>/g)) {
    if (!m[0].startsWith("<node")) { stack.pop(); continue; }
    const a = {};
    for (const [, k, v] of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) a[k] = decode(v);
    const b = (a.bounds ?? "").match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    if (!b) continue;
    const [x1, y1, x2, y2] = b.slice(1).map(Number);
    const parent = stack[stack.length - 1];
    const el = {
      label: a["content-desc"] || "",
      text: a.text || "",
      type: (a.class ?? "").split(".").pop(),
      id: a["resource-id"] || "",
      clickable: a.clickable === "true" || a["long-clickable"] === "true" || a.checkable === "true",
      scrollable: a.scrollable === "true",
      rect: { x: x1 / scale, y: y1 / scale, w: (x2 - x1) / scale, h: (y2 - y1) / scale },
      parent: parent === root ? null : parent,
      children: [],
    };
    parent.children.push(el);
    if (!m[2]) stack.push(el);
  }
  return root.children;
}

function parseIos(json) {
  const walk = (node, parent) => {
    const f = node.frame ?? {};
    const fromString = typeof node.AXFrame === "string" ? node.AXFrame.match(/-?[\d.]+/g)?.map(Number) : null;
    const [x, y, w, h] = f.width != null ? [f.x, f.y, f.width, f.height] : fromString ?? [0, 0, 0, 0];
    const type = String(node.type ?? node.role ?? "").replace(/^AX/, "");
    const el = {
      label: node.AXLabel ?? node.title ?? "",
      text: node.AXValue != null && typeof node.AXValue !== "object" ? String(node.AXValue) : "",
      type,
      id: node.AXUniqueId ?? "",
      clickable: CLICKABLE_IOS.test(type) && node.enabled !== false,
      scrollable: /^(ScrollView|Table|CollectionView|ScrollArea)$/i.test(type),
      rect: { x, y, w, h },
      parent,
      children: [],
    };
    el.children = (node.children ?? []).map((c) => walk(c, el));
    return el;
  };
  return (Array.isArray(json) ? json : [json]).map((n) => walk(n, null));
}

const src = readFileSync(file, "utf8");
let roots;
if (platform === "android") {
  const density = Number(arg("density") ?? (src.match(/density="(\d+)"/)?.[1]));
  if (!density) { console.error("Pass --density (from: adb shell wm density)"); process.exit(2); }
  roots = parseAndroid(src, density);
} else {
  roots = parseIos(JSON.parse(src));
}

const all = [];
const flatten = (el) => { all.push(el); el.children.forEach(flatten); };
roots.forEach(flatten);
const screen = roots.reduce((s, r) => ({ w: Math.max(s.w, r.rect.x + r.rect.w), h: Math.max(s.h, r.rect.y + r.rect.h) }), { w: 0, h: 0 });

// ---- Helpers

const r1 = (n) => Math.round(n * 10) / 10;
const ancestors = (el) => { const out = []; for (let p = el.parent; p; p = p.parent) out.push(p); return out; };
const isAncestor = (a, b) => ancestors(b).includes(a);
const intersect = (a, b) => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
};
// What's actually on screen: clipped by the screen and every scrolling ancestor.
const visibleRect = (el) => [{ x: 0, y: 0, w: screen.w, h: screen.h }, ...ancestors(el).filter((p) => p.scrollable).map((p) => p.rect)]
  .reduce((r, clip) => (r ? intersect(r, clip) : null), el.rect);
const fullyVisible = (el) => { const v = visibleRect(el); return v && Math.abs(v.w - el.rect.w) < 1 && Math.abs(v.h - el.rect.h) < 1; };
// Android's visible text is `text`; iOS's name for an element is its label.
const ownText = (el) => (platform === "android" ? el.text || el.label : el.label || el.text).trim();
const anyText = (el) => ownText(el) || el.children.map(anyText).find(Boolean) || "";
const describe = (el) => {
  const name = anyText(el).slice(0, 40);
  return `${el.type || "element"}${name ? ` "${name}"` : ""}${el.id ? ` #${el.id.split("/").pop()}` : ""}`;
};
const rectOut = (r) => ({ x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) });

const issues = [];
const seen = new Set();
// Trees can list the same element twice (AXe does), so report each issue once.
const add = (type, el, detail) => {
  const key = `${type}|${describe(el)}|${JSON.stringify(rectOut(el.rect))}|${detail}`;
  if (!seen.has(key)) { seen.add(key); issues.push({ type, element: describe(el), rect: rectOut(el.rect), detail }); }
};

// System chrome the app doesn't lay out: scroll indicators.
const isScrollBar = (el) => /scroll ?bar/i.test(`${el.label} ${el.id}`) ||
  (/slider|scrollbar/i.test(el.type) && el.rect.w <= 40 && el.rect.h > 5 * el.rect.w && (el.rect.x + el.rect.w >= screen.w - 2 || el.rect.x <= 2));
// Toolbars, tab bars and navigation bars float over content that scrolls under
// them. Later elements in the tree are drawn on top, so an element that comes
// before a bar and sits mostly under it is hidden; ones after it are the bar's own.
const BAR = /tool ?bar|tab ?bar|navigation ?bar|nav ?bar|action ?bar|app ?bar/i;
const order = new Map(all.map((el, i) => [el, i]));
const isBar = (el) => BAR.test(`${el.type} ${el.id} ${el.label}`);
const bars = all.filter(isBar);
const underBar = (el) => !isBar(el) && bars.some((b) => {
  if (order.get(b) < order.get(el) || isAncestor(b, el) || isAncestor(el, b)) return false;
  const o = intersect(el.rect, b.rect);
  return o && o.w * o.h > 0.5 * el.rect.w * el.rect.h;
});
// Accessory buttons inside a text field (clear, dictate): the field takes the taps.
const inTextField = (el) => ancestors(el).some((p) => /textfield|searchfield|edittext|textview/i.test(p.type));

const shown = all.filter((el) => el.rect.w > 0 && el.rect.h > 0 && visibleRect(el) && !isScrollBar(el) && !underBar(el));
const content = shown.filter((el) => !isBar(el) && (el.clickable || (ownText(el) && !el.children.some((c) => ownText(c)))));

// ---- Checks

// Content pushed past the side of the screen (not inside something that scrolls).
for (const el of content) {
  if (ancestors(el).some((p) => p.scrollable)) continue;
  if (el.rect.x < -1 || el.rect.x + el.rect.w > screen.w + 1) {
    add("off-screen", el, `extends ${r1(Math.max(-el.rect.x, el.rect.x + el.rect.w - screen.w))} past the screen edge`);
  }
}

// Text or controls touching the screen's side edges.
for (const el of content) {
  if (!fullyVisible(el) || el.rect.w >= screen.w - 2) continue;
  const left = el.rect.x, right = screen.w - (el.rect.x + el.rect.w);
  if ((left >= 0 && left < 4) || (right >= 0 && right < 4)) {
    add("edge-crowding", el, `${r1(Math.min(left < 0 ? Infinity : left, right < 0 ? Infinity : right))} from the screen edge (expected ≥ 8–16)`);
  }
}

// Tap targets below the platform minimum. Wide controls (search fields, full-width
// rows) are easy to hit, so they're only flagged when clearly too short.
for (const el of shown.filter((e) => e.clickable && fullyVisible(e) && !inTextField(e))) {
  const wide = el.rect.w >= 2 * MIN_TAP;
  if (wide ? el.rect.h < 0.75 * MIN_TAP : el.rect.w < MIN_TAP || el.rect.h < MIN_TAP) {
    add("small-tap-target", el, `${r1(el.rect.w)}×${r1(el.rect.h)}, minimum ${MIN_TAP}×${MIN_TAP}${platform === "android" ? " dp" : " pt"}`);
  }
}

// Controls nobody can name with a screen reader.
for (const el of shown.filter((e) => e.clickable)) {
  if (!anyText(el)) add("unlabeled-control", el, "no text or accessibility label");
}

// Content overlapping other content (excluding parent/child pairs).
const overlapCandidates = content.filter(fullyVisible);
for (let i = 0; i < overlapCandidates.length; i++) {
  for (let j = i + 1; j < overlapCandidates.length; j++) {
    const a = overlapCandidates[i], b = overlapCandidates[j];
    if (isAncestor(a, b) || isAncestor(b, a)) continue;
    if (describe(a) === describe(b) && JSON.stringify(a.rect) === JSON.stringify(b.rect)) continue; // the same element listed twice
    const o = intersect(a.rect, b.rect);
    if (!o) continue;
    const smaller = Math.min(a.rect.w * a.rect.h, b.rect.w * b.rect.h);
    if (o.w * o.h > 0.1 * smaller && o.w > 2 && o.h > 2) {
      add("overlap", a, `overlaps ${describe(b)} by ${r1(o.w)}×${r1(o.h)}`);
    }
  }
}

// Spacing and alignment within groups of siblings stacked vertically or in a row.
for (const parent of shown) {
  const kids = parent.children.filter((c) => c.rect.w > 0 && c.rect.h > 0 && fullyVisible(c));
  if (kids.length < 3) continue;
  for (const axis of ["vertical", "horizontal"]) {
    const [pos, size, cross, crossSize] = axis === "vertical" ? ["y", "h", "x", "w"] : ["x", "w", "y", "h"];
    const sorted = [...kids].sort((a, b) => a.rect[pos] - b.rect[pos]);
    const stacked = sorted.every((k, i) => i === 0 || k.rect[pos] >= sorted[i - 1].rect[pos] + sorted[i - 1].rect[size] - 1);
    if (!stacked) continue;
    const gaps = sorted.slice(1).map((k, i) => k.rect[pos] - (sorted[i].rect[pos] + sorted[i].rect[size]));
    const similar = sorted.every((k) => Math.abs(k.rect[size] - sorted[0].rect[size]) < 2);
    if (similar && Math.max(...gaps) - Math.min(...gaps) > 4) {
      add("uneven-spacing", parent, `${axis} gaps between ${kids.length} similar items: ${gaps.map(r1).join(", ")}`);
    }
    // Best-fitting alignment axis (start, center or end), then flag near-misses of 1–6.
    const edges = {
      start: sorted.map((k) => k.rect[cross]),
      center: sorted.map((k) => k.rect[cross] + k.rect[crossSize] / 2),
      end: sorted.map((k) => k.rect[cross] + k.rect[crossSize]),
    };
    const mode = (vals) => { const c = new Map(); for (const v of vals) c.set(Math.round(v), (c.get(Math.round(v)) ?? 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0]; };
    const [best, [line, count]] = Object.entries(edges).map(([k, v]) => [k, mode(v)]).sort((a, b) => b[1][1] - a[1][1])[0];
    if (count < 2) continue;
    edges[best].forEach((v, i) => {
      const off = Math.abs(v - line);
      if (off >= 1 && off <= 6) add("misaligned", sorted[i], `${best} edge is ${r1(off)} off from its ${count} siblings`);
    });
  }
}

// Cut-off text: compare what the screenshot shows inside each text element with
// the element's full text from the tree.
const notes = [];
const shot = arg("screenshot");
if (shot) {
  const ocr = readScreenText(shot);
  if (ocr) {
    const px = ocr.width / screen.w; // screenshot pixels per dp/pt
    const letters = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    let checked = 0;
    for (const el of content) {
      const full = ownText(el);
      if (letters(full).length < 12) continue; // short labels: too little to compare reliably
      if (!fullyVisible(el)) continue; // partly scrolled out of view isn't cut-off text
      const box = { x: el.rect.x * px - 2 * px, y: el.rect.y * px - 2 * px, w: (el.rect.w + 4) * px, h: (el.rect.h + 4) * px };
      const inside = ocr.lines.filter((l) => {
        const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
        return cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h;
      }).sort((a, b) => a.y - b.y || a.x - b.x);
      if (!inside.length) continue;
      const shown = inside.map((l) => l.text).join(" ").trim();
      const [f, v] = [letters(full), letters(shown)];
      // Only compare when the screen shows the same text (custom accessibility labels differ).
      if (v.length < 4 || !f.startsWith(v.slice(0, Math.min(6, v.length)))) continue;
      checked++;
      const ellipsis = /(…|\.\.\.)$/.test(shown) && !/(…|\.\.\.)$/.test(full);
      if (ellipsis) add("text-truncated", el, `Screen shows "${shown.slice(-60)}" but the full text is "${full.slice(0, 120)}"`);
      else if (v.length < f.length * 0.85) add("text-cut-off", el, `Screen shows ${v.length} of ${f.length} letters ("${shown.slice(0, 60)}"); the rest of "${full.slice(0, 120)}" is hidden`);
    }
    notes.push(`Cut-off text: compared ${checked} text element(s) with the screenshot.`);
  }
} else {
  notes.push("Cut-off text not checked: pass --screenshot <png> taken at the same moment.");
}

console.log(JSON.stringify({ platform, unit: platform === "android" ? "dp" : "pt", screen: rectOut({ x: 0, y: 0, ...screen }), issues, notes }, null, 2));

// Text recognition with Apple Vision. The Swift script is compiled once and
// cached, because running it as a script compiles it every time (~40 s).
function readScreenText(png) {
  const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "screen-text.swift");
  const bin = path.join(process.env.QA_HOME ?? path.join(os.homedir(), ".qa-agent"), "bin", "screen-text");
  try {
    if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(source).mtimeMs) {
      mkdirSync(path.dirname(bin), { recursive: true });
      execFileSync("xcrun", ["swiftc", "-O", source, "-o", bin], { stdio: "pipe" });
    }
    return JSON.parse(execFileSync(bin, [png], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  } catch (e) {
    notes.push(`Cut-off text not checked: text recognition needs macOS with Xcode or the Command Line Tools (${String(e.message ?? e).split("\n")[0].slice(0, 120)}). Check for cut-off text in the visual review.`);
    return null;
  }
}
