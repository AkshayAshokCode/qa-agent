#!/usr/bin/env bash
# Mobile testing readiness: what this machine and this app need before testing
# can start, and how to get each missing piece. Changes nothing.
#
#   mobile-check.sh [android|ios|all] [--target <product name or .json path>]
#
# Without --target only the machine is checked. With it, the app is checked too:
# app ID, build file (and that it matches the app ID / is a simulator build),
# device, and what to confirm with the user.
#
# Lines:  OK <item> — <detail>
#         MISSING <item> — <why>   then   FIX: <step>   and   WHO: agent | you
#         ASK <question for the user>
#         OLD <build or installed app> — <what's newer>   testing it would give results for an old version
#         INFO <detail>
#         ENV NAME=value   exact tool paths to use in later commands (they may not be on PATH)
# Ends with a numbered NEXT STEPS list. Exit 0 when nothing is MISSING.

want="all"; target=""
while [ $# -gt 0 ]; do
  case "$1" in
    android|ios|all) want="$1" ;;
    --target) target="$2"; shift ;;
  esac
  shift
done

steps=()   # "who|item|first fix", in the order found
asks=()
ok()   { echo "OK      $1 — $2"; }
info() { echo "INFO    $1"; }
ask()  { echo "ASK     $1"; asks+=("$1"); }
# miss <item> <why> <who: agent|you> <fix>...
miss() {
  local item="$1" why="$2" who="$3"; shift 3
  # Homebrew won't install with outdated Command Line Tools, so that comes first.
  case "$1" in brew\ *) [ -n "$clt_old" ] && [ -z "$clt_added" ] && { clt_added=1; cltMiss; } ;; esac
  echo "MISSING $item — $why"
  for fix in "$@"; do echo "  FIX: $fix"; done
  echo "  WHO: $([ "$who" = agent ] && echo "the agent can do this with your yes" || echo "you")"
  steps+=("$who|$item|$1")
}
has() { command -v "$1" >/dev/null 2>&1; }
env_() { echo "ENV     $1=$2"; }
LONG="[long download: run it in the background and check on it]"

# A Java 17+ home, wherever it is: JAVA_HOME, the system, Android Studio's
# bundled one, or Homebrew's (which isn't put on PATH).
findJava() {
  local h
  for h in "$JAVA_HOME" "$(/usr/libexec/java_home -v 17+ 2>/dev/null)" \
           "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
           /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk@17 /opt/homebrew/opt/openjdk \
           /usr/local/opt/openjdk@21 /usr/local/opt/openjdk@17 /usr/local/opt/openjdk; do
    [ -n "$h" ] && [ -x "$h/bin/java" ] && "$h/bin/java" -version 2>&1 | grep -qE 'version "(1[7-9]|[2-9][0-9])' && { echo "$h"; return; }
  done
}
expand() { case "$1" in "~"|"~/"*) echo "$HOME${1#\~}" ;; *) echo "$1" ;; esac; }

arch="$(uname -m)"
[ "$arch" = "arm64" ] && abi="arm64-v8a" || abi="x86_64"
image="system-images;android-36;google_apis_playstore;$abi"

# A bare product name means ~/.qa-agent/targets/<name>.json.
if [ -n "$target" ] && [ ! -f "$target" ] && [ -f "${QA_HOME:-$HOME/.qa-agent}/targets/$target.json" ]; then
  target="${QA_HOME:-$HOME/.qa-agent}/targets/$target.json"
fi
if [ -n "$target" ] && [ ! -f "$target" ]; then
  echo "Product file not found: $target" >&2; exit 2
fi
# Reads one field of the product file: field <platform> <key>
field() {
  [ -n "$target" ] && has node || return 0
  node -e '
    const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const [p, k] = process.argv.slice(2);
    const m = (t.mobile ?? {})[p];
    const v = k === "section" ? (m ? "yes" : "") : k === "auth" ? t.auth?.type : k === "backend" ? t.backend : k === "code" ? (m?.repo?.path ?? m?.repo?.url ?? t.repo?.path ?? t.repo?.url ?? "") : k === "ownrepo" ? (m?.repo ? "yes" : "") : m?.[k];
    if (v) process.stdout.write(String(v));
  ' "$target" "$1" "$2" 2>/dev/null
}
product="$( [ -n "$target" ] && basename "$target" .json )"
# Where the app's code is: a cloned repo lives in workspace/<product> (or
# workspace/<product>-<platform> when the platform has its own repo).
codeDir() {
  local c own; c="$(field "$1" code)"; own="$(field "$1" ownrepo)"
  case "$c" in "") ;; http*|git@*) echo "${QA_HOME:-$HOME/.qa-agent}/workspace/$product${own:+-$1}" ;; *) expand "$c" ;; esac
}

