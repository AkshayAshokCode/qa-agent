#!/usr/bin/env node
// Reruns saved mobile cases on the emulator or simulator, without AI.
// Plain Node, no dependencies.
//
//   node mobile-replay.mjs <android|ios> <product> [--spec <feature>] [--only TC-01,BUG-34]
//        [--out <folder>] [--device <id>] [--check]
//
// Cases come from ~/.qa-agent/output/<product>/specs/*.mobile.json (the format is in
// mobile.md section 6). The app's data and the phone's settings are saved first and put
// back at the end, also when a case fails or the run is stopped with Ctrl+C.
// Each case starts fresh; one that fails is run again before it counts.
//
// Results: pass, flaky (passed the second time), fail, blocked (a step the replay may
// not do), known (a bug on record still happens), fixed (that bug no longer happens).
// Exit code 1 if anything failed or was blocked. --check only reads the files for mistakes.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDevice, sleep } from "./mobile-device.mjs";
import { restoreState, saveState } from "./mobile-state.mjs";

const HOME = process.env.QA_HOME ?? path.join(os.homedir(), ".qa-agent");
const TEXT = ["tap", "doubleTap", "see", "notSee", "type", "shot", "mark"];
const PLAIN = ["back", "home", "launch", "lock", "unlock", "freeze", "unfreeze"]; // { "back": true }
const ACTIONS = [...TEXT, ...PLAIN, "kill", "scroll", "otherApp", "wait", "clock"];
const EXTRAS = { tap: ["index", "scroll", "timeout"], doubleTap: ["index", "scroll", "timeout"], see: ["scroll", "timeout"], notSee: ["timeout"], clock: ["since", "from", "plus", "within"] };

// What a step does. "scroll" is an action on its own, and an option on tap and see.
const actionsOf = (s) => { const all = ACTIONS.filter((a) => a in s); return all.length > 1 ? all.filter((a) => !all.some((b) => b !== a && EXTRAS[b]?.includes(a))) : all; };

// What's wrong with a spec file, as a list of sentences.
export function checkSpec(spec) {
  const out = [], ids = new Set();
  if (!Array.isArray(spec?.cases) || !spec.cases.length) return ['"cases" is missing or empty'];
  spec.cases.forEach((c, n) => {
    const at = c.id ?? `case ${n + 1}`;
    if (!c.id || !c.title) out.push(`${at}: needs an id and a title`);
    if (ids.has(c.id)) out.push(`${at}: used twice`);
    ids.add(c.id);
    for (const p of c.platforms ?? []) if (!["android", "ios"].includes(p)) out.push(`${at}: unknown platform ${p}`);
    if ("data" in c && !/^[\w-]+$/.test(c.data)) out.push(`${at}: "data" needs the plain name of a snapshot`);
    if (!Array.isArray(c.steps) || !c.steps.length) { out.push(`${at}: has no steps`); return; }
    const marks = new Set();
    c.steps.forEach((s, i) => {
      const does = actionsOf(s), where = `${at} step ${i + 1}`;
      if (does.length !== 1) { out.push(`${where}: needs exactly one action, has ${does.length ? does.join(" and ") : "none"}`); return; }
      const [a] = does;
      for (const k of Object.keys(s)) if (k !== a && k !== "on" && !(EXTRAS[a] ?? []).includes(k)) out.push(`${where}: "${k}" doesn't go with "${a}"`);
      if (TEXT.includes(a) && (typeof s[a] !== "string" || !s[a])) out.push(`${where}: "${a}" needs a text`);
      if (PLAIN.includes(a) && s[a] !== true) out.push(`${where}: "${a}" needs true`);
      if (a === "kill" && s.kill !== true && s.kill !== "hard") out.push(`${where}: "kill" is true or "hard"`);
      if (a === "scroll" && !["up", "down"].includes(s.scroll)) out.push(`${where}: "scroll" is "up" or "down"`);
      if (a === "wait" && !(s.wait > 0)) out.push(`${where}: "wait" needs seconds`);
      if (a === "shot" && !/^[\w-]+$/.test(s.shot)) out.push(`${where}: "shot" needs a plain name`);
      if ("on" in s && !["android", "ios"].includes(s.on)) out.push(`${where}: "on" is "android" or "ios"`);
      if (a === "mark") marks.add(s.mark);
      if (a === "clock") {
        try { if (!clockRegex(s.clock)) throw 0; } catch { out.push(`${where}: "clock" needs a text with one {time} in it`); }
        if (!marks.has(s.since)) out.push(`${where}: "since" must name an earlier mark`);
      }
    });
    if (!c.steps.some((s) => "see" in s || "notSee" in s || "clock" in s)) out.push(`${at}: checks nothing (add "see", "notSee" or "clock")`);
  });
  return out;
}

