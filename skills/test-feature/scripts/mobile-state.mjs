#!/usr/bin/env node
// Saves an app's data and the phone's settings before testing, and puts them back
// exactly afterwards. Plain Node, no dependencies.
//
//   node mobile-state.mjs <android|ios> save    <folder> --app <appId> [--device id]
//   node mobile-state.mjs <android|ios> restore <folder> --app <appId> [--device id]
//   node mobile-state.mjs <android|ios> compare <folder> --app <appId> [--device id]
//
// Saved: the app's files, settings and databases (not caches), and the phone's theme,
// text size and rotation. Not saved: the keychain / keystore, shared app-group folders,
// permissions, and anything on a server. Android needs a debug build.
// Each command stops the app first, so nothing is written halfway.
// The folder can hold a saved sign-in: keep it out of reports and version control.
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDevice, run } from "./mobile-device.mjs";

const SKIP_ANDROID = new Set(["cache", "code_cache", "lib", ".qa-restore"]);
const SKIP_IOS = new Set(["Library/Caches", "Library/SplashBoard", "Library/Saved Application State"]);
const sha = (data) => createHash("sha1").update(data).digest("hex");

// ---- The phone's settings

export function readSettings(d) {
  if (d.platform === "ios") return { appearance: d.simctl("ui", d.id, "appearance").trim(), content_size: d.simctl("ui", d.id, "content_size").trim() };
  const get = (k) => d.sh("settings", "get", "system", k).trim();
  return {
    night: d.sh("cmd", "uimode", "night").match(/Night mode: (\S+)/)?.[1] ?? null,
    font_scale: get("font_scale"), accelerometer_rotation: get("accelerometer_rotation"), user_rotation: get("user_rotation"),
  };
}
function writeSettings(d, want) {
  const now = readSettings(d);
  for (const [k, v] of Object.entries(want)) {
    if (v === null || v === now[k]) continue;
    if (d.platform === "ios") d.simctl("ui", d.id, k, v);
    else if (k === "night") d.sh("cmd", "uimode", "night", v);
    else if (v === "null") d.sh("settings", "delete", "system", k); // it was never set
    else d.sh("settings", "put", "system", k, v);
  }
}

// ---- The app's data: one { path: hash } list, however the platform stores it

const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
// adb doesn't pass on a failed command's exit code here, so each script has to print
// a marker at its end. Without that, an error could pass for "the app has no files".
function asApp(d, app, script) {
  const out = d.adb("exec-out", `run-as ${app} sh -c ${quote(`${script} && echo QA-OK`)} 2>&1`).toString().replace(/\r/g, "");
  if (!/(^|\n)QA-OK\n?$/.test(out)) throw new Error(`Can't work with ${app}'s data: ${out.trim().split("\n").pop() || "no answer"}. It needs a debug build that's installed on ${d.id}.`);
  return out.replace(/QA-OK\n?$/, "");
}
const lines = (out) => out.split("\n").filter(Boolean);

// `ls -1`: without it, adb gets the names in columns, on one line.
const androidDirs = (d, app) => lines(asApp(d, app, "ls -1A .")).filter((n) => !SKIP_ANDROID.has(n));
function androidFiles(d, app, dirs, inside = ".") {
  if (!dirs.length) return {};
  const out = asApp(d, app, `cd ${inside} && find ${dirs.map(quote).join(" ")} -type f -exec sha1sum {} +`);
  return Object.fromEntries(lines(out).map((l) => {
    const m = l.match(/^([0-9a-f]{40}) [ *](.+)$/);
    if (!m) throw new Error(`Unexpected answer while listing ${app}'s files: ${l}`);
    return [m[2], m[1]];
  }).sort());
}