# checkFresh <platform> <.apk or .app> <buildCommand>: is the build newer than the code?
# Compares file times, not commits, so building first and committing later is fine.
# Leaves out docs, tests and the other platform's folders.
checkFresh() {
  local code newest; code="$(codeDir "$1")"
  [ -n "$code" ] && [ -d "$code" ] && has node && git -C "$code" rev-parse --git-dir >/dev/null 2>&1 || return 0
  newest="$(git -C "$code" ls-files -z -co --exclude-standard 2>/dev/null | node -e '
    const fs = require("fs"), path = require("path");
    const [code, platform, build] = process.argv.slice(1);
    const other = platform === "android" ? /(^|\/)(ios|iosApp|[a-z]*ios[A-Z]\w*Main|iosMain|web|wasmJsMain|jsMain)\// : /(^|\/)(android|androidApp|androidMain|web|wasmJsMain|jsMain)\//;
    const skip = /(^|\/)(docs?|tests?|__tests__|androidTest|\w*Test|\.github|\.claude|\.idea|\.vscode)\/|\.(md|txt)$|(^|\/)(LICENSE|\.gitignore)$/i;
    // An .app is a folder, and which file holds the code differs: take its newest one.
    const newestIn = (f) => { const s = fs.lstatSync(f); return s.isDirectory() ? Math.max(0, ...fs.readdirSync(f).map((n) => newestIn(path.join(f, n)))) : s.mtimeMs; };
    const built = newestIn(build);
    let last = null, n = 0;
    for (const f of fs.readFileSync(0, "utf8").split("\0").filter(Boolean)) {
      if (skip.test(f) || other.test(f)) continue;
      let t; try { const s = fs.lstatSync(path.join(code, f)); if (!s.isFile()) continue; t = s.mtimeMs; } catch { continue; }
      if (t > built) { n++; if (!last || t > last.t) last = { f, t }; }
    }
    if (last) process.stdout.write(`${n} file(s) changed after it was built, the latest ${last.f} at ${new Date(last.t).toLocaleString()}`);
  ' "$code" "$1" "$2" 2>/dev/null)"
  if [ -n "$newest" ]; then
    echo "OLD     Build — $newest"
    ask "$([ "$1" = ios ] && echo iOS || echo Android): the build is older than the code. Rebuild it first${3:+ ($3)}? Otherwise the results are for the old version."
  else ok "Build is up to date" "no code changed since it was built"; fi
}
# installedState <platform> <appId> <device name> <same|different|missing>
installedState() {
  case "$4" in
    same) ok "Installed app" "$2 on $3 is this build" ;;
    different) echo "OLD     Installed app — $2 on $3 isn't this build file. The agent installs the current build over it, which keeps the app's data." ;;
    missing) info "$2 isn't installed on $3 yet; the agent installs it." ;;
  esac
}

# checkBuild <platform> <buildCommand>: is the code it builds from available?
checkBuild() {
  local code src; code="$(codeDir "$1")"; src="$(field "$1" code)"
  if [ -n "$code" ] && [ -d "$code" ]; then ok "Build command" "$2 (in $code; the agent asks before building)"
  elif [ -z "$src" ]; then miss "App code" "buildCommand needs the app's code, and no repo is set" you "Add mobile.$1.repo (a git URL or a folder)"
  else case "$src" in
    http*|git@*) ok "Build command" "$2 (the agent clones $src first, then asks before building)" ;;
    *) miss "App code" "$code doesn't exist" you "Fix mobile.$1.repo.path, or clone the app's code there" ;;
  esac; fi
}

# Command Line Tools older than Xcode (e.g. CLT 16 with Xcode 26) make Homebrew refuse to install.
clt_old=""; clt_added=""
if [ "$(uname)" = "Darwin" ]; then
  clt="$(pkgutil --pkg-info=com.apple.pkg.CLTools_Executables 2>/dev/null | awk '/^version:/ {print $2}')"
  xc="$(xcodebuild -version 2>/dev/null | awk 'NR==1 {print $2}')"
  [ -n "$clt" ] && [ -n "$xc" ] && [ "${clt%%.*}" -lt "${xc%%.*}" ] && clt_old="$(echo "$clt" | cut -d. -f1-2)"
