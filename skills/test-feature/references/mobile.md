# Mobile testing (Android emulator / iOS simulator)

Read this when a run includes Android or iOS. The workflow (Steps 1–10 in `src/prompt.ts`) is the same; this file covers setup and how each workflow tool maps onto device commands.

Paths in this file aren't filled in for you. `${CLAUDE_SKILL_DIR}` is the folder that contains this file's `references/` folder (the path you read this file from, without `/references/mobile.md`). `${CLAUDE_PLUGIN_ROOT}` is the "Agent files" path given in SKILL.md.

## 1. Readiness: get the user to "ready" first

The goal of this step: the user knows exactly what's missing, what to add or install, and who does each part. Nothing else happens until the check says READY. If the user only asks whether they're set up for mobile testing, do just this step.

### Run the check

```bash
bash ${CLAUDE_SKILL_DIR}/scripts/mobile-check.sh <android|ios|all> --target <product>
```

`<product>` is a product name from `~/.qa-agent/targets/` or a path to a product file. If there's no product yet, leave out `--target` and the check covers only the machine. The check changes nothing.

It checks two things:
- **This machine:** Node, Homebrew, the Android SDK, adb, the emulator and an emulator device (and whether it has Google Play), Xcode, the iOS runtime, a simulator, AXe.
- **The app:**
  - The package name or bundle ID.
  - The build file exists and its ID matches. For iOS it must be a simulator build, not one for real devices, so not an `.ipa`. For Android it must be an `.apk`, not an `.aab`.
  - If the app is built rather than supplied, the build command and the code it needs.
  - The chosen device exists.
  - Whether the app is already installed.

Output lines are `OK`, `MISSING` (followed by `FIX:` and `WHO:` lines), `ASK` (a question for the user), `INFO`, and `ENV NAME=path`. The `ENV` lines give the exact paths to `adb`, the emulator, `aapt2` and `axe`; these tools often aren't on the PATH, for example when adb comes with Android Studio. It ends with a numbered **Next steps** list, each step marked `[agent, with your yes]` or `[you]`, then the questions to confirm.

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
- **`ASK` questions:**
  - If the build talks to production, or nobody knows, stop. Testing needs a staging build.
  - If there's no test account, the cases that need sign-in are `blocked`.

After each change, rerun the check and show only what's left. Use the fresh `ENV` paths from then on. When it prints READY and the questions are answered, say so plainly, for example "Android is ready: Pixel_9_API_36, build 2.3.1 (staging)", and continue.

If the user stops partway, leave them the remaining list so they can pick it up later. If they skip a platform, mark its cases `blocked — setup` in the report.

## 2. The app

The target's `mobile.android` / `mobile.ios` (see `${CLAUDE_PLUGIN_ROOT}/targets/example.json`) holds:
- `appId`: the package name or bundle ID.
- `app`: a build file.
- `buildCommand`: how to build it.
- `repo`: the app's code, if it's separate from the web code.
- `device`: which emulator or simulator to use.

If the section is missing, ask the user for these and save them to the target file.

