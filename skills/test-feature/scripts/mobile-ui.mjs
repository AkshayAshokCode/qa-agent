#!/usr/bin/env node
// Reads and taps a mobile screen by label, so a step is one short command.
// Plain Node, no dependencies. Uses adb (Android) or AXe + simctl (iOS).
//
//   node mobile-ui.mjs <android|ios> list                     what's on screen: tap point, type, name
//   node mobile-ui.mjs <android|ios> tap "Save" [--index 2]   taps the element with exactly this name
//   node mobile-ui.mjs <android|ios> shot <file.png>          takes a screenshot and makes sure it isn't blank
//   node mobile-ui.mjs <android|ios> kill <appId>             ends the app the way the system does, to test lost state
//
// Add --device <serial or UDID> when more than one is running. ADB=<path> / AXE=<path>
// if they aren't on the PATH (mobile-check.sh prints both).
// It taps whatever you name: check the label against the risky words first.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { flatten, ownText, parseAndroid, parseIos } from "./mobile-tree.mjs";
import { looksBlank } from "./png.mjs";

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv.splice(i, 2)[1] : undefined; };
const device = opt("device"), index = opt("index");
const [platform, command, value] = argv;
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!["android", "ios"].includes(platform) || !["list", "tap", "shot", "kill"].includes(command) || (command !== "list" && !value)) {
  fail('Usage: mobile-ui.mjs <android|ios> list | tap "<name>" [--index n] | shot <file.png> | kill <appId>  [--device id]', 2);
}

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...options });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...args) => run(process.env.ADB ?? "adb", [...(device ? ["-s", device] : []), ...args]);
const udid = platform === "ios" ? device ?? onlyBooted() : undefined;

function onlyBooted() {
  const all = Object.values(JSON.parse(run("xcrun", ["simctl", "list", "devices", "booted", "-j"]).toString()).devices).flat();
  if (all.length !== 1) fail(all.length ? `${all.length} simulators are running; pass --device <UDID>:\n${all.map((d) => `  ${d.udid}  ${d.name}`).join("\n")}` : "No simulator is running.");
  return all[0].udid;
}

function read() {
  // Density 160 keeps Android in pixels, which is what `input tap` takes.
  const roots = platform === "ios"
    ? parseIos(JSON.parse(run(process.env.AXE ?? "axe", ["describe-ui", "--udid", udid]).toString()))
    : (adb("shell", "uiautomator", "dump", "/sdcard/ui.xml"), parseAndroid(adb("shell", "cat", "/sdcard/ui.xml").toString(), 160));
  const all = flatten(roots).filter((el) => el.rect.w > 0 && el.rect.h > 0);
  const name = (el) => ownText(platform, el);
  const inside = (a, b) => a.rect.x >= b.rect.x - 1 && a.rect.y >= b.rect.y - 1 && a.rect.x + a.rect.w <= b.rect.x + b.rect.w + 1 && a.rect.y + a.rect.h <= b.rect.y + b.rect.h + 1;
  // A button and its own text often carry the same name: keep the button.
  // A control with no name at all (a field with only a placeholder) is still worth
  // listing, so it can be tapped by its position.
  const nameless = (el) => el.clickable && !flatten([el]).some(name);
  return all.filter((el) => nameless(el) || name(el) && !(!el.clickable && all.some((b) => b !== el && b.clickable && name(b) === name(el) && inside(el, b))))
    .map((el) => ({ name: name(el), type: el.type, enabled: el.enabled, x: Math.round(el.rect.x + el.rect.w / 2), y: Math.round(el.rect.y + el.rect.h / 2) }));
}
const line = (e, i) => `${i ? `${i}. ` : ""}${e.x},${e.y}  ${e.type || "element"}  ${e.name ? JSON.stringify(e.name) : "(no name)"}${e.enabled ? "" : "  (disabled)"}`;

if (command === "list") {
  for (const e of read()) console.log(line(e));
} else if (command === "tap") {
  const found = read().filter((e) => e.name === value);
  if (!found.length) fail(`Nothing on screen is named exactly ${JSON.stringify(value)}. Run "list" to see the names.${platform === "ios" ? ' Web pages (Safari, web views) aren\'t in the tree: see "Web pages" in mobile.md.' : ""}`);
  if (found.length > 1 && !index) fail(`${found.length} elements are named ${JSON.stringify(value)}; add --index:\n${found.map((e, i) => `  ${line(e, i + 1)}`).join("\n")}`);
  const e = found[(index ?? 1) - 1] ?? fail(`--index ${index}: only ${found.length} found.`);
  if (platform === "ios") run(process.env.AXE ?? "axe", ["tap", "-x", String(e.x), "-y", String(e.y), "--udid", udid]);
  else adb("shell", "input", "tap", String(e.x), String(e.y));
  console.log(`Tapped ${line(e)}`);
} else if (command === "shot") {
  if (platform === "ios") run("xcrun", ["simctl", "io", udid, "screenshot", value]);
  else {
    writeFileSync(value, adb("exec-out", "screencap", "-p"));
    if (looksBlank(value)) { // some emulators return an all-white screencap; the emulator's own capture works
      const dir = mkdtempSync(path.join(os.tmpdir(), "qa-shot-"));
      try {
        adb("emu", "screenrecord", "screenshot", dir);
        const png = readdirSync(dir).find((f) => f.endsWith(".png"));
        if (png) copyFileSync(path.join(dir, png), value);
      } catch { /* a real phone has no emulator console: report blank below */ }
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (looksBlank(value)) fail(`BLANK: ${value} is one flat colour. Don't use it as evidence.`);
  console.log(value);
} else if (platform === "ios") {
  run("xcrun", ["simctl", "terminate", udid, value]);
  console.log(`Ended ${value}. Launch it again and compare the state.`);
} else {
  // `am kill` only ends apps in the background, like the system under memory pressure.
  // (force-stop also cancels alarms and notifications, so it isn't the same test.)
  const alive = () => { try { return adb("shell", "pidof", value).toString().trim(); } catch { return ""; } };
  if (!alive()) fail(`${value} isn't running.`);
  adb("shell", "input", "keyevent", "HOME");
  for (let i = 0; i < 10 && alive(); i++) { await sleep(1500); adb("shell", "am", "kill", value); await sleep(300); }
  if (alive()) fail(`${value} is still running: something keeps it alive (a foreground service, for example). That may be intended.`);
  console.log(`Ended ${value}. Launch it again and compare the state.`);
}