fi
cltMiss() {
  miss "Command Line Tools update" "they're version $clt_old but Xcode is $xc, and Homebrew refuses to install until they match" you \
    "System Settings → General → Software Update → install \"Command Line Tools for Xcode ${xc%%.*}\"" \
    "If none is offered, in Terminal: sudo rm -rf /Library/Developer/CommandLineTools && sudo xcode-select --install"
}

echo "== Shared"
if has node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; then
  ok "Node.js" "$(node --version) (runs the layout checks)"
else
  miss "Node.js 18+" "runs the layout checks" agent "brew install node"
fi
if [ "$(uname)" = "Darwin" ]; then
  if has brew; then ok "Homebrew" "$(brew --version | head -1)"
    [ -n "$clt_old" ] && info "Command Line Tools $clt_old are older than Xcode $xc; Homebrew installs will fail until they're updated."
  else miss "Homebrew" "installs the other tools" you "Install it from https://brew.sh (run the command shown there in Terminal)"; fi
fi

# ---------------- Android
if [ "$want" = "all" ] || [ "$want" = "android" ]; then
  echo "== Android: this machine"
  sdk=""
  for d in "$ANDROID_HOME" "$ANDROID_SDK_ROOT" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    [ -n "$d" ] && [ -d "$d" ] && { sdk="$d"; break; }
  done
  if [ -n "$sdk" ]; then ok "Android SDK" "$sdk"
  else
    miss "Android Studio (SDK + Emulator)" "runs Android apps on this machine (~1 GB)" agent \
      "brew install --cask android-studio $LONG" \
      "Then open Android Studio once and finish its setup wizard (you do this; it downloads the SDK)"
  fi

  adb="$(command -v adb || echo "$sdk/platform-tools/adb")"
  if [ -x "$adb" ]; then ok "adb" "$adb (taps, typing, screenshots, screen tree)"
  else miss "adb" "controls the emulator" agent "brew install --cask android-platform-tools"; fi

  emulator="$sdk/emulator/emulator"
  sdkmanager="$(ls "$sdk"/cmdline-tools/*/bin/sdkmanager 2>/dev/null | head -1)"
  avdmanager="$(ls "$sdk"/cmdline-tools/*/bin/avdmanager 2>/dev/null | head -1)"
  aapt2="$(ls "$sdk"/build-tools/*/aapt2 2>/dev/null | tail -1)"
  avds=""
  [ -x "$emulator" ] && avds="$("$emulator" -list-avds 2>/dev/null | grep -v '^INFO')"

  # Installing the emulator or a device image goes through sdkmanager, which
  # needs the command-line tools, Java, and accepted licenses.
  if [ -n "$sdk" ] && { [ ! -x "$emulator" ] || [ -z "$avds" ]; }; then
    jhome="$(findJava)"
    if [ -z "$sdkmanager" ] || [ -z "$avdmanager" ]; then
      miss "Android SDK command-line tools" "needed to install the emulator and create a device" you \
        "Android Studio → Settings → Languages & Frameworks → Android SDK → SDK Tools → tick \"Android SDK Command-line Tools\" → Apply"
    fi
    if [ -n "$jhome" ]; then ok "Java 17+" "$jhome (for the SDK tools)"
    else miss "Java 17+" "the SDK tools need it" agent "brew install openjdk@17   (then rerun this check: it prints the exact commands with JAVA_HOME set)"; fi
    sm="JAVA_HOME=\"${jhome:-<java home>}\" \"${sdkmanager:-sdkmanager}\""
    am="JAVA_HOME=\"${jhome:-<java home>}\" \"${avdmanager:-avdmanager}\""
    if [ -f "$sdk/licenses/android-sdk-license" ]; then ok "SDK licenses" "accepted"
    else
      miss "Android SDK licenses" "sdkmanager won't download anything until they're accepted, and accepting them is your decision" you \
        "Read them: $sm --licenses   (shows each license and asks)" \
        "If you agree, the agent can run: yes | $sm --licenses"
    fi
    [ -x "$emulator" ] || miss "Android Emulator" "runs the app" agent "$sm \"emulator\" $LONG"
    if [ -z "$avds" ]; then
      miss "Emulator device" "nothing to run the app on (~1.5 GB)" agent \
        "$sm \"$image\" $LONG" \
        "echo no | $am create avd -n QA_Pixel -k \"$image\" -d pixel_9"
    fi
  elif [ -x "$emulator" ]; then
    ok "Android Emulator" "$emulator"
  fi
  while read -r avd; do
    [ -z "$avd" ] && continue
    dir="$(grep '^path=' "$HOME/.android/avd/$avd.ini" 2>/dev/null | cut -d= -f2-)"
    if grep -q 'PlayStore.enabled *= *true' "$dir/config.ini" 2>/dev/null; then ok "Emulator device" "$avd (has Google Play)"
    else ok "Emulator device" "$avd (no Google Play: Google sign-in won't work on it)"; fi
  done <<< "$avds"

  # The product's own device if it's running, otherwise the first emulator. Never a real
  # phone: those are only listed.
  running=""; wanted="$(field android device)"
  if [ -x "$adb" ]; then
    for s in $("$adb" devices 2>/dev/null | awk 'NR>1 && $2=="device" {print $1}'); do
      case "$s" in emulator-*) ;; *) info "$s is connected too and may be a real phone; it isn't used unless you ask for it."; continue ;; esac
      name="$("$adb" -s "$s" emu avd name 2>/dev/null | head -1 | tr -d '\r')"
      if [ -n "$wanted" ] && [ "$name" = "$wanted" ]; then running="$s"; break; fi
      [ -z "$running" ] && [ -z "$wanted" ] && running="$s"
      [ -n "$wanted" ] && info "$s ($name) is running, but the product file says $wanted."
    done
  fi
  [ -n "$running" ] && { ok "Running" "$running"; env_ ANDROID_SERIAL "$running"; } || info "No emulator to use is running yet; the agent starts one when testing begins."
  [ -x "$adb" ] && env_ ADB "$adb"
  [ -x "$emulator" ] && env_ EMULATOR "$emulator"
  [ -n "$aapt2" ] && env_ AAPT2 "$aapt2"

  if [ -n "$target" ]; then
    echo "== Android: the app ($target)"
    if [ -z "$(field android section)" ]; then
      miss "App details" "the product file has no mobile.android section" you \
        "Tell the agent the app's package name (e.g. com.example.app.staging) and where the staging build comes from (an .apk file, or the command that builds it); it adds them to the product file"
    else
      appId="$(field android appId)"; app="$(expand "$(field android app)")"; build="$(field android buildCommand)"; device="$(field android device)"
      [ -n "$appId" ] && ok "Package name" "$appId" || miss "Package name" "mobile.android.appId is empty" you "Add the app's package name, e.g. com.example.app.staging"
      if [ -n "$app" ] && [ -f "$app" ]; then
        case "$app" in
          *.apk)
            pkg="$( [ -x "$aapt2" ] && "$aapt2" dump packagename "$app" 2>/dev/null )"
            if [ -n "$pkg" ] && [ -n "$appId" ] && [ "$pkg" != "$appId" ]; then
              miss "Matching build" "$app is $pkg, not $appId" you "Point mobile.android.app at the build for $appId, or correct appId"
            else ok "Build file" "$app${pkg:+ ($pkg)}"; checkFresh android "$app" "$build"; fi ;;
          *.aab) miss "Installable build" "$app is an .aab (Play upload bundle); the emulator needs an .apk" you "Build an APK (e.g. ./gradlew assembleDebug) or ask for one" ;;
          *) miss "Installable build" "$app isn't an .apk" you "Point mobile.android.app at an .apk" ;;
        esac
      elif [ -n "$build" ]; then
        [ -n "$app" ] && info "Build file $app doesn't exist yet; the agent builds it."
        checkBuild android "$build"
      else
        nobuild="there's no buildCommand"; [ -n "$app" ] && nobuild="$app doesn't exist and $nobuild"
        miss "A build of the app" "$nobuild" you \
          "Get a staging/debug .apk (from your developer or CI) and set mobile.android.app to its path, or set mobile.android.buildCommand"
      fi
      if [ -n "$device" ] && [ -n "$avds" ] && ! grep -qx "$device" <<< "$avds"; then
        miss "Chosen device" "no emulator device named $device" you "Set mobile.android.device to one of: $(paste -sd ',' - <<< "$avds")"
      fi
      if [ -n "$running" ] && [ -n "$appId" ]; then
        there="$("$adb" -s "$running" shell pm path "$appId" 2>/dev/null | head -1 | tr -d '\r' | sed 's/^package://')"
        if [ -z "$there" ]; then installedState android "$appId" "$running" missing
        elif [ -f "$app" ]; then
          [ "$("$adb" -s "$running" shell sha1sum "$there" 2>/dev/null | cut -d' ' -f1)" = "$(shasum "$app" | cut -d' ' -f1)" ] && installedState android "$appId" "$running" same || installedState android "$appId" "$running" different
        else info "$appId is already installed on $running."; fi
      fi
      [ "$(field android backend)" = none ] && info "The product file says this app has no server, so there's no staging build to confirm." || ask "Android: does this build talk to staging (not production)?"
    fi
  fi