**The build must be a staging or debug build that talks to staging.** Requests from a native app can't be blocked by network rules, so this is the production safeguard. If the code is available, check which API host the build uses (search its config for the base URL). If it's production, or you're unsure, stop and ask the user.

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
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
xcrun simctl install booted <App.app>
xcrun simctl launch booted <appId>
```

If more than one device is running, pass `-s <serial>` to adb, and use the UDID in place of `booted`.

**Sign-in:** ask the user to sign in in the app with a test account, then continue. The sign-in stays on the device between tests. Don't clear app data (`adb shell pm clear`, uninstall) unless a case needs a fresh install, because that signs the user out.

## 4. Tool mapping

| Workflow says | Android | iOS |
|---|---|---|
| `browser_start_test` | `adb logcat -c`, `adb shell am force-stop <appId>`, then launch | `xcrun simctl terminate booted <appId>`, then launch |
| `browser_snapshot` (screen tree) | `adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml <run>/logs/<step>.xml` | `axe describe-ui --udid $UDID > <run>/logs/<step>.json` |
| tap | `adb shell input tap X Y`. X and Y are **pixels**: the centre of the node's `bounds` in the XML. | `axe tap --label "<label>" --udid $UDID`, or `axe tap -x X -y Y --udid $UDID` (points, from `frame`) |
| type | `adb shell input text "QA-TEST%sname"` (`%s` is a space; quote special characters) | `axe type 'QA-TEST name' --udid $UDID` |
| scroll / swipe | `adb shell input swipe X1 Y1 X2 Y2 300` | `axe swipe --start-x X1 --start-y Y1 --end-x X2 --end-y Y2 --udid $UDID` |
| back / home | `adb shell input keyevent BACK` / `HOME` | `axe button home --udid $UDID` (iOS has no back button; use the app's back control or swipe from the left edge) |
| open a deep link | `adb shell am start -W -a android.intent.action.VIEW -d "<url>" <appId>` | `xcrun simctl openurl booted "<url>"` |
| `browser_screenshot` | `adb exec-out screencap -p > <run>/screenshots/<name>.png` | `xcrun simctl io booted screenshot <run>/screenshots/<name>.png` |
| `browser_layout_check` | Take the screen tree and a screenshot of the same moment, then `node ${CLAUDE_SKILL_DIR}/scripts/mobile-layout-audit.mjs android <step>.xml --density $DENSITY --screenshot <step>.png` | Same: `node ${CLAUDE_SKILL_DIR}/scripts/mobile-layout-audit.mjs ios <step>.json --screenshot <step>.png` |
| `browser_logs` | `adb logcat -d -t 500 '*:E'` (keep lines from the app's process) | `xcrun simctl spawn booted log show --last 2m --style compact --predicate 'process == "<AppName>"'` |
| video | Start `adb shell screenrecord /sdcard/<id>.mp4 &`. Stop with `adb shell pkill -INT screenrecord`, then `adb pull /sdcard/<id>.mp4 <run>/videos/`. It's limited to 3 minutes. | Start `xcrun simctl io booted recordVideo --codec=h264 <run>/videos/<id>.mp4 &`. Stop with `kill -INT <pid>`. |

**Finding elements:** use the screen tree, matching on text, `content-desc`/`AXLabel` or `resource-id`/`AXUniqueId`. Don't guess positions from screenshots. After each meaningful action, take a screenshot and look at it.

**Layout checks:** the audit prints `{ unit, screen, issues }` in dp (Android) or pt (iOS). It checks:
- off-screen content
- content too close to the screen edge
- tap targets under 48dp (Android) or 44pt (iOS)
- unlabeled controls
- overlap
- uneven spacing and misalignment between siblings
- cut-off text (with `--screenshot`): `text-truncated` when the screen shows "…" and `text-cut-off` when lines are missing

The issues are measured facts. Each one is a bug unless the screenshot shows it's intended.

**Cut-off text:** the screen tree holds an element's full text even when the screen shows "…" or loses its last lines, so the audit reads the screenshot's text with Apple's text recognition and compares the two. Always pass `--screenshot`, taken right after the tree so both show the same moment. Its `notes` say how many text elements were compared. The first run compiles a small helper (about 40 seconds); after that each check takes well under a second. It needs macOS with Xcode or the Command Line Tools; without them the notes say it was skipped, and you check cut-off text in the visual review instead. A cut-off is a bug unless the doc says that text is truncated there and the full text can be reached (a detail screen, an expand control).

**Screen sizes:** truncation depends on the screen. Text that wraps on a large phone can be cut on a smaller one. For layout and long-text cases, also run on a small device (for example iPhone SE / iPhone 16e, or a small Android emulator) if one is available, and list the devices in the report.

## 5. Mobile test cases to add (Step 4)

Add the ones that fit the feature, and put the device back the way it was afterwards:

- **Keyboard:** does it cover the input or the submit button? Can you get past it?
- **Android back button:** in the middle of a flow, and on a dialog.
- **Dark mode:** `adb shell cmd uimode night yes` / `xcrun simctl ui booted appearance dark`. Reset with `no` / `light`.
- **Large text:** `adb shell settings put system font_scale 1.3` / `xcrun simctl ui booted content_size extra-extra-extra-large`. Reset with `1.0` / `large`.
- **Rotation (Android):** `adb shell settings put system accelerometer_rotation 0 && adb shell settings put system user_rotation 1`. Reset with `user_rotation 0`.
- **Permissions:** deny, then grant. Reset with `adb shell pm revoke <appId> <permission>` / `xcrun simctl privacy booted reset all <appId>`.
- **Backgrounding:** press HOME, relaunch, and check the state is kept.
- **Deep links** into the feature.
- **Offline (Android):** `adb shell svc wifi disable && adb shell svc data disable`. Turn both back on afterwards.

## 6. Saving and reporting

- **Specs (Step 7):** mobile runs don't have an automated replay yet. Write `specs/<feature>.<platform>.md` with each passing case as numbered steps (element labels, not coordinates) and its expected result.
- **Report (Step 9):** list each platform with its device and OS version, the app version (`adb shell dumpsys package <appId> | grep versionName` / the app's Info.plist), and the build file used.
- **When done:** leave the emulator or simulator running only if the user wants it. Otherwise shut it down: `adb emu kill` / `xcrun simctl shutdown "<device>"`.
