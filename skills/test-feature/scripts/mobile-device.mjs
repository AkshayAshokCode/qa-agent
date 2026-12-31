// Drives one Android emulator (adb) or iOS simulator (AXe + simctl): read, find, tap,
// scroll, and put the app in the background the ways a phone does. Plain Node, no
// dependencies. Shared by mobile-ui.mjs, mobile-state.mjs and mobile-replay.mjs.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { flatten, ownText, parseAndroid, parseIos } from "./mobile-tree.mjs";
import { looksBlank } from "./png.mjs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { maxBuffer: 512 * 1024 * 1024, stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"], timeout: 120_000, ...options });

// The listed elements in screen terms: { name, type, clickable, enabled, rect, x, y }.
export function namedElements(platform, roots) {
  const all = flatten(roots).filter((el) => el.rect.w > 0 && el.rect.h > 0);
  const name = (el) => ownText(platform, el);
  const inside = (a, b) => a.rect.x >= b.rect.x - 1 && a.rect.y >= b.rect.y - 1 && a.rect.x + a.rect.w <= b.rect.x + b.rect.w + 1 && a.rect.y + a.rect.h <= b.rect.y + b.rect.h + 1;
  // A button and its own text often carry the same name: keep the button.
  // A control with no name at all (a field with only a placeholder) is still worth
  // listing, so it can be tapped by its position.
  const nameless = (el) => el.clickable && !flatten([el]).some(name);
  return all.filter((el) => nameless(el) || name(el) && !(!el.clickable && all.some((b) => b !== el && b.clickable && name(b) === name(el) && inside(el, b))))
    .map((el) => ({ name: name(el), type: el.type, clickable: el.clickable, enabled: el.enabled, rect: el.rect, x: Math.round(el.rect.x + el.rect.w / 2), y: Math.round(el.rect.y + el.rect.h / 2) }));
}

export const hasText = (elements, text) => elements.some((e) => e.name.toLowerCase().includes(text.toLowerCase()));

export function openDevice(platform, wanted) {
  const id = wanted ?? (platform === "ios" ? onlyBooted() : onlyEmulator());
  return platform === "ios" ? ios(id) : android(id);
}

const adbPath = () => process.env.ADB ?? "adb";
const axePath = () => process.env.AXE ?? "axe";

function onlyBooted() {
  const all = Object.values(JSON.parse(run("xcrun", ["simctl", "list", "devices", "booted", "-j"]).toString()).devices).flat();
  if (all.length !== 1) throw new Error(all.length ? `${all.length} simulators are running; pass --device <UDID>:\n${all.map((d) => `  ${d.udid}  ${d.name}`).join("\n")}` : "No simulator is running.");
  return all[0].udid;
}

// Never picks a real phone by itself: that one has to be named with --device.
function onlyEmulator() {
  const all = run(adbPath(), ["devices"]).toString().split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === "device").map((p) => p[0]);
  const emulators = all.filter((s) => s.startsWith("emulator-"));
  if (emulators.length === 1) return emulators[0];
  if (emulators.length) throw new Error(`${emulators.length} emulators are running; pass --device <serial>: ${emulators.join(", ")}`);
  throw new Error(all.length ? `No emulator is running. ${all.join(", ")} may be a real phone; pass --device to use it.` : "No emulator is running.");
}

function base(d) {
  // Finds an element by its exact name. Waits for it, then scrolls down for it if asked.
  d.find = async (name, { index, timeout = 3, scroll = 0 } = {}) => {
    const pick = (els) => els.filter((e) => e.name === name);
    const end = Date.now() + timeout * 1000;
    let els = d.read(), found = pick(els);
    while (!found.length && Date.now() < end) { await sleep(300); els = d.read(); found = pick(els); }
    for (let i = 0; i < scroll; i++) {
      // Near the bottom an element can sit under a bar that takes the tap: scroll it
      // clear. If it doesn't move, it's part of the bar itself and can be tapped.
      const at = found[(index ?? 1) - 1];
      if (at && at.y < 0.88 * d.size(els).h) break;
      d.scroll("down"); await sleep(900);
      const next = d.read(), again = pick(next);
      const moved = JSON.stringify(next) !== JSON.stringify(els);
      const fixed = at && again[(index ?? 1) - 1]?.y === at.y;
      els = next; found = again;
      if (!moved || fixed) break;
    }
    return found;
  };
  d.waitFor = async (text, { gone = false, timeout = 10, scroll = 0 } = {}) => {
    const end = Date.now() + timeout * 1000;
    for (;;) {
      if (hasText(d.read(), text) !== gone) return true;
      if (Date.now() >= end) break;
      await sleep(300);
    }
    for (let i = 0; i < scroll; i++) {
      const before = JSON.stringify(d.read());
      d.scroll("down"); await sleep(900);
      const now = d.read();
      if (hasText(now, text) !== gone) return true;
      if (JSON.stringify(now) === before) break;
    }
    return false;
  };
  return d;
}