fi

# ---------------- iOS
if [ "$want" = "all" ] || [ "$want" = "ios" ]; then
  echo "== iOS: this machine"
  if [ "$(uname)" != "Darwin" ]; then
    miss "A Mac" "the iOS Simulator only runs on macOS" you "Run iOS testing on a Mac"
  else
    if xcode-select -p 2>/dev/null | grep -q '\.app/' && xcodebuild -version >/dev/null 2>&1; then
      ok "Xcode" "$(xcodebuild -version | head -1)"
      if xcrun simctl list runtimes 2>/dev/null | grep -q '^iOS'; then
        ok "iOS runtime" "$(xcrun simctl list runtimes | grep '^iOS' | tail -1 | cut -d' ' -f1-2)"
        sims="$(xcrun simctl list devices available 2>/dev/null | grep -E 'iPhone|iPad' | sed -E 's/^ *//; s/ \([0-9A-F-]{36}\).*//')"
        more=$(( $(wc -l <<< "$sims") - 1 ))
        if [ -n "$sims" ]; then ok "Simulator device" "$(head -1 <<< "$sims")$( [ $more -gt 0 ] && echo " and $more more")"
        else miss "Simulator device" "nothing to run the app on" agent "xcrun simctl create \"QA iPhone\" \"\$(xcrun simctl list devicetypes | grep -m1 -oE 'iPhone [0-9]+ Pro')\""; fi
      else
        miss "iOS runtime" "the simulator needs it (~8 GB)" agent "xcodebuild -downloadPlatform iOS $LONG"
      fi
    elif [ -d /Applications/Xcode.app ]; then
      miss "Xcode set up" "Xcode is installed but not selected" you \
        "In Terminal: sudo xcode-select -s /Applications/Xcode.app/Contents/Developer && xcodebuild -runFirstLaunch"
    else
      miss "Xcode" "includes the iOS Simulator (~15 GB)" you \
        "Install Xcode from the Mac App Store, open it once and accept the license"
    fi
    if has axe; then ok "AXe" "$(axe --version 2>/dev/null | head -1) (taps, typing, screen tree)"; env_ AXE "$(command -v axe)"
    else miss "AXe" "taps, types and reads the screen on the simulator" agent "brew install cameroncooke/axe/axe"; fi
    # The product's own simulator if it's running, otherwise the only one that is.
    # "booted" would pick any of them when several are running.
    wanted="$(field ios device)"
    all="$(xcrun simctl list devices booted 2>/dev/null | grep -E '\(Booted\)' | sed -E 's/^ *//')"
    if [ -n "$wanted" ]; then mine="$(grep -F "$wanted (" <<< "$all" | awk -v w="$wanted (" 'index($0, w) == 1' | head -1)"
    elif [ "$(grep -c . <<< "$all")" -eq 1 ]; then mine="$all"; else mine=""; fi
    booted="$(sed -E 's/ \([0-9A-F-]{36}\).*//' <<< "$mine")"; udid="$(grep -oE '[0-9A-F-]{36}' <<< "$mine" | head -1)"
    if [ -n "$udid" ]; then ok "Running" "$booted ($udid)"; env_ UDID "$udid"
    elif [ -n "$all" ]; then info "Running simulators: $(sed -E 's/ \([0-9A-F-]{36}\).*//' <<< "$all" | paste -sd ',' -)$( [ -n "$wanted" ] && echo "; not the product's own ($wanted), which the agent starts" || echo "; set mobile.ios.device to choose one")."
    else info "No simulator running yet; the agent starts one when testing begins."; fi
  fi

  if [ -n "$target" ] && [ "$(uname)" = "Darwin" ]; then
    echo "== iOS: the app ($target)"
    if [ -z "$(field ios section)" ]; then
      miss "App details" "the product file has no mobile.ios section" you \
        "Tell the agent the app's bundle ID (e.g. com.example.app.staging) and where the simulator build comes from (a .app folder, or the command that builds it); it adds them to the product file"
    else
      appId="$(field ios appId)"; app="$(expand "$(field ios app)")"; build="$(field ios buildCommand)"; device="$(field ios device)"
      [ -n "$appId" ] && ok "Bundle ID" "$appId" || miss "Bundle ID" "mobile.ios.appId is empty" you "Add the app's bundle ID, e.g. com.example.app.staging"
      if [ -n "$app" ] && [ -e "$app" ]; then
        case "$app" in
          *.app)
            plats="$(plutil -extract CFBundleSupportedPlatforms json -o - "$app/Info.plist" 2>/dev/null)"
            bid="$(plutil -extract CFBundleIdentifier raw -o - "$app/Info.plist" 2>/dev/null)"
            if ! grep -q iPhoneSimulator <<< "$plats"; then
              miss "Simulator build" "$app is built for real devices (${plats:-unknown}), so it won't run on the simulator" you \
                "Build for the simulator: xcodebuild ... -sdk iphonesimulator, or ask your developer for a simulator build"
            elif [ -n "$appId" ] && [ -n "$bid" ] && [ "$bid" != "$appId" ]; then
              miss "Matching build" "$app is $bid, not $appId" you "Point mobile.ios.app at the build for $appId, or correct appId"
            else
              ok "Build file" "$app ($bid, simulator build)"
              checkFresh ios "$app" "$build"
            fi ;;
          *.ipa) miss "Simulator build" "$app is an .ipa (device/App Store build); the simulator needs a .app built with -sdk iphonesimulator" you \
                   "Ask your developer for a simulator build, or set mobile.ios.buildCommand" ;;
          *) miss "Simulator build" "$app isn't a .app" you "Point mobile.ios.app at a simulator .app" ;;
        esac
      elif [ -n "$build" ]; then
        [ -n "$app" ] && info "Build file $app doesn't exist yet; the agent builds it."
        checkBuild ios "$build"
        grep -q 'iphonesimulator' <<< "$build" || info "The buildCommand doesn't mention -sdk iphonesimulator; check it makes a simulator build."
      else
        nobuild="there's no buildCommand"; [ -n "$app" ] && nobuild="$app doesn't exist and $nobuild"
        miss "A build of the app" "$nobuild" you \
          "Get a simulator .app build (from your developer or CI) and set mobile.ios.app to its path, or set mobile.ios.buildCommand"
      fi
      if [ -n "$device" ] && ! xcrun simctl list devices available 2>/dev/null | grep -q "^ *$device ("; then
        miss "Chosen device" "no simulator named $device" you "Set mobile.ios.device to one listed by: xcrun simctl list devices available"
      fi
      if [ -n "$udid" ] && [ -n "$appId" ]; then
        there="$(xcrun simctl get_app_container "$udid" "$appId" app 2>/dev/null)"
        if [ -z "$there" ]; then installedState ios "$appId" "$booted" missing
        elif [ -d "$app" ]; then diff -rq "$app" "$there" >/dev/null 2>&1 && installedState ios "$appId" "$booted" same || installedState ios "$appId" "$booted" different
        else info "$appId is already installed on $booted."; fi
      fi
      [ "$(field ios backend)" = none ] && info "The product file says this app has no server, so there's no staging build to confirm." || ask "iOS: does this build talk to staging (not production)?"
    fi
  fi
fi

if [ -n "$target" ] && [ "$(field x auth)" != "none" ] && [ -n "$(field x auth)" ]; then
  ask "Do you have a test account to sign in with on the device? (You sign in; the agent never types passwords.)"
fi

echo
echo "== Next steps"
if [ ${#steps[@]} -eq 0 ]; then
  echo "READY: nothing to install or add."
else
  echo "NOT READY: ${#steps[@]} thing(s) to sort out before mobile testing can start:"
  i=1
  for s in "${steps[@]}"; do
    IFS='|' read -r who item fix <<< "$s"
    echo "  $i. [$([ "$who" = agent ] && echo "agent, with your yes" || echo "you")] $item: $fix"
    i=$((i + 1))
  done
fi
if [ ${#asks[@]} -gt 0 ]; then
  echo "To confirm with the user:"
  for a in "${asks[@]}"; do echo "  - $a"; done
fi
[ -z "$target" ] && echo "(Only the machine was checked. Pass --target <product.json> to check the app too.)"
[ ${#steps[@]} -eq 0 ]