const iosHome = (d, app) => {
  let dir = "";
  try { dir = d.simctl("get_app_container", d.id, app, "data").trim(); } catch { /* reported below */ }
  if (!dir.includes("/CoreSimulator/Devices/") || !existsSync(dir)) throw new Error(`${app} isn't installed on ${d.id}.`);
  return dir;
};
const iosParts = (root) => ["Documents", "Library"].filter((p) => existsSync(path.join(root, p)))
  .flatMap((p) => readdirSync(path.join(root, p)).map((n) => `${p}/${n}`)).filter((p) => !SKIP_IOS.has(p));
function folderFiles(root, parts) {
  const out = {};
  const walk = (rel) => {
    const full = path.join(root, rel), s = lstatSync(full);
    if (s.isDirectory()) readdirSync(full).forEach((n) => walk(`${rel}/${n}`));
    else if (s.isSymbolicLink()) out[rel] = sha(readlinkSync(full));
    else if (s.isFile()) out[rel] = sha(readFileSync(full));
  };
  parts.forEach(walk);
  return Object.fromEntries(Object.entries(out).sort());
}

export const difference = (want, have) => [
  ...Object.keys(want).filter((f) => !(f in have)).map((f) => `missing: ${f}`),
  ...Object.keys(want).filter((f) => f in have && have[f] !== want[f]).map((f) => `changed: ${f}`),
  ...Object.keys(have).filter((f) => !(f in want)).map((f) => `extra: ${f}`),
];

const currentFiles = (d, app) => {
  if (d.platform === "android") return androidFiles(d, app, androidDirs(d, app));
  const home = iosHome(d, app);
  return folderFiles(home, iosParts(home));
};

function load(folder, d, app) {
  const file = path.join(folder, "state.json");
  if (!existsSync(file)) throw new Error(`${folder} isn't a saved state (no state.json).`);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  if (saved.platform !== d.platform || saved.app !== app) throw new Error(`${folder} was saved from ${saved.app} on ${saved.platform}, not ${app} on ${d.platform}.`);
  return saved;
}

