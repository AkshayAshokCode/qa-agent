#!/usr/bin/env node
// Measured layout checks for a mobile screen, from its accessibility tree.
// The mobile counterpart of layout-audit.js. Plain Node, no dependencies.
//
//   node mobile-layout-audit.mjs android <uiautomator.xml> --density <dpi>
//       (adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml; dpi from: adb shell wm density)
//   node mobile-layout-audit.mjs ios <describe-ui.json>
//       (axe describe-ui --udid <udid> > ui.json)
//   Add --screenshot <screen.png> (taken at the same moment) to also check for cut-off text.
//
// Prints { platform, unit, screen, issues, review, notes, warnings } as JSON. Units are dp (Android) or pt (iOS).
//   issues    measured facts: each one is a bug unless the screenshot shows it's intended
//   review    may be fine (a bar floating over a list, a control cut by the edge of a list): look at the screenshot
//   warnings  the check itself didn't work (a blank screenshot, a web page missing from the tree): fix that and run it again, this isn't a clean result
// The trees hold each element's full text even when the screen shows "…" or loses
// lines, so cut-off text is found by reading the screenshot (Apple Vision, via
// screen-text.swift) and comparing it with the tree.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flatten, linesNotInTree, ownText as textOf, parseAndroid, parseIos } from "./mobile-tree.mjs";
import { looksBlank } from "./png.mjs";

const [platform, file, ...rest] = process.argv.slice(2);
if (!["android", "ios"].includes(platform) || !file) {
  console.error("Usage: mobile-layout-audit.mjs android <ui.xml> --density <dpi> | ios <describe-ui.json>");
  process.exit(2);
}
const arg = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };

const MIN_TAP = platform === "android" ? 48 : 44; // Material and Apple HIG minimums

const src = readFileSync(file, "utf8");
let roots;
if (platform === "android") {
  const density = Number(arg("density") ?? (src.match(/density="(\d+)"/)?.[1]));
  if (!density) { console.error("Pass --density (from: adb shell wm density)"); process.exit(2); }
  roots = parseAndroid(src, density);
} else {
  roots = parseIos(JSON.parse(src));
}

const all = flatten(roots);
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
const ownText = (el) => textOf(platform, el);
const anyText = (el) => ownText(el) || el.children.map(anyText).find(Boolean) || "";
const describe = (el) => {
  const name = anyText(el).slice(0, 40);
  return `${el.type || "element"}${name ? ` "${name}"` : ""}${el.id ? ` #${el.id.split("/").pop()}` : ""}`;
};
const rectOut = (r) => ({ x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) });