function android(serial) {
  const adb = (...args) => run(adbPath(), ["-s", serial, ...args]);
  const sh = (...args) => adb("shell", ...args).toString();
  const pid = (app) => { try { return sh("pidof", app).trim(); } catch { return ""; } };
  let screen;
  const px = () => screen ??= sh("wm", "size").match(/(\d+)x(\d+)\s*$/).slice(1).map(Number);
  return base({
    platform: "android", id: serial, adb, sh, pid,
    size: (els) => { const h = Math.max(...els.map((e) => e.rect.y + e.rect.h), px()[1]); return { w: px()[0], h }; },
    raw() {
      // The dump fails while something on screen keeps moving, so try a few times.
      for (let i = 0; ; i++) {
        try {
          const out = adb("exec-out", "uiautomator", "dump", "/dev/tty").toString();
          const end = out.indexOf("</hierarchy>");
          if (end >= 0) return out.slice(0, end + 12);
        } catch { /* try again */ }
        if (i === 4) throw new Error("Couldn't read the Android screen (uiautomator dump failed 5 times).");
      }
    },
    read() { return namedElements("android", parseAndroid(this.raw(), 160)); }, // density 160 keeps pixels, which `input tap` takes
    tapAt: (x, y) => adb("shell", "input", "tap", String(x), String(y)),
    doubleTapAt: (x, y) => adb("shell", `input tap ${x} ${y}; input tap ${x} ${y}`),
    scroll(dir) {
      const [w, h] = px(), a = dir === "up" ? 0.36 : 0.72, b = dir === "up" ? 0.72 : 0.36;
      adb("shell", "input", "swipe", String(w >> 1), String(Math.round(a * h)), String(w >> 1), String(Math.round(b * h)), "350");
    },
    type: (t) => adb("shell", `input text '${t.replace(/'/g, `'\\''`).replace(/ /g, "%s")}'`),
    back: () => adb("shell", "input", "keyevent", "BACK"),
    home: () => adb("shell", "input", "keyevent", "HOME"),
    launch(app) {
      const out = sh("monkey", "-p", app, "-c", "android.intent.category.LAUNCHER", "1");
      if (/No activities found/.test(out)) throw new Error(`${app} isn't installed on ${serial}.`);
    },
    otherApp: (app) => (app ? sh("monkey", "-p", app, "-c", "android.intent.category.LAUNCHER", "1") : sh("am", "start", "-a", "android.settings.SETTINGS")),
    stop: (app) => adb("shell", "am", "force-stop", app),
    // `am kill` only ends apps in the background, like the system under memory pressure.
    // (force-stop also cancels alarms and notifications, so it isn't the same test.)
    // `hard` ends the process outright. Only for an app with a foreground service, which
    // `am kill` leaves alone but a phone short of memory can still end. Needs a debug build.
    async kill(app, hard = false) {
      if (!pid(app)) throw new Error(`${app} isn't running.`);
      if (hard) {
        const old = pid(app);
        adb("shell", "input", "keyevent", "HOME"); await sleep(1500);
        adb("shell", "run-as", app, "kill", "-9", old.split(" ")[0]); await sleep(1000);
        if (pid(app).split(" ").includes(old.split(" ")[0])) throw new Error(`Couldn't end ${app}.`);
        return;
      }
      adb("shell", "input", "keyevent", "HOME");
      for (let i = 0; i < 10 && pid(app); i++) { await sleep(1500); adb("shell", "am", "kill", app); await sleep(300); }
      if (pid(app)) throw new Error(`${app} is still running: something keeps it alive (a foreground service, for example). That may be intended. To test it ending anyway, use --hard.`);
    },
    freeze(app) {
      if (!pid(app)) throw new Error(`${app} isn't running.`);
      let out = "";
      try { out = sh("am", "freeze", app); } catch (e) { out = String(e.stderr ?? e.message); }
      if (/error|unknown|exception|not supported/i.test(out)) throw new Error(`This Android version can't freeze an app on request: ${out.trim().split("\n")[0]}`);
    },
    unfreeze: (app) => adb("shell", "am", "unfreeze", app),
    lock: () => adb("shell", "input", "keyevent", "SLEEP"),
    unlock() { adb("shell", "input", "keyevent", "WAKEUP"); adb("shell", "wm", "dismiss-keyguard"); },
    doze(on) {
      if (on) { adb("shell", "dumpsys", "battery", "unplug"); return sh("dumpsys", "deviceidle", "force-idle").trim(); }
      adb("shell", "dumpsys", "deviceidle", "unforce"); adb("shell", "dumpsys", "battery", "reset");
      return "Doze is off and the battery state is back to normal.";
    },
    shot(file) {
      writeFileSync(file, adb("exec-out", "screencap", "-p"));
      if (!looksBlank(file)) return true;
      const dir = mkdtempSync(path.join(os.tmpdir(), "qa-shot-")); // some emulators return an all-white screencap; the emulator's own capture works
      try {
        adb("emu", "screenrecord", "screenshot", dir);
        const png = readdirSync(dir).find((f) => f.endsWith(".png"));
        if (png) copyFileSync(path.join(dir, png), file);
      } catch { /* a real phone has no emulator console: reported as blank */ }
      rmSync(dir, { recursive: true, force: true });
      return !looksBlank(file);
    },
  });
}