// "Stop at {time}" -> a pattern that finds 0:42 or 1:02:03 there.
export function clockRegex(text) {
  if (typeof text !== "string" || text.split("{time}").length !== 2) return null;
  const [a, b] = text.split("{time}").map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`${a}(?:(\\d+):)?(\\d{1,2}):(\\d{2})${b}`, "i");
}
export function readClock(text, names) {
  for (const n of names) {
    const m = n.match(clockRegex(text));
    if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return null;
}
// Reading the screen takes a moment, so the shown time may match any instant of it.
// `from` makes it a countdown. `plus` is a known offset, such as a 3-second lead-in (-3).
export function clockFits(shown, begin, end, { from, plus = 0, within = 2 }) {
  const [a, b] = [begin + plus, end + plus];
  const [low, high] = from === undefined ? [a, b] : [from - b, from - a];
  return { ok: shown !== null && shown >= low - within - 1 && shown <= high + within, low: Math.round(low), high: Math.round(high) };
}

// Same rule as the web side: a word that starts with a risky word.
export function riskyMatch(label, words) {
  if (!words.length) return null;
  return label.match(new RegExp(`\\b(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "i"))?.[0] ?? null;
}

export function verdict(first, second, knownBug) {
  if (first === "blocked" || second === "blocked") return "blocked";
  const worked = first === "pass" || second === "pass";
  if (knownBug) return first === "pass" ? "fixed" : second === "pass" ? "flaky" : "known";
  return first === "pass" ? "pass" : worked ? "flaky" : "fail";
}

class Blocked extends Error {}

async function runCase(d, app, c, { shots, risky }) {
  const marks = {};
  d.stop(app); await sleep(500); d.launch(app); await sleep(2500);
  for (const [i, s] of c.steps.entries()) {
    if (s.on && s.on !== d.platform) continue;
    const [a] = actionsOf(s), v = s[a];
    const stop = (why) => { throw new Error(`step ${i + 1} (${a}${typeof v === "string" ? ` "${v}"` : ""}): ${why}`); };
    if (a === "tap" || a === "doubleTap") {
      const word = riskyMatch(v, risky);
      if (word) throw new Blocked(`step ${i + 1}: "${v}" matches the risky word "${word}". If it's harmless in this app, the user can add it to safeActions.`);
      const found = await d.find(v, { index: s.index, scroll: s.scroll === true ? 8 : s.scroll ?? 0, timeout: s.timeout ?? 5 });
      if (!found.length) stop("not on screen");
      if (found.length > 1 && !s.index) stop(`${found.length} elements have this name; add "index"`);
      const e = found[(s.index ?? 1) - 1] ?? stop(`only ${found.length} found`);
      a === "tap" ? d.tapAt(e.x, e.y) : d.doubleTapAt(e.x, e.y);
      await sleep(700);
    } else if (a === "see" || a === "notSee") {
      const ok = await d.waitFor(v, { gone: a === "notSee", timeout: s.timeout ?? 6, scroll: s.scroll === true ? 8 : s.scroll ?? 0 });
      if (!ok) stop(a === "see" ? "not on screen" : "still on screen");
    } else if (a === "clock") {
      const t0 = Date.now(), names = d.read().map((e) => e.name), t1 = Date.now();
      const since = marks[s.since], shown = readClock(v, names);
      const r = clockFits(shown, (t0 - since) / 1000, (t1 - since) / 1000, s);
      if (!r.ok) stop(shown === null ? "no such time on screen" : `shows ${shown} s, expected ${r.low} to ${r.high} s`);
    } else if (a === "mark") marks[v] = Date.now();
    else if (a === "wait") await sleep(v * 1000);
    else if (a === "type") d.type(v);
    else if (a === "scroll") { d.scroll(v); await sleep(900); }
    else if (a === "shot") d.shot(path.join(shots, `${d.platform}-${c.id}-${v}.png`));
    else if (a === "otherApp") { d.otherApp(v === true ? undefined : v); await sleep(1500); }
    else if (a === "kill") await d.kill(app, v === "hard");
    else if (["launch", "freeze", "unfreeze"].includes(a)) { await d[a](app); if (a === "launch") await sleep(2500); }
    else { d[a](); await sleep(700); }
  }
}

// Whatever a case left behind: a locked screen, or a frozen app.
function wakeUp(d, app) {
  for (const undo of [() => d.unfreeze(app), () => d.platform === "android" && d.unlock()]) { try { undo(); } catch { /* nothing to undo */ } }
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv.splice(i, 2)[1] : undefined; };
  const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 && Boolean(argv.splice(i, 1)); };
  const only = opt("only")?.split(",").map((s) => s.trim()), onlySpec = opt("spec"), device = opt("device"), checkOnly = flag("check"), outArg = opt("out");
  const [platform, product] = argv;
  if (!["android", "ios"].includes(platform) || !/^[\w.-]+$/.test(product ?? "")) throw new Error("Usage: mobile-replay.mjs <android|ios> <product> [--spec <feature>] [--only TC-01,BUG-34] [--out <folder>] [--device <id>] [--check]");

  const json = (f) => JSON.parse(readFileSync(f, "utf8"));
  const targetFile = path.join(HOME, "targets", `${product}.json`);
  if (!existsSync(targetFile)) throw new Error(`No product file: ${targetFile}`);
  const target = json(targetFile), app = target.mobile?.[platform]?.appId;
  if (!app) throw new Error(`${targetFile} has no mobile.${platform}.appId.`);

  const dir = path.join(HOME, "output", product, "specs");
  const files = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(".mobile.json") && (!onlySpec || f === `${onlySpec}.mobile.json`));
  if (!files.length) throw new Error(`No ${onlySpec ?? "*"}.mobile.json in ${dir}. Save the cases first (mobile.md section 6).`);
  const problems = [], cases = [];
  for (const f of files) {
    let spec;
    try { spec = json(path.join(dir, f)); } catch (e) { problems.push(`${f}: not valid JSON (${e.message})`); continue; }
    problems.push(...checkSpec(spec).map((p) => `${f}: ${p}`));
    cases.push(...(spec.cases ?? []));
  }
  if (problems.length) throw new Error(`Fix these first:\n  ${problems.join("\n  ")}`);
  const chosen = cases.filter((c) => (!c.platforms || c.platforms.includes(platform)) && (!only || only.includes(c.id) || only.includes(c.bug)));
  const unknown = (only ?? []).filter((id) => !cases.some((c) => c.id === id || c.bug === id));
  if (unknown.length) throw new Error(`No saved case for ${unknown.join(", ")}.`);
  if (checkOnly) { console.log(`${cases.length} case(s) in ${files.length} file(s), no mistakes. ${chosen.length} would run on ${platform}.`); return; }
  if (!chosen.length) throw new Error(`None of the chosen cases runs on ${platform}.`);

  const snapshot = (c) => path.join(HOME, "output", product, "snapshots", `${c.data}-${platform}`);
  const absent = [...new Set(chosen.filter((c) => c.data && !existsSync(path.join(snapshot(c), "state.json"))).map(snapshot))];
  if (absent.length) throw new Error(`Missing data to start from. Put the app in that state, then save it:\n  ${absent.map((f) => `node mobile-state.mjs ${platform} save ${f} --app ${app}`).join("\n  ")}`);

  const config = json(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "qa.config.json"));
  const own = path.join(HOME, "qa.config.json");
  if (existsSync(own)) Object.assign(config, json(own));
  const safe = new Set((target.safeActions ?? []).map((w) => w.toLowerCase()));
  const risky = [...(config.riskyActions ?? []).filter((w) => !safe.has(w.toLowerCase())), ...(target.riskyActions ?? [])];

  const now = new Date(), stamp = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/:/g, "-");
  const out = path.resolve(outArg ?? path.join(HOME, "output", product, "runs", `${stamp}-retest-${platform}`)), shots = path.join(out, "screenshots");
  mkdirSync(shots, { recursive: true });
  const d = openDevice(platform, device), backup = path.join(out, `backup-${platform}-${stamp}`);
  saveState(d, app, backup);
  console.log(`Saved the app's data and phone settings in ${backup}`);

  let restored = false;
  const putBack = () => { if (restored) return; restored = true; wakeUp(d, app); restoreState(d, app, backup);
    // Restored and checked file by file. The copy may hold a sign-in, so it isn't kept.
    rmSync(backup, { recursive: true, force: true });
    console.log("The app's data and phone settings are back as they were.");
  };
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { putBack(); } catch (e) { console.error(`NOT RESTORED: ${e.message}\nBackup: ${backup}`); } process.exit(130); });

  const results = [];
  try {
    for (const [n, c] of chosen.entries()) {
      const tries = [];
      let reason = "";
      while (tries.length < 2 && !["pass", "blocked"].includes(tries.at(-1))) {
        // Every try starts from the same data and settings.
        restoreState(d, app, backup);
        if (c.data) restoreState(d, app, snapshot(c), { settings: false });
        try { await runCase(d, app, c, { shots, risky }); tries.push("pass"); } catch (e) {
          tries.push(e instanceof Blocked ? "blocked" : "fail");
          reason = String(e.stderr?.toString().trim() || e.message);
          if (!(e instanceof Blocked)) { try { d.shot(path.join(shots, `${platform}-${c.id}-fail-${tries.length}.png`)); } catch { /* the reason is enough */ } }
        }
        wakeUp(d, app);
      }
      const status = verdict(tries[0], tries[1], c.bug && c.bugOpen !== false ? c.bug : undefined);
      results.push({ id: c.id, title: c.title, ...(c.bug ? { bug: c.bug } : {}), platform, status, ...(status === "pass" || status === "fixed" ? {} : { reason }) });
      const mark = { pass: "✓", fixed: "✓", flaky: "~", blocked: "⊘", known: "✗", fail: "✗" }[status];
      console.log(`[${platform} · ${n + 1}/${chosen.length}] ${mark} ${c.id} ${c.title}: ${status.toUpperCase()}${c.bug ? ` (${c.bug})` : ""}${results.at(-1).reason ? ` — ${reason}` : ""}`);
      writeFileSync(path.join(out, `retest-${platform}.json`), JSON.stringify({ product, platform, device: d.id, app, at: stamp, results }, null, 2));
    }
  } finally {
    try { putBack(); } catch (e) { console.error(`NOT RESTORED: ${e.message}\nThe backup is in ${backup}`); process.exitCode = 1; }
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`${platform} finished: ${["pass", "fixed", "flaky", "known", "fail", "blocked"].map((s) => `${count(s)} ${s}`).join(" · ")} out of ${results.length}\nResults: ${out}`);
  if (count("fixed")) console.log('Bugs marked "fixed" passed: set "bugOpen": false on those cases, so they count as failures if they come back.');
  if (count("fail") || count("blocked")) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(String(e.stderr?.toString().trim() || e.message || e)); process.exitCode = 1; });
}