const issues = [], review = [], notes = [], warnings = [];
const seen = new Set();
// Trees can list the same element twice (AXe does), so report each issue once.
const add = (type, el, detail, list = issues) => {
  const key = `${type}|${describe(el)}|${JSON.stringify(rectOut(el.rect))}|${detail}`;
  if (!seen.has(key)) { seen.add(key); list.push({ type, element: describe(el), rect: rectOut(el.rect), detail }); }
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
const inTextField = (el) => ancestors(el).some((p) => /textfield|searchfield|edittext|textview|textarea/i.test(p.type));

const area = (r) => r.w * r.h;
const contains = (a, b) => { const o = intersect(a.rect, b.rect); return !!o && area(o) >= 0.9 * area(b.rect) && area(a.rect) >= area(b.rect); };

// The dimmed layer behind a dialog or sheet: a control covering most of the screen.
// Everything drawn before it is behind it, so the user can't see or reach it.
const backdrops = all.filter((el) => el.clickable && !el.scrollable && el.rect.w >= 0.95 * screen.w && el.rect.h >= 0.5 * screen.h);
const behindDialog = (el) => backdrops.some((b) => {
  if (order.get(b) <= order.get(el) || isAncestor(el, b)) return false;
  const o = intersect(el.rect, b.rect);
  return o && area(o) > 0.5 * area(el.rect);
});

// The iOS on-screen keyboard is in the tree, but it's the system's, and so is whatever it covers.
const keyboardTop = (() => {
  if (platform !== "ios" || !all.some((el) => /^(shift|delete|space|return|dictation|more)$/i.test(el.id))) return Infinity;
  const keys = all.filter((el) => /^button$|^key$/i.test(el.type) && el.label.length === 1 && el.rect.y > screen.h * 0.4 && el.rect.w < screen.w / 2.5);
  if (keys.length < 10) return Infinity;
  const top = Math.min(...keys.map((k) => k.rect.y));
  return Math.min(top, ...all.filter((el) => /typing predictions/i.test(el.label)).map((el) => el.rect.y));
})();
const inKeyboard = (el) => el.rect.y >= keyboardTop - 1;

const onScreen = all.filter((el) => el.rect.w > 0 && el.rect.h > 0 && visibleRect(el) && !isScrollBar(el) && !underBar(el));
const shown = onScreen.filter((el) => !behindDialog(el) && !inKeyboard(el));
if (keyboardTop < Infinity) notes.push("The on-screen keyboard is open: its keys and what's behind it were skipped.");
if (onScreen.some(behindDialog)) notes.push("A dialog or sheet is open: what's behind it was skipped.");
const content = shown.filter((el) => !isBar(el) && (el.clickable || (ownText(el) && !el.children.some((c) => ownText(c)))));

// ---- Checks

// Content pushed past the side of the screen (not inside something that scrolls).
for (const el of content) {
  if (ancestors(el).some((p) => p.scrollable)) continue;
  if (el.rect.x < -1 || el.rect.x + el.rect.w > screen.w + 1) {
    add("off-screen", el, `extends ${r1(Math.max(-el.rect.x, el.rect.x + el.rect.w - screen.w))} past the screen edge`);
  }
}

// Items that together fill the whole width, side by side (a tab bar, a segmented
// row): touching the edges is how they're meant to look.
const fillsRow = (el) => {
  const row = shown.filter((e) => e.clickable && Math.abs(e.rect.y - el.rect.y) < 1 && Math.abs(e.rect.h - el.rect.h) < 1).sort((p, q) => p.rect.x - q.rect.x);
  return row.length > 1 && row[0].rect.x < 1 && row.at(-1).rect.x + row.at(-1).rect.w > screen.w - 1 &&
    row.every((e, i) => i === 0 || Math.abs(e.rect.x - (row[i - 1].rect.x + row[i - 1].rect.w)) < 2);
};

// Some toolkits (Compose) report only the visible part of an item scrolled half
// away, so it looks like a tiny control. Signs: it touches the edge of what scrolls,
// it ends a row of alike items at the side of the screen, or it's the first or last
// of a column of alike items and shorter than them.
const cutByScroll = (el) => {
  const touches = (r) => ["x", "y"].some((p) => { const d = p === "x" ? "w" : "h"; return Math.abs(el.rect[p] - r[p]) < 1 || Math.abs(el.rect[p] + el.rect[d] - r[p] - r[d]) < 1; });
  const scroller = ancestors(el).find((p) => p.scrollable);
  if (scroller && el.rect.w < scroller.rect.w - 2 && touches(scroller.rect)) return true;
  if (scroller && (Math.abs(el.rect.y - scroller.rect.y) < 1 || Math.abs(el.rect.y + el.rect.h - scroller.rect.y - scroller.rect.h) < 1)) return true;
  const alike = (p, d) => shown.filter((e) => e.clickable && e.type === el.type && Math.abs(e.rect[p] - el.rect[p]) < 1 && Math.abs(e.rect[d] - el.rect[d]) < 1);
  // A row of chips running off one side of the screen.
  const row = alike("y", "h");
  const atSide = el.rect.x < 1 || el.rect.x + el.rect.w > screen.w - 1;
  if (atSide && row.length >= 3 && row.every((e) => e.rect.w >= el.rect.w || e.rect.x < 1 || e.rect.x + e.rect.w > screen.w - 1)) return true;
  const column = alike("x", "w"), ys = column.map((e) => e.rect.y);
  return (el.rect.y === Math.min(...ys) || el.rect.y === Math.max(...ys)) && column.filter((e) => e.rect.h > el.rect.h + 1).length >= 2;
};

// Text or controls touching the screen's side edges.
for (const el of content) {
  if (!fullyVisible(el) || el.rect.w >= screen.w - 2 || fillsRow(el) || cutByScroll(el)) continue;
  const left = el.rect.x, right = screen.w - (el.rect.x + el.rect.w);
  if ((left >= 0 && left < 4) || (right >= 0 && right < 4)) {
    add("edge-crowding", el, `${r1(Math.min(left < 0 ? Infinity : left, right < 0 ? Infinity : right))} from the screen edge (expected ≥ 8–16)`);
  }
}

// Tap targets below the platform minimum. Wide controls (search fields, full-width
// rows) are easy to hit, so they're only flagged when clearly too short.
for (const el of shown.filter((e) => e.clickable && e.enabled && fullyVisible(e) && !inTextField(e) && !cutByScroll(e))) {
  const wide = el.rect.w >= 2 * MIN_TAP;
  if (wide ? el.rect.h < 0.75 * MIN_TAP : el.rect.w < MIN_TAP || el.rect.h < MIN_TAP) {
    add("small-tap-target", el, `${r1(el.rect.w)}×${r1(el.rect.h)}, minimum ${MIN_TAP}×${MIN_TAP}${platform === "android" ? " dp" : " pt"}`);
  }
}

// Controls nobody can name with a screen reader: no name, or only a symbol such as
// "‹" or "⋯". Emoji have spoken names, and "." or "," is a key on a number pad.
const names = (el) => [el.label, el.text, ...el.children.map(names)].filter(Boolean).join(" ").trim();
const symbols = new Map(); // one issue per symbol, however many buttons use it
for (const el of shown.filter((e) => e.clickable && e.enabled && !cutByScroll(e))) {
  const name = names(el);
  if (!name) add("unlabeled-control", el, backdrops.includes(el) ? "no text or accessibility label (the layer behind a dialog: hide it from screen readers or name it, e.g. \"Close\")" : "no text or accessibility label");
  else if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(name) && !/^[.,#*]$/.test(name)) {
    symbols.set(name, [...(symbols.get(name) ?? []), el]);
  }
}
for (const [name, els] of symbols) {
  add("symbol-only-label", els[0], `${els.length > 1 ? `${els.length} controls whose` : "its"} only name is "${name}", which doesn't tell a screen reader user what it does; add a label (e.g. "Back", "Increase weight")`);
}

// A wide button cut by the bottom of the screen's content area. A list row there is
// normal; a main button there means the user has to scroll to find it. (Only where
// the tree reports the part that's cut off: Android Compose reports just the visible part.)
const cut = shown.filter((e) => e.clickable && e.enabled && e.rect.w >= 0.6 * screen.w).flatMap((el) => {
  const bottom = Math.min(screen.h, ...ancestors(el).filter((p) => p.rect.h > 0).map((p) => p.rect.y + p.rect.h));
  const visible = bottom - el.rect.y;
  return bottom >= 0.85 * screen.h && visible > 0 && visible < 0.75 * el.rect.h ? [{ el, visible }] : [];
}).at(-1);
if (cut) add("cut-by-bottom-edge", cut.el, `only ${r1(cut.visible)} of its ${r1(cut.el.rect.h)} height is visible; a bug if it's the screen's main action`, review);

// Content overlapping other content (excluding parent/child pairs). Overlaps that
// share an element are one problem (a bar over a keypad), so they're reported once.
const partOf = (text, box) => !text.clickable && box.clickable && contains(box, text) && ownText(box).includes(ownText(text));
// iOS trees don't say what scrolls. A row of controls near the top or bottom of the
// screen is most likely a bar that content scrolls under, unless a dialog is open.
const inBar = (el) => (el.rect.y + el.rect.h < 0.15 * screen.h || el.rect.y > 0.7 * screen.h) &&
  shown.filter((e) => e.clickable && Math.abs(e.rect.y + e.rect.h / 2 - el.rect.y - el.rect.h / 2) < 30 && e.rect.w < 0.5 * screen.w).length > 1;
const overlapCandidates = content.filter((el) => fullyVisible(el) && !backdrops.includes(el));
const pairs = [];
for (let i = 0; i < overlapCandidates.length; i++) {
  for (let j = i + 1; j < overlapCandidates.length; j++) {
    const a = overlapCandidates[i], b = overlapCandidates[j]; // b is drawn after a
    if (isAncestor(a, b) || isAncestor(b, a)) continue;
    if (describe(a) === describe(b) && JSON.stringify(a.rect) === JSON.stringify(b.rect)) continue; // the same element listed twice
    // iOS trees can be flat: a button's own text, or a button inside a row, is listed
    // beside it instead of under it. Drawn after it and fully inside it means part of it.
    // Android (Compose) does it only for text that repeats the control's own name.
    if (partOf(a, b) || partOf(b, a) || platform === "ios" && contains(a, b)) continue;
    const o = intersect(a.rect, b.rect);
    if (!o) continue;
    if (area(o) > 0.1 * Math.min(area(a.rect), area(b.rect)) && o.w > 3 && o.h > 3) {
      // Something fixed over content that scrolls: the user can scroll it clear.
      const floating = platform === "android" ? ancestors(a).some((p) => p.scrollable && !isAncestor(p, b)) : !backdrops.length && (inBar(a) || inBar(b));
      pairs.push({ a, b, o, floating });
    }
  }
}
for (const floating of [false, true]) {
  const groups = [];
  for (const p of pairs.filter((q) => q.floating === floating)) {
    const near = groups.filter((g) => g.els.has(p.a) || g.els.has(p.b));
    const g = { els: new Set([p.a, p.b, ...near.flatMap((n) => [...n.els])]), pairs: [...near.flatMap((n) => n.pairs), p] };
    for (const n of near) groups.splice(groups.indexOf(n), 1);
    groups.push(g);
  }
  for (const g of groups) {
    // Name the pair with the most to lose: two controls first, then the biggest overlap.
    const [top] = [...g.pairs].sort((p, q) => (q.a.clickable + q.b.clickable) - (p.a.clickable + p.b.clickable) || area(q.o) - area(p.o));
    const more = g.pairs.length > 1 ? ` (and ${g.pairs.length - 1} more overlap${g.pairs.length > 2 ? "s" : ""} in the same place)` : "";
    add(floating ? "floats-over-content" : "overlap", top.a, `overlaps ${describe(top.b)} by ${r1(top.o.w)}×${r1(top.o.h)}${more}`, floating ? review : issues);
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
const shot = arg("screenshot");
const BLANK = "The screenshot is blank although the screen tree has text, so cut-off text was NOT checked. Take it again another way (Android emulator: adb emu screenrecord screenshot <folder>), then rerun.";
if (shot && looksBlank(shot) && content.some(ownText)) {
  warnings.push(BLANK);
} else if (shot) {
  const ocr = readScreenText(shot);
  // An open dialog can hide up to three quarters of the lines on a normal screen
  // (0.73 at most on 377 saved ones); with a web page missing it was over 0.9.
  const gap = ocr && linesNotInTree(platform, roots, ocr);
  if (gap && gap.missing >= 5 && gap.missing >= 0.8 * gap.total) {
    warnings.push(`${gap.missing} of the ${gap.total} lines of text on the screenshot aren't in the screen tree, so most of this screen was NOT checked. ${platform === "ios" ? "iOS leaves web pages (Safari, web views) out of the tree: see \"Web pages\" in mobile.md. If this isn't one, take" : "Take"} the tree and the screenshot again at the same moment, then rerun.`);
  }
  if (ocr && !ocr.lines.length && content.filter((el) => ownText(el).length > 3).length >= 3) {
    warnings.push("No text could be read on the screenshot although the screen tree has text, so cut-off text was NOT checked. Look at the screenshot, then rerun.");
  } else if (ocr) {
    const px = ocr.width / screen.w; // screenshot pixels per dp/pt
    const letters = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    let checked = 0;
    // One word or number broken over two lines ("102." / "5"). Checked on every leaf
    // text, however short, because it's usually a value squeezed between two buttons.
    for (const el of shown) {
      const full = ownText(el);
      if (el.children.some((c) => ownText(c)) || /\s/.test(full) || letters(full).length < 2 || full.length > 30 || !fullyVisible(el)) continue;
      const inside = ocr.lines.filter((l) => {
        const cx = (l.x + l.w / 2) / px, cy = (l.y + l.h / 2) / px;
        return cx >= el.rect.x - 2 && cx <= el.rect.x + el.rect.w + 2 && cy >= el.rect.y - 2 && cy <= el.rect.y + el.rect.h + 2;
      }).sort((a, b) => a.y - b.y || a.x - b.x);
      if (!inside.length) continue;
      const first = inside[0], v = letters(inside.map((l) => l.text).join(""));
      const lines = inside.filter((l, i) => i === 0 || l.y > inside[i - 1].y + inside[i - 1].h * 0.6).length;
      // The last line can be one character, which text recognition may miss: then the
      // first line is only the start of the text and the element is two lines tall.
      const startOnly = v.length < letters(full).length && letters(full).startsWith(v) && el.rect.h * px > 2 * first.h && first.y + first.h / 2 < (el.rect.y + el.rect.h / 2) * px;
      if ((lines > 1 && v === letters(full)) || (lines === 1 && v && startOnly)) {
        add("word-split", el, `"${full}" is broken over two lines (the first shows "${first.text}")`);
      }
    }
    for (const el of content) {
      const full = ownText(el);
      if (letters(full).length < 12) continue; // short labels: too little to compare reliably
      if (!fullyVisible(el) || cutByScroll(el)) continue; // partly scrolled out of view isn't cut-off text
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

console.log(JSON.stringify({ platform, unit: platform === "android" ? "dp" : "pt", screen: rectOut({ x: 0, y: 0, ...screen }), issues, review, notes, warnings }, null, 2));

if (warnings.length) console.error(`WARNING: ${warnings.join(" ")}`);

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
