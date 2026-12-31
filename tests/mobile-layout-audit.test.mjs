// Measures the mobile layout audit itself: made-up screens with planted bugs it must
// find, and normal screens it must stay quiet on. Run with: npm test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { linesNotInTree, parseIos } from "../skills/test-feature/scripts/mobile-tree.mjs";

const script = path.resolve(import.meta.dirname, "../skills/test-feature/scripts/mobile-layout-audit.mjs");
const dir = mkdtempSync(path.join(os.tmpdir(), "qa-audit-"));

function audit(platform, content, ...args) {
  const file = path.join(dir, platform === "ios" ? "ui.json" : "ui.xml");
  writeFileSync(file, content);
  const r = spawnSync("node", [script, platform, file, ...(platform === "android" ? ["--density", "160"] : []), ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const types = (list) => list.map((i) => i.type).sort();

// Android: density 160, so 1 px = 1 dp. Screen 400×800.
const node = (cls, [x, y, w, h], attrs = "", kids = "") => `<node class="android.${cls}" bounds="[${x},${y}][${x + w},${y + h}]" ${attrs}>${kids}</node>`;
const button = (text, box, extra = "") => node("View", box, `clickable="true" ${extra}`, node("TextView", [box[0] + 10, box[1] + 10, Math.min(30, box[2] - 10), 20], `text="${text}"`));
const android = (...kids) => `<hierarchy rotation="0">${node("FrameLayout", [0, 0, 400, 800], "", kids.join(""))}</hierarchy>`;

// iOS: a flat tree, the way Compose Multiplatform reports it. Screen 400×800.
const el = (type, AXLabel, [x, y, width, height], extra = {}) => ({ type, AXLabel, AXValue: null, enabled: true, frame: { x, y, width, height }, children: [], ...extra });
const ios = (...children) => JSON.stringify([{ ...el("Application", "App", [0, 0, 400, 800]), children: [{ ...el("Group", null, [0, 50, 400, 720]), children }] }]);

test("Android: finds a bar covering a dialog's button, as one issue", () => {
  const pad = node("View", [0, 400, 400, 400], 'clickable="true"', node("TextView", [20, 410, 60, 20], 'text="Weight"') + button("Done", [20, 720, 360, 56]));
  const r = audit("android", android(node("View", [0, 0, 400, 800], 'clickable="true" content-desc="Close"', pad), button("Less", [180, 718, 60, 50]), button("More", [250, 718, 60, 50]), button("Skip", [320, 718, 60, 50])));
  assert.deepEqual(types(r.issues), ["overlap"]);
  assert.match(r.issues[0].detail, /more overlaps in the same place/);
});

test("Android: finds small, unlabeled and symbol-only controls, and groups the symbols", () => {
  const r = audit("android", android(button("‹", [20, 20, 48, 48]), button("+", [100, 100, 48, 48]), button("+", [100, 200, 48, 48]), button("Edit", [20, 300, 60, 30]), node("EditText", [20, 400, 300, 48], 'clickable="true"')));
  assert.deepEqual(types(r.issues), ["small-tap-target", "symbol-only-label", "symbol-only-label", "unlabeled-control"]);
  assert.ok(r.issues.some((i) => /^2 controls/.test(i.detail)));
});

test("Android: quiet on a tab bar, named icons, number pads, emoji and disabled controls", () => {
  const r = audit("android", android(
    button("↩", [20, 20, 48, 48], 'content-desc="Undo"'), button(".", [20, 100, 48, 48]), button("👍", [100, 100, 48, 48]),
    node("View", [200, 100, 30, 30], 'clickable="true" enabled="false"'),
    ...["Home", "Search", "Saved", "Me"].map((t, i) => button(t, [i * 100, 750, 100, 48]))));
  assert.deepEqual(r.issues, []);
});

test("Android: a bar floating over a list goes to review; half-scrolled rows are ignored", () => {
  const rows = [button("Row one", [20, 100, 360, 60]), button("Row two", [20, 640, 360, 60]), node("View", [20, 792, 360, 8], 'clickable="true"')];
  const r = audit("android", android(node("ScrollView", [0, 0, 400, 800], 'scrollable="true"', rows.join("")), button("Skip", [300, 645, 80, 50])));
  assert.deepEqual(r.issues, []);
  assert.deepEqual(types(r.review), ["floats-over-content"]);
});

test("Android: reads text that contains a double quote", () => {
  const xml = android(node("View", [20, 20, 100, 30], `clickable="true" text='Say "hi" > now'`));
  assert.match(audit("android", xml).issues[0].element, /Say "hi" > now/);
});

test("iOS: quiet when a button's text and nested buttons are listed beside it", () => {
  const r = audit("ios", ios(
    el("StaticText", "Save", [180, 110, 40, 20]), el("Button", "Save", [20, 100, 360, 50]),
    el("Button", "1\n-\n8", [20, 200, 360, 50]), el("StaticText", "1", [30, 215, 10, 20]), el("Button", "Log set 1", [320, 201, 48, 48])));
  assert.deepEqual([...r.issues, ...r.review], []);
});

test("iOS: finds two buttons that really overlap", () => {
  const r = audit("ios", ios(el("Button", "Cancel", [20, 300, 200, 50]), el("Button", "Save", [180, 300, 200, 50])));
  assert.deepEqual(types(r.issues), ["overlap"]);
});

test("iOS: skips what's behind a dialog, but reports its unnamed dimmed layer", () => {
  const r = audit("ios", ios(el("Button", "Tiny", [20, 80, 20, 20]), el("Button", "Edit", [100, 400, 200, 50]), el("Button", null, [0, 50, 400, 720]), el("Button", "Delete", [60, 380, 280, 60])));
  assert.deepEqual(types(r.issues), ["unlabeled-control"]);
  assert.ok(r.notes.some((n) => /dialog or sheet is open/.test(n)));
});

test("iOS: skips the system keyboard", () => {
  const keys = [..."qwertyuiopasdf"].map((k, i) => el("Button", k, [(i % 10) * 40, 560 + Math.floor(i / 10) * 60, 38, 50]));
  const r = audit("ios", ios(el("TextField", "Name", [20, 100, 360, 48]), ...keys, el("Button", "delete", [350, 680, 48, 50], { AXUniqueId: "delete" })));
  assert.deepEqual(r.issues, []);
});

test("iOS: a main button cut by the bottom of the screen goes to review", () => {
  const r = audit("ios", ios(el("Button", "Start", [20, 755, 360, 44])));
  assert.deepEqual(types(r.review), ["cut-by-bottom-edge"]);
});

function png(name, pixel) {
  const width = 400, height = 800, rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.fill(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3);
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); data.copy(b, 8); return b; }; // checksum left out: the reader doesn't need it
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const file = path.join(dir, name);
  writeFileSync(file, Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
  return file;
}

test("a blank screenshot is a warning, not a clean result", async () => {
  const { looksBlank } = await import("../skills/test-feature/scripts/png.mjs");
  const blank = png("blank.png", () => 255);
  assert.equal(looksBlank(blank), true);
  assert.equal(looksBlank(png("real.png", (x, y) => (y > 100 && y < 160 && x > 40 && x % 7 < 3 ? 255 : 10))), false);
  const r = audit("android", android(button("Continue", [20, 100, 200, 48])), "--screenshot", blank);
  assert.equal(r.warnings.length, 1);
});

// Text recognition needs macOS, so this checks the comparison itself with made-up lines.
const lines = (...texts) => ({ width: 800, lines: texts.map((text, i) => ({ text, x: 100, y: 200 + i * 60, w: 300, h: 30 })) });

test("Web page missing from the iOS tree: its lines are reported as unknown", () => {
  const safari = parseIos(JSON.parse(ios(el("Button", "Back", [20, 740, 48, 48]), el("TextField", "Address", [120, 750, 160, 30]))));
  assert.deepEqual(linesNotInTree("ios", safari, lines("Buy milk", "Walk the dog", "Pay rent", "Call mum", "Active", "Completed")), { missing: 6, total: 6 });
});

test("A native screen: lines the tree has are known, even split over two lines", () => {
  const app = parseIos(JSON.parse(ios(el("StaticText", "Buy milk and bread", [40, 95, 200, 50]), el("Button", "Save", [40, 160, 200, 40]))));
  assert.deepEqual(linesNotInTree("ios", app, lines("Buy milk", "and bread", "Save")), { missing: 0, total: 3 });
});

test("Android: a search field that repeats its placeholder as text isn't an overlap", () => {
  const r = audit("android", android(node("View", [20, 100, 360, 54], 'clickable="true" content-desc="Search 88 exercises"'), node("TextView", [40, 115, 150, 20], 'text="Search 88 exercises"')));
  assert.deepEqual(types(r.issues), []);
});