export function saveState(d, app, folder) {
  if (existsSync(path.join(folder, "state.json"))) throw new Error(`${folder} already holds a saved state. Use a new folder, so the original isn't overwritten.`);
  const settings = readSettings(d);
  mkdirSync(folder, { recursive: true }); chmodSync(folder, 0o700);
  d.stop(app);
  let files;
  if (d.platform === "android") {
    const dirs = androidDirs(d, app);
    files = androidFiles(d, app, dirs);
    if (dirs.length) {
      const tar = path.join(folder, "data.tar"), check = mkdtempSync(path.join(os.tmpdir(), "qa-state-"));
      writeFileSync(tar, d.adb("exec-out", `run-as ${app} tar -cf - ${dirs.map(quote).join(" ")}`));
      try {
        run("tar", ["-xf", tar, "-C", check]);
        const bad = difference(files, folderFiles(check, readdirSync(check)));
        if (bad.length) throw new Error(`The copy doesn't match the app's data (${bad[0]}). Nothing on the phone was changed; try again.`);
      } finally { rmSync(check, { recursive: true, force: true }); }
    }
  } else {
    const home = iosHome(d, app), parts = iosParts(home), to = path.join(folder, "data");
    mkdirSync(to, { recursive: true });
    for (const p of parts) cpSync(path.join(home, p), path.join(to, p), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    files = folderFiles(home, parts);
    const bad = difference(files, folderFiles(to, parts));
    if (bad.length) throw new Error(`The copy doesn't match the app's data (${bad[0]}). Nothing was changed; try again.`);
  }
  const saved = { app, platform: d.platform, device: d.id, savedAt: new Date().toISOString(), settings, files };
  // Written last: a folder without it is an unfinished save, and restore refuses it.
  writeFileSync(path.join(folder, "state.json"), JSON.stringify(saved, null, 2));
  return saved;
}

// The saved copy is unpacked and checked beside the live data first. The live data is
// replaced only when every file matches.
export function restoreState(d, app, folder, { settings = true } = {}) {
  const saved = load(folder, d, app);
  d.stop(app);
  if (d.platform === "android") {
    const live = androidDirs(d, app);
    asApp(d, app, "rm -rf .qa-restore && mkdir .qa-restore");
    const tar = path.join(folder, "data.tar");
    if (existsSync(tar)) d.adb("push", tar, "/data/local/tmp/qa-restore.tar");
    try {
      if (existsSync(tar)) d.adb("shell", `cat /data/local/tmp/qa-restore.tar | run-as ${app} tar -xf - -C .qa-restore`);
      const dirs = lines(asApp(d, app, "ls -1A .qa-restore"));
      const bad = difference(saved.files, androidFiles(d, app, dirs, ".qa-restore"));
      if (bad.length) throw new Error(`The saved copy is damaged (${bad[0]}). The app's data was not touched.`);
      asApp(d, app, [...live.map((n) => `rm -rf ${quote(n)}`), ...dirs.map((n) => `mv .qa-restore/${quote(n)} ${quote(n)}`)].join(" && ") || "true");
    } finally {
      asApp(d, app, "rm -rf .qa-restore");
      d.adb("shell", "rm", "-f", "/data/local/tmp/qa-restore.tar");
    }
  } else {
    const home = iosHome(d, app), from = path.join(folder, "data"), parts = iosParts(from);
    const bad = difference(saved.files, folderFiles(from, parts));
    if (bad.length) throw new Error(`The saved copy is damaged (${bad[0]}). The app's data was not touched.`);
    const staged = path.join(home, "tmp", "qa-restore");
    rmSync(staged, { recursive: true, force: true });
    for (const p of parts) cpSync(path.join(from, p), path.join(staged, p), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    for (const p of iosParts(home)) rmSync(path.join(home, p), { recursive: true, force: true });
    for (const p of parts) { mkdirSync(path.dirname(path.join(home, p)), { recursive: true }); renameSync(path.join(staged, p), path.join(home, p)); }
    rmSync(staged, { recursive: true, force: true });
    // iOS keeps preferences in memory and would write the old ones back.
    try { run("xcrun", ["simctl", "spawn", d.id, "launchctl", "kickstart", "-k", "user/foreground/com.apple.cfprefsd.xpc.daemon"]); } catch { /* it picks the file up on its next start */ }
  }
  if (settings) writeSettings(d, saved.settings);
  const left = compareState(d, app, folder, { settings });
  if (left.length) throw new Error(`Restored, but ${left.length} thing(s) still differ:\n  ${left.slice(0, 20).join("\n  ")}`);
  return saved;
}

export function compareState(d, app, folder, { settings = true } = {}) {
  const saved = load(folder, d, app);
  d.stop(app);
  const now = readSettings(d);
  return [
    ...difference(saved.files, currentFiles(d, app)),
    ...(settings ? Object.keys(saved.settings).filter((k) => saved.settings[k] !== now[k]).map((k) => `setting ${k}: was ${saved.settings[k]}, now ${now[k]}`) : []),
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv.splice(i, 2)[1] : undefined; };
  const app = opt("app"), device = opt("device"), [platform, command, folder] = argv;
  if (!["android", "ios"].includes(platform) || !["save", "restore", "compare"].includes(command) || !folder || !/^[\w.-]+$/.test(app ?? "")) {
    console.error("Usage: mobile-state.mjs <android|ios> save|restore|compare <folder> --app <appId> [--device id]");
    process.exit(2);
  }
  try {
    const d = openDevice(platform, device);
    if (command === "compare") {
      const diff = compareState(d, app, folder);
      console.log(diff.length ? `${diff.length} difference(s):\n  ${diff.join("\n  ")}` : "Same as the saved state.");
      process.exitCode = diff.length ? 1 : 0;
    } else {
      const s = (command === "save" ? saveState : restoreState)(d, app, folder);
      console.log(`${command === "save" ? "Saved" : "Restored and checked"}: ${Object.keys(s.files).length} file(s) and ${Object.keys(s.settings).length} phone settings (${folder}).`);
    }
  } catch (e) {
    console.error(String(e.stderr?.toString().trim() || e.message || e));
    process.exitCode = 1;
  }
}
