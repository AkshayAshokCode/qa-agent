#!/usr/bin/env node
// Reads and taps a mobile screen by name, so a step is one short command.
// Plain Node, no dependencies. Uses adb (Android) or AXe + simctl (iOS).
//
//   node mobile-ui.mjs <android|ios> <command>
//     list                          what's on screen: tap point, type, name
//     tap "Save" [--index 2]        taps the element with exactly this name; waits up to 3 s for it
//       [--scroll 8] [--double]       and scrolls down for it; taps twice quickly
//     wait "Saved" [--gone]         waits until some text is on screen (or gone); fails after --timeout s (10)
//       [--timeout 20] [--scroll 8]
//     scroll [up|down]              one screenful, roughly
//     type "text"                   types into the focused field
//     back | home
//     launch <appId>                opens the app, or brings it back to the front
//     shot <file.png>               takes a screenshot and makes sure it isn't blank
//   Background (undo each one before the next case):
//     front [appId]                 opens another app over yours (Settings if none is given)
//     lock | unlock                 the screen
//     freeze <appId> | unfreeze     Android: stops the app from running, as the system does in the background
//     doze on | off                 Android: deep sleep; lock the screen first
//     kill <appId> [--hard]         ends the app the way the system does, to test lost state
//                                   (--hard: Android, for an app kept alive by a foreground service)
//
// Add --device <serial or UDID> when more than one is running. ADB=<path> / AXE=<path>
// if they aren't on the PATH (mobile-check.sh prints both).
// It taps whatever you name: check the label against the risky words first.
import { openDevice } from "./mobile-device.mjs";

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv.splice(i, 2)[1] : undefined; };
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 && Boolean(argv.splice(i, 1)); };
const device = opt("device"), index = opt("index"), scroll = Number(opt("scroll") ?? 0), timeout = opt("timeout"), gone = flag("gone"), double = flag("double"), hard = flag("hard");
const [platform, command, value] = argv;
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
const NEEDS_VALUE = ["tap", "wait", "type", "launch", "shot", "freeze", "unfreeze", "doze", "kill"];
const COMMANDS = [...NEEDS_VALUE, "list", "scroll", "back", "home", "front", "lock", "unlock"];
if (!["android", "ios"].includes(platform) || !COMMANDS.includes(command) || (NEEDS_VALUE.includes(command) && !value) ||
  (command === "doze" && !["on", "off"].includes(value)) || (command === "scroll" && value && !["up", "down"].includes(value))) {
  fail(`Usage: mobile-ui.mjs <android|ios> <${COMMANDS.join("|")}> [value] [--device id]. The top of the file explains each one.`, 2);
}
const line = (e, i) => `${i ? `${i}. ` : ""}${e.x},${e.y}  ${e.type || "element"}  ${e.name ? JSON.stringify(e.name) : "(no name)"}${e.enabled ? "" : "  (disabled)"}`;

try {
  const d = openDevice(platform, device);
  if (command === "list") {
    for (const e of d.read()) console.log(line(e));
  } else if (command === "tap") {
    const found = await d.find(value, { index: index && Number(index), scroll, timeout: timeout === undefined ? 3 : Number(timeout) });
    if (!found.length) fail(`Nothing on screen is named exactly ${JSON.stringify(value)}. Run "list" to see the names${scroll ? "" : ", or add --scroll 8 if it's further down"}.${platform === "ios" ? ' Web pages (Safari, web views) aren\'t in the tree: see "Web pages" in mobile.md.' : ""}`);
    if (found.length > 1 && !index) fail(`${found.length} elements are named ${JSON.stringify(value)}; add --index:\n${found.map((e, i) => `  ${line(e, i + 1)}`).join("\n")}`);
    const e = found[(index ?? 1) - 1] ?? fail(`--index ${index}: only ${found.length} found.`);
    double ? d.doubleTapAt(e.x, e.y) : d.tapAt(e.x, e.y);
    console.log(`Tapped ${double ? "twice " : ""}${line(e)}`);
  } else if (command === "wait") {
    const ok = await d.waitFor(value, { gone, scroll, timeout: Number(timeout ?? 10) });
    if (!ok) fail(`${JSON.stringify(value)} is ${gone ? "still" : "not"} on screen.`);
    console.log(`${JSON.stringify(value)} is ${gone ? "gone" : "on screen"}.`);
  } else if (command === "shot") {
    if (!d.shot(value)) fail(`BLANK: ${value} is one flat colour. Don't use it as evidence.`);
    console.log(value);
  } else if (command === "doze") {
    console.log(d.doze(value === "on"));
  } else if (command === "kill") {
    await d.kill(value, hard);
    console.log(`Ended ${value}. Launch it again and compare the state.`);
  } else {
    if (command === "front") d.otherApp(value);
    else if (command === "scroll") d.scroll(value ?? "down");
    else d[command](value);
    console.log(`Done: ${command}${value ? ` ${value}` : ""}`);
  }
} catch (e) {
  fail(String(e.stderr?.toString().trim() || e.message || e));
}
