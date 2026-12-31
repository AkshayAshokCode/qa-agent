# Mobile testing (Android emulator / iOS simulator)

Read this when a run includes Android or iOS. The workflow (Steps 1–10 in `references/workflow.md`) is the same; this file covers setup and how each workflow tool maps onto device commands.

Paths in this file that start with `scripts/` or `assets/` are inside the skill's folder: the folder that contains this file's `references/` folder (the path you read this file from, without `/references/mobile.md`). Use their full paths when you run them.

## 1. Readiness: get the user to "ready" first

The goal of this step: the user knows exactly what's missing, what to add or install, and who does each part. Nothing else happens until the check says READY. If the user only asks whether they're set up for mobile testing, do just this step.

### Run the check

```bash
bash scripts/mobile-check.sh <android|ios|all> --target <product>
```

`<product>` is a product name from `~/.qa-agent/targets/` or a path to a product file. If there's no product yet, leave out `--target` and the check covers only the machine. The check changes nothing.

It checks two things:
- **This machine:** Node, Homebrew, the Android SDK, adb, the emulator and an emulator device (and whether it has Google Play), Xcode, the iOS runtime, a simulator, AXe.
- **The app:**
  - The package name or bundle ID.
  - The build file exists and its ID matches. For iOS it must be a simulator build, not one for real devices, so not an `.ipa`. For Android it must be an `.apk`, not an `.aab`.
  - If the app is built rather than supplied, the build command and the code it needs.
  - The chosen device exists.
  - Whether the build is older than the code (it compares file times, and leaves out docs, tests and the other platform's folders).
  - Whether the app on the device is this build.

Output lines are `OK`, `MISSING` (followed by `FIX:` and `WHO:` lines), `OLD` (testing it would give results for an old version), `ASK` (a question for the user), `INFO`, and `ENV NAME=path`. The `ENV` lines give the device to use (`ANDROID_SERIAL` or `UDID`: the product's own, never a real phone) and the exact paths to `adb`, the emulator, `aapt2` and `axe`; these tools often aren't on the PATH, for example when adb comes with Android Studio. It ends with a numbered **Next steps** list, each step marked `[agent, with your yes]` or `[you]`, then the questions to confirm.

### Show it to the user

Use this shape, one block per platform:

> **Android: 2 things to sort out before testing can start**
>
> Ready: Android SDK, adb, Emulator, Pixel_9_API_36 (has Google Play)
>
> | # | Missing | Why it's needed | What to do | Who |
> |---|---|---|---|---|
> | 1 | AXe | taps and reads the screen on the simulator | `brew install cameroncooke/axe/axe` | me, with your yes |
> | 2 | A build of the app | something to install | a staging .apk from your developer or CI, or the command that builds it | you |
>
> To confirm: does this build talk to staging? Do you have a test account?

Keep the ready items to one line. Put the detail into the missing items: why each is needed, its rough size (Android Studio ~1 GB, a system image ~1.5 GB, Xcode ~15 GB, an iOS runtime ~8 GB), and the exact next action.

### Work through the list

In order, one step at a time:

- **`[agent, with your yes]`:** offer to run the `FIX:` command, and run it only after the user agrees. Copy the command exactly, because it already has the right paths and `JAVA_HOME`. Commands marked `[long download …]` take longer than a single command is allowed to run (Android Studio, emulator images, iOS runtimes), so start them in the background, tell the user roughly how long they take, and check on them until they finish.
- **If Claude Code blocks an install:** each install shows the user a permission prompt. In auto mode the safety check may refuse it outright. If that happens, don't retry and don't look for a workaround. Tell the user the command, and that they can approve it, run it themselves by typing `! <command>` in Claude Code, or run it in their own terminal. Then rerun the check.
- **Android SDK licenses:** accepting them is the user's decision. Show them how to read the licenses (the first `FIX:` line). Run the `yes | … --licenses` line only after they say they agree.
- **`[you]`:** give exact steps and wait. These include installing Xcode from the App Store, anything with `sudo`, Android Studio's setup wizard, and the Homebrew installer.
- **App details** (package name or bundle ID, build file or build command, the app's code, device): ask the user, then write the answers into the product file's `mobile.<platform>` section yourself.
- **`OLD`:** never test an old version without the user knowing. Offer to run `buildCommand` first, then install the new build over the old one, which keeps the app's data. If the user wants the old build tested, write that in the report's Environment table. If a rebuild changes nothing, the build was up to date.
- **`ASK` questions:**
  - If the build talks to production, or nobody knows, stop. Testing needs a staging build.
  - If there's no test account, the cases that need sign-in are `blocked`.

After each change, rerun the check and show only what's left. Use the fresh `ENV` paths from then on. When it prints READY and the questions are answered, say so plainly, for example "Android is ready: Pixel_9_API_36, build 2.3.1 (staging)", and continue.

If the user stops partway, leave them the remaining list so they can pick it up later. If they skip a platform, mark its cases `blocked — setup` in the report.

## 2. The app

The target's `mobile.android` / `mobile.ios` (see `assets/target-example.json`) holds:
- `appId`: the package name or bundle ID.
- `app`: a build file.
- `buildCommand`: how to build it.
- `repo`: the app's code, if it's separate from the web code.
- `device`: which emulator or simulator to use.

If the section is missing, ask the user for these and save them to the target file.

**The build must be a staging or debug build that talks to staging.** Requests from a native app can't be blocked by network rules, so this is the production safeguard. If the app has no server at all, set `"backend": "none"` in the product file (see `assets/target-example-offline.json`) and skip this. If the code is available, check which API host the build uses (search its config for the base URL). If it's production, or you're unsure, stop and ask the user.

- **Android:** an `.apk`, e.g. `app/build/outputs/apk/<flavor>/debug/*.apk`.
- **iOS:** a simulator `.app` built with `-sdk iphonesimulator`, e.g. `build/Build/Products/<Config>-iphonesimulator/<App>.app`. App Store and TestFlight builds can't run on the simulator.
- **No `app` file:** run `buildCommand` in the app's code folder. Ask first, because builds take minutes.
- **Dev builds** (React Native, Expo or Flutter debug) may need their dev server (Metro or `flutter run`) running. If the app shows a "can't connect to dev server" screen, ask the user to start it or provide a release-staging build.

## 3. Device

Use the `ENV` paths from the check. In the commands below and in section 4, `adb`, `$EMULATOR`, `aapt2` and `axe` mean those paths.

**Android**
```bash
"$EMULATOR" -list-avds
"$EMULATOR" -avd <device> -no-snapshot-save > /dev/null 2>&1 &   # skip if `adb devices` already lists one
adb wait-for-device; until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 3; done
DENSITY=$(adb shell wm density | awk '/density/{d=$NF} END{print d}' | tr -d '\r')
adb install -r <app.apk>
adb shell monkey -p <appId> -c android.intent.category.LAUNCHER 1
```

**iOS**
```bash
xcrun simctl boot "<device>"; open -a Simulator; xcrun simctl bootstatus "<device>" -b
UDID=$(xcrun simctl list devices booted | grep -F "<device> (" | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl install $UDID <App.app>
xcrun simctl launch $UDID <appId>
```

Always name the simulator by its UDID. `booted` can hit someone else's simulator when several are running. For Android, pass `-s <serial>` to adb when more than one device is listed.

**If the emulator restarts or goes offline mid-run** (`adb devices` shows `offline` or nothing), wait for `sys.boot_completed` again, launch the app, and rerun the case from the start. Don't count it as a failure; note it under environment problems.

**Save the app's data and the phone's settings before the first test, and put them back at the end:**
```bash
node scripts/mobile-state.mjs <android|ios> save    <run>/backup-<platform> --app <appId> --device <id>
node scripts/mobile-state.mjs <android|ios> restore <run>/backup-<platform> --app <appId> --device <id>
```
- It covers the app's files, preferences and databases, and the phone's theme, text size and rotation. `restore` checks the copy before it replaces anything, and compares every file afterwards. `compare` shows what a test changed.
- It doesn't cover the keychain or keystore, shared app-group folders, permissions, or data on a server: clean those up as in Step 8.
- Each command stops the app first, which on Android also cancels its alarms.
- On Android it needs a debug build. If it can't save, tell the user before any case that deletes, imports or replaces data, and put changed settings back by hand (read them first).
- The copy can hold a saved sign-in. Don't open it or quote from it, and delete it after a successful restore.

**Sign-in:** ask the user to sign in in the app with a test account, then continue. The sign-in stays on the device between tests. Don't clear app data (`adb shell pm clear`, uninstall) unless a case needs a fresh install, because that signs the user out.

## 4. Tool mapping

| Workflow says | Android | iOS |
|---|---|---|
| `browser_start_test` | `adb logcat -c`, `adb shell am force-stop <appId>`, then launch | `xcrun simctl terminate $UDID <appId>`, then launch |
| `browser_snapshot` (screen tree) | `adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml <run>/logs/<step>.xml` | `axe describe-ui --udid $UDID > <run>/logs/<step>.json` |
| tap | `adb shell input tap X Y`. X and Y are **pixels**: the centre of the node's `bounds` in the XML. | `axe tap --label "<label>" --udid $UDID`, or `axe tap -x X -y Y --udid $UDID` (points, from `frame`) |
| type | `adb shell input text "QA-TEST%sname"` (`%s` is a space; quote special characters) | `axe type 'QA-TEST name' --udid $UDID` |
| scroll / swipe | `adb shell input swipe X1 Y1 X2 Y2 300` | `axe swipe --start-x X1 --start-y Y1 --end-x X2 --end-y Y2 --udid $UDID` |
| back / home | `adb shell input keyevent BACK` / `HOME` | `axe button home --udid $UDID` (iOS has no back button; use the app's back control or swipe from the left edge) |
| open a deep link | `adb shell am start -W -a android.intent.action.VIEW -d "<url>" <appId>` | `xcrun simctl openurl $UDID "<url>"` |
| `browser_screenshot` | `adb exec-out screencap -p > <run>/screenshots/<name>.png` | `xcrun simctl io $UDID screenshot <run>/screenshots/<name>.png` |
| `browser_layout_check` | Take the screen tree and a screenshot of the same moment, then `node scripts/mobile-layout-audit.mjs android <step>.xml --density $DENSITY --screenshot <step>.png` | Same: `node scripts/mobile-layout-audit.mjs ios <step>.json --screenshot <step>.png` |
| `browser_logs` | `adb logcat -d -t 500 '*:E'` (keep lines from the app's process) | `xcrun simctl spawn $UDID log show --last 2m --style compact --predicate 'process == "<AppName>"'` |
| video | Start `adb shell screenrecord /sdcard/<id>.mp4 &`. Stop with `adb shell pkill -INT screenrecord`, then `adb pull /sdcard/<id>.mp4 <run>/videos/`. It's limited to 3 minutes. | Start `xcrun simctl io $UDID recordVideo --codec=h264 <run>/videos/<id>.mp4 &`. Stop with `kill -INT <pid>`. |

**Shortcut:** `scripts/mobile-ui.mjs` does the common steps by name in one command, on both platforms. Use it instead of writing your own helpers:
- `list`: what's on screen, with tap points.
- `tap "Save"`: waits up to 3 s for it. `--scroll 8` also scrolls down for it and clear of a bottom bar, `--double` taps twice quickly, and it asks for `--index` if several match.
- `wait "Saved"`: waits until a text is on screen (`--gone`: until it's gone), with `--timeout` and `--scroll`. Use it instead of fixed pauses.
- `launch <appId>`, `scroll up|down`, `type`, `back`, `home`, and `shot <file>` (fails on a blank image).
- `front`, `lock`, `unlock`, `freeze`, `doze` and `kill`: for the background cases in section 5.

Set `ADB=` / `AXE=` to the `ENV` paths if they aren't on the PATH, and `--device` when several are running. It taps whatever you name, so check the label against the risky words first.

**Is it the app, or the script?** On a phone, many failed steps are mistakes in the test: the element is further down, the screen was still moving, or a bar took the tap. Before a failure counts, look at the screenshot, then repeat the step with `--scroll 8` and a longer `--timeout`. Only what the app itself does wrong, twice, is a bug. If a check failed because of the script, fix it and run the case again; don't list it as a failure or as flaky.

**Blank screenshots:** some emulators return an all-white image from `screencap`. Look at the first screenshot of a run. If it's blank, use `mobile-ui.mjs android shot`, which falls back to `adb emu screenrecord screenshot <folder>`. A blank image is never evidence, and no check that reads it counts.

**iOS typing:** `axe type` acts like a hardware keyboard. It hides the on-screen keyboard, so it can't show whether the keyboard covers something: tap the field and take the screenshot before typing (if no keyboard appears, turn off I/O > Keyboard > Connect Hardware Keyboard in the Simulator). It can also turn straight quotes into curly ones, which breaks JSON and code: for those, put the text on the clipboard (`printf '%s' '<text>' | xcrun simctl pbcopy $UDID`) and paste it in the app.

**iOS states:** AXe's tree leaves out whether something is selected or switched on. Check it in the screenshot, and don't report a missing accessibility state from the tree alone.

**Web pages** (Safari, or a web view inside the app):
- **iOS:** the tree leaves them out, so `mobile-ui.mjs list`/`tap` can't find their controls, and the layout audit warns instead of checking them. `axe describe-ui --agent --web --udid $UDID` lists their links, buttons and fields as `w` refs, with switches' on/off state; tap one with `axe tap --agent --snapshot-id <snapshotID> --ref w3 --udid $UDID` (take a new snapshot after each step). Run `layout-audit.js` on the same page in a browser for the measured checks, and look at the simulator screenshot yourself.
- **Android:** Chrome lists the page like native content, but right after a launch the page can be missing for a few seconds. Fields named only by a placeholder show as `(no name)`: tap them by position. A placeholder isn't in the tree, so check in the page before reporting `unlabeled-control`.
- The browser's own buttons and address bar are in the tree too. Leave them out of the report.
- Test links and checkboxes with a single tap: on iOS a hover style can swallow the first one.

**Finding elements:** use the screen tree, matching on text, `content-desc`/`AXLabel` or `resource-id`/`AXUniqueId`. Don't guess positions from screenshots. After each meaningful action, take a screenshot and look at it.

**Layout checks:** the audit prints `{ unit, screen, issues, review, notes, warnings }` in dp (Android) or pt (iOS). It checks:
- off-screen content
- content too close to the screen edge
- tap targets under 48dp (Android) or 44pt (iOS)
- controls with no label, or only a symbol such as "‹" or "+"
- overlap (one issue per place, however many elements are involved)
- uneven spacing and misalignment between siblings
- cut-off text (with `--screenshot`): `text-truncated` when the screen shows "…" and `text-cut-off` when lines are missing
- a number or word broken over two lines (with `--screenshot`): `word-split`

How to read the result:
- **`issues`** are measured facts. Each one is a bug unless the screenshot shows it's intended.
- **`review`** needs a look at the screenshot:
  - `floats-over-content`: something fixed over a list. It's a bug if the user can't scroll the content clear of it.
  - `cut-by-bottom-edge`: a wide button cut by the bottom of the screen. It's a bug if it's the screen's main action.
- **`warnings`** mean the check itself failed, for example on a blank screenshot or a web page the tree leaves out. Fix that and run it again; never report it as a clean result.
- **`notes`** say what was skipped: what's behind an open dialog, and the iOS keyboard.

It can't see everything. Look for these yourself on every screen: status bar icons that don't stand out from the background, wrong or missing selected states, and a main button that needs scrolling to reach (Android often doesn't report the hidden part).

**Cut-off text:** the screen tree holds an element's full text even when the screen shows "…" or loses its last lines, so the audit reads the screenshot's text with Apple's text recognition and compares the two. Always pass `--screenshot`, taken right after the tree so both show the same moment. Its `notes` say how many text elements were compared. The first run compiles a small helper (about 40 seconds); after that each check takes well under a second. It needs macOS with Xcode or the Command Line Tools; without them the notes say it was skipped, and you check cut-off text in the visual review instead. A cut-off is a bug unless the doc says that text is truncated there and the full text can be reached (a detail screen, an expand control).

**Screen sizes:** truncation depends on the screen. Text that wraps on a large phone can be cut on a smaller one. For layout and long-text cases, also run on a small device (for example iPhone SE / iPhone 16e, or a small Android emulator) if one is available, and list the devices in the report.

## 5. Mobile test cases to add (Step 4)

Add the ones that fit the feature, and put the device back the way it was afterwards:

- **Keyboard:** does it cover the input or the submit button? Can you get past it?
- **Android back button, iOS swipe from the left edge:** in the middle of a flow, and with a dialog, sheet or number pad open. It should close only the top layer and never throw work away silently.
- **Main action in reach:** on each screen, can you see the main button without scrolling, on the smallest device you have?
- **Dark mode:** `adb shell cmd uimode night yes` / `xcrun simctl ui $UDID appearance dark`. Also check that the status bar icons can be read. Afterwards put back the value you saved.
- **Large text:** `adb shell settings put system font_scale 1.3` / `xcrun simctl ui $UDID content_size extra-extra-extra-large`. Afterwards put back the value you saved.
- **Rotation (Android):** `adb shell settings put system accelerometer_rotation 0 && adb shell settings put system user_rotation 1`. Reset with `user_rotation 0`.
- **Permissions:** deny, then grant. Reset with `adb shell pm revoke <appId> <permission>` / `xcrun simctl privacy $UDID reset all <appId>`. On iOS that doesn't reset notifications: only reinstalling the app does (`simctl uninstall`, then `install`), which also deletes its data, so do that case first or ask.
- **In the background: always add these** when the feature has anything that takes time or can be left unfinished (a timer, a recording, an upload, a download, music, a form, a draft). Most people switch apps or lock the phone while they wait. Start the thing, do each of these for 15 s or more (`U` is `node scripts/mobile-ui.mjs <platform>`), then come back with `U launch <appId>`:

  | Case | How | What to check |
  |---|---|---|
  | Another app in front | `U front` (or `U front <appId>`, for example a music app) | The time is right against a real clock, and sounds, voice and alerts came when due |
  | Phone locked | `U lock`, later `U unlock` | The same |
  | App frozen (Android) | `U front`, `U freeze <appId>`, later `U unfreeze <appId>` | What must keep running did. What stopped catches up on return |
  | Deep sleep (Android) | `U lock`, `U doze on`, later `U doze off` and `U unlock` | Alerts still arrive on time |
  | App ended by the phone | `U front`, `U kill <appId>` (`--hard` on Android if a foreground service keeps it alive) | Nothing is lost, and the screen agrees with alerts that kept coming |
  | Finished while away | Stay away until it's over | It's saved once, with the right numbers, and says so |

  Compare with a real clock, not with "it still shows a timer": a timer that stood still looks fine. HOME alone tests none of this. Don't use `force-stop` on Android to end the app, because that also cancels alarms and notifications. The iOS simulator can't freeze an app or force sleep, and doesn't suspend apps the way a real iPhone does, so list "keeps running in the background" on iOS as **not covered: needs a real iPhone**.
- **A setting changes mid-task:** switch the theme, the text size or the rotation while something is in progress, not only on a still screen. Android rebuilds the screen, which can lose its state.
- **Change the selection while something is running:** with a timer, recording or upload going, tap another item, open a detail screen and come back. The running thing must stay with the item it started on, and its Stop control must still be in reach.
- **Notifications and alarms, if the feature has them:** test each with the app open, in the background, and ended, and the very first one (the permission prompt can swallow it). Check when it's due, not only that it's set:
  - Android: `adb shell dumpsys alarm | grep -A4 <appId>` (a `window` above 0 means the system may deliver it late) and `adb shell dumpsys notification --noredact | grep <appId>`.
  - iOS: `xcrun simctl spawn $UDID log show --last 5m --style compact --predicate 'process == "SpringBoard" AND eventMessage CONTAINS "<appId>"'`, and a screenshot at the due time.
- **Empty and wrong input that could destroy data:** import an empty or unrelated file, finish with nothing entered, and enter impossible values.
- **Deep links** into the feature.
- **Offline (Android):** `adb shell svc wifi disable && adb shell svc data disable`. Turn both back on afterwards.

## 6. Saving and reporting

- **Specs (Step 7):** save the cases as `specs/<feature>.mobile.json`, one file for both platforms, so they can be rerun without AI (the format is below). Include every case that passed, and every bug. What the format can't express (sound, looks, a permission prompt) goes in `specs/<feature>.<platform>.md` as numbered steps with the expected result.
- **Report (Step 9):** list each platform with its device and OS version, the app version (`adb shell dumpsys package <appId> | grep versionName` / the app's Info.plist), and the build file used.
- **When done:** leave the emulator or simulator running only if the user wants it. Otherwise shut it down: `adb emu kill` / `xcrun simctl shutdown "<device>"`.

### Saved cases (`specs/<feature>.mobile.json`)

```json
{
  "feature": "timer",
  "cases": [
    {
      "id": "TC-07",
      "title": "The timer goes on while another app is open",
      "data": "workout-open",
      "steps": [
        { "tap": "Start", "scroll": true },
        { "mark": "start" },
        { "otherApp": true },
        { "wait": 15 },
        { "launch": true },
        { "clock": "Stop at {time}", "since": "start" }
      ]
    },
    {
      "id": "TC-08",
      "title": "Two quick taps log one set",
      "bug": "BUG-35",
      "platforms": ["android"],
      "steps": [{ "doubleTap": "Log set 1" }, { "see": "1 of 3 sets" }]
    }
  ]
}
```

| Step | Does |
|---|---|
| `tap`, `doubleTap` | An element by its exact name. Options: `scroll`, `index`, `timeout` |
| `see`, `notSee` | Fails unless the text is (or isn't) on screen. Options: `timeout`, and `scroll` for `see` |
| `clock` | Reads a time where `{time}` stands and compares it with the seconds since the `mark` named in `since`. `from`: a countdown from that many seconds. `plus`: a known offset, for example -3 for a 3 s lead-in. `within`: how many seconds off is fine (2) |
| `mark`, `wait` | Remembers this moment; waits that many seconds |
| `otherApp`, `lock`, `unlock`, `launch`, `home` | Leave the app and come back |
| `kill` | `true`, or `"hard"` (Android, with a foreground service) |
| `freeze`, `unfreeze` | Android only |
| `type`, `scroll` (`"up"` / `"down"`), `back`, `shot` | |

- Any step can have `"on": "android"` or `"on": "ios"`. Use it where the names differ.
- `data` is the app data the case starts from. Put the app in that state once, then save it: `mobile-state.mjs <platform> save ~/.qa-agent/output/<product>/snapshots/<name>-<platform> --app <appId>`. Without `data`, the case starts from whatever is on the phone, so use it for any case that depends on what's there.
- `bug` names the bug a case shows. While the bug is open, a failure counts as `known`. Once it's fixed, set `"bugOpen": false`, and a failure counts again.

Check the file with `--check`, then run it once and see it pass before you save it.

## 7. Retest

Use this when the user asks to retest, check fixes, or test again after a change.

1. Run the readiness check. A retest on an `OLD` build says nothing about the fix.
2. Run the saved cases, on both platforms at once if both are ready:
   ```bash
   node scripts/mobile-replay.mjs <android|ios> <product> [--spec <feature>] [--only TC-07,BUG-35] --out <run>
   ```
   It saves the app's data and the phone's settings, starts each case fresh, runs a failed one again, puts everything back, and writes `retest-<platform>.json` and screenshots. It refuses a tap that matches a risky word.
3. Read the results: `fixed` (an open bug no longer happens: set `"bugOpen": false`), `known` (it still does), `fail` (new, or a fixed bug that came back), `flaky`, `blocked`.
4. For each `fail`, look at the screenshot and do the steps yourself before calling it a bug. A renamed button breaks the script, not the app: update the case.
5. Look at what changed since the last run (`git log` and `git diff --stat` from the commit in the last report). Run the old cases for those parts that aren't in the file by hand, and write new cases for new behavior.
6. In `report.md`, say it's a retest, give the commit, list each old bug as fixed / still there / not checked, and list what was not rerun.
