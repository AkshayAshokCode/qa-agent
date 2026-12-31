// The parts of the mobile retest and backup scripts that decide a result, without a device.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { hasText, namedElements } from "../skills/test-feature/scripts/mobile-device.mjs";
import { checkSpec, clockFits, readClock, riskyMatch, verdict } from "../skills/test-feature/scripts/mobile-replay.mjs";
import { difference } from "../skills/test-feature/scripts/mobile-state.mjs";

const scripts = path.resolve(import.meta.dirname, "../skills/test-feature/scripts");
const one = (steps, extra = {}) => checkSpec({ cases: [{ id: "A", title: "a", steps, ...extra }] });

test("Spec: a correct case has no mistakes, with scroll as an option and as an action", () => {
  assert.deepEqual(one([{ tap: "Start", scroll: true }, { mark: "t" }, { scroll: "down" }, { kill: "hard", on: "android" }, { otherApp: true }, { clock: "Stop at {time}", since: "t" }]), []);
});

test("Spec: finds mistakes that would make a case pass without testing anything", () => {
  assert.match(one([{ tap: "Start" }])[0], /checks nothing/);
  assert.match(one([{ sees: "Saved" }, { see: "x" }])[0], /exactly one action, has none/);
  assert.match(one([{ see: "x", tiemout: 3 }])[0], /"tiemout" doesn't go with "see"/);
  assert.match(one([{ see: "" }])[0], /needs a text/);
  assert.match(one([{ clock: "Stop at", since: "t" }]).join(), /one \{time\}.*"since" must name an earlier mark/);
  assert.match(checkSpec({ cases: [] })[0], /missing or empty/);
  assert.match(one([{ see: "x" }], { data: "../x" })[0], /plain name/);
});

test("Clock: reads m:ss and h:mm:ss, and says when there's none", () => {
  assert.equal(readClock("Stop at {time}", ["Push day", "Stop at 1:05"]), 65);
  assert.equal(readClock("{time}", ["1:02:03"]), 3723);
  assert.equal(readClock("Stop at {time}", ["Start"]), null);
});

test("Clock: a timer that stopped in the background doesn't pass", () => {
  assert.equal(clockFits(16, 20, 22, { plus: -4 }).ok, true);
  assert.equal(clockFits(3, 20, 22, { plus: -4 }).ok, false); // stood still
  assert.equal(clockFits(40, 20, 22, { plus: -4 }).ok, false); // ran ahead
  assert.equal(clockFits(39, 20, 22, { from: 60 }).ok, true); // a countdown
  assert.equal(clockFits(null, 20, 22, {}).ok, false);
});

test("Verdict: a retry never hides a failure, and known bugs are told apart from fixed ones", () => {
  assert.equal(verdict("pass"), "pass");
  assert.equal(verdict("fail", "pass"), "flaky");
  assert.equal(verdict("fail", "fail"), "fail");
  assert.equal(verdict("fail", "fail", "BUG-1"), "known");
  assert.equal(verdict("pass", undefined, "BUG-1"), "fixed");
  assert.equal(verdict("fail", "pass", "BUG-1"), "flaky"); // one lucky run isn't a fix
  assert.equal(verdict("blocked", undefined, "BUG-1"), "blocked");
});

test("Risky words: match the start of a word, like the web side", () => {
  assert.equal(riskyMatch("Delete account", ["delete"]), "Delete");
  assert.equal(riskyMatch("Undelete", ["delete"]), null);
  assert.equal(riskyMatch("Anything", []), null);
});

test("Backup: reports missing, changed and extra files", () => {
  assert.deepEqual(difference({ a: "1", b: "1", c: "1" }, { a: "1", b: "2", d: "1" }), ["missing: c", "changed: b", "extra: d"]);
});

test("Screen: a button and its own text are listed once, and text is found in any case", () => {
  const el = (type, label, x, w, clickable) => ({ type, label, text: "", clickable, enabled: true, rect: { x, y: 0, w, h: 40 }, children: [] });
  const els = namedElements("ios", [el("Button", "Save", 0, 100, true), el("StaticText", "Save", 10, 40, false)]);
  assert.deepEqual(els.map((e) => e.type), ["Button"]);
  assert.ok(hasText(els, "save"));
});

test("Commands refuse bad input before touching a device", () => {
  const code = (...args) => spawnSync("node", args.map((a) => a.endsWith(".mjs") ? path.join(scripts, a) : a)).status;
  assert.equal(code("mobile-ui.mjs", "android", "doze", "maybe"), 2);
  assert.equal(code("mobile-state.mjs", "android", "restore", "/x", "--app", "a; rm -rf /"), 2);
  assert.equal(code("mobile-state.mjs", "android", "wipe", "/x", "--app", "a.b"), 2);
  const home = mkdtempSync(path.join(os.tmpdir(), "qa-home-"));
  mkdirSync(path.join(home, "targets")); writeFileSync(path.join(home, "targets/x.json"), JSON.stringify({ mobile: { android: { appId: "a.b" } } }));
  const r = spawnSync("node", [path.join(scripts, "mobile-replay.mjs"), "android", "x"], { encoding: "utf8", env: { ...process.env, QA_HOME: home } });
  assert.equal(r.status, 1); assert.match(r.stderr, /Save the cases first/);
});