function ios(udid) {
  const axe = (...args) => run(axePath(), [...args, "--udid", udid]);
  const simctl = (...args) => run("xcrun", ["simctl", ...args]).toString();
  const no = (what) => { throw new Error(`The iOS simulator can't ${what}. Say so in the report, and list it for a real iPhone.`); };
  let screen;
  const pt = () => { if (!screen) { const r = parseIos(JSON.parse(axe("describe-ui").toString()))[0].rect; screen = [r.w, r.h]; } return screen; };
  return base({
    platform: "ios", id: udid, simctl,
    size: () => ({ w: pt()[0], h: pt()[1] }),
    raw: () => axe("describe-ui").toString(),
    read() { return namedElements("ios", parseIos(JSON.parse(this.raw()))); },
    tapAt: (x, y) => axe("tap", "-x", String(x), "-y", String(y)),
    doubleTapAt: (x, y) => axe("tap", "-x", String(x), "-y", String(y), "--count", "2"),
    scroll(dir) {
      const [w, h] = pt(), a = dir === "up" ? 0.36 : 0.72, b = dir === "up" ? 0.72 : 0.36;
      axe("swipe", "--start-x", String(Math.round(w / 2)), "--start-y", String(Math.round(a * h)), "--end-x", String(Math.round(w / 2)), "--end-y", String(Math.round(b * h)), "--duration", "0.35");
    },
    type: (t) => axe("type", t),
    back() { const h = pt()[1]; axe("swipe", "--start-x", "1", "--start-y", String(h >> 1), "--end-x", String(Math.round(pt()[0] * 0.8)), "--end-y", String(h >> 1), "--duration", "0.3"); },
    home: () => axe("button", "home"),
    launch: (app) => simctl("launch", udid, app),
    otherApp: (app) => simctl("launch", udid, app ?? "com.apple.Preferences"),
    stop(app) { try { simctl("terminate", udid, app); } catch { /* wasn't running */ } },
    async kill(app) { simctl("terminate", udid, app); },
    freeze: () => no("freeze an app on request"),
    unfreeze: () => no("freeze an app on request"),
    lock: () => axe("button", "lock"),
    unlock() { axe("button", "home"); axe("button", "home"); },
    doze: () => no("force low-power sleep"),
    shot(file) { simctl("io", udid, "screenshot", file); return !looksBlank(file); },
  });
}
