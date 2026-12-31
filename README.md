# QA agent

An AI tester for web, Android and iOS apps, for Claude Code and other AI coding agents that support [Agent Skills](https://agentskills.io) (Codex, Cursor, Gemini CLI, GitHub Copilot, …). It reads your spec and code, writes the test cases, runs them on the real app, and reports bugs with steps and screenshots.

## Quick start

In your terminal, with [Claude Code](https://code.claude.com/docs) installed:

```bash
claude plugin marketplace add AkshayAshokCode/qa-agent
claude plugin install qa-agent@qa-agent
```

Restart Claude Code, open your project, and ask:

> test checkout on this app

It works out the product and platforms, asks you to confirm, and starts. For mobile, ask "am I ready for mobile testing?" first. Using another agent, or something went wrong? See [Install](#install).

**Jump to:** [How it works](#how-it-works) · [What it catches](#what-it-catches) · [Real example](#example-reps) · [Example report](#what-you-get) · [Install](#install) · [Mobile](#platforms) · [Cost](#effort-and-cost) · [Product file](#product-fields) · [Safety](#safety-cli) · [FAQ](#faq)

## How it works

Give it a product and a feature and it:

1. **Asks what to test on and how hard to think:** the platforms (web, Android, iOS; it suggests the ones the feature ships on; the CLI runs web) and the effort level ([below](#effort-and-cost)).
2. **Learns the feature** from the product's spec, its source code (if you give it access) and by walking through the product, then writes `features/<feature>.md`. If it can't find a spec, it asks you for one (paste it, or save it in `product-docs/`) or offers to write one for you to approve, because every expected result comes from it.
3. **Asks you** whatever is still unclear. Blocking questions wait for your answer; the rest go ahead on stated assumptions. You approve the doc.
4. **Writes test cases:** functional, roles and permissions, layout, long text, error states, accessibility. You approve them.
5. **Checks prerequisites:** sign-in, test data, and which cases are blocked.
6. **Runs the tests** in a real browser, emulator or simulator, each test case in its own sub-agent so long runs stay lean. Layout cases run at every viewport, the rest at one. On every screen it runs **measured layout checks** (overlap, cut-off text, including text that's clipped or cut to a few lines when it should wrap, off-screen content, uneven spacing, misalignment, small tap targets) plus a visual review, and it collects console and network errors. Failures are retried before anything counts as a bug.
7. **Saves the runs as Playwright specs** you can rerun without AI. Confirmed bugs are marked `test.fail()`, so the replay tells you when one gets fixed. Android and iOS cases are saved too, and rerun the same way ([below](#retest-after-a-change)).
8. **Cleans up** the test data it created.
9. **Reports** results per platform, and bugs (each approved by you) with the platforms they reproduce on, steps to reproduce, expected vs actual, screenshots, videos and logs. [Example below](#what-you-get).
10. **Remembers** the app in `app-memory.md` for the next run.

> [!NOTE]
> The agent is an assistant, not a gate. Review its bugs and test cases before acting on them, and point it at staging, not production.

## What it catches

| | Examples |
|---|---|
| **Broken behavior** | A promo code applied twice on a double tap, a form that loses its draft, a wrong total |
| **Lost work** | A timer or unsaved edit that's gone after the system closes the app, a theme change or the back button |
| **Background problems** (mobile) | A timer or voice that stops when you open another app or lock the phone |
| **Destroyed data** | An unrelated file accepted by an import that replaces everything |
| **Late or missing alerts** (mobile) | A notification that arrives minutes late, or never shows while the app is open |
| **Layout, measured** | Overlaps, cut-off text, numbers split over two lines, small tap targets, content off the screen |
| **Accessibility basics** | Controls with no label, or named only "‹" or "+" |

### Example: Reps

Reps is a workout app for Android and iOS (Kotlin Multiplatform, one shared Compose UI) that logs sets, runs, boxing rounds and timed holds. Two qa-agent runs, 55 test cases in all, reported **30 bugs: 1 critical, 4 high, 15 medium and 10 low**. Some of them:

| Severity | What it found | Why it mattered |
|---|---|---|
| Critical | A new routine couldn't be created: the draft was lost when you added an exercise | A main feature didn't work |
| High | Importing an unrelated JSON file wiped all data and said "Imported." | One wrong file and the whole workout history is gone |
| High | A run in progress was lost when Android closed the app or the theme changed | Lost workouts |
| High | The "Rest over" alert came 45 seconds late on a 60-second rest | The timer couldn't be trusted |
| High | The rest timer covered the number pad's Done button | Tapping Done could hit the timer's Skip button instead |
| Medium | iOS: no banner or sound when a rest ended with the app open | The alert was easy to miss |
| Medium | iOS: "102.5" was split over two lines | The weight was hard to read |

Before that, Claude tested the same Android build without qa-agent. It found many of the same bugs, but not the import that wiped the data or the covered Done button. After these runs, everything on the list was fixed except the placeholder app icon.

It isn't perfect: it missed a running hold timer that jumped to another set when you tapped that set. That kind of check is now a standard test case.

### Mobile layout checks you can act on

They separate measured `issues` from things to `review`, group repeats into one issue, skip system keys and whatever is behind a dialog, and warn when a screenshot is blank instead of calling it clean. On 56 saved iOS screens from Reps, version 0.3 cut the list from 1,053 issues to 8, plus 11 to review.

## Install

### Claude Code (recommended)

Install it as a plugin. Run these in your **terminal**:

```bash
claude plugin marketplace add AkshayAshokCode/qa-agent
claude plugin install qa-agent@qa-agent
```

Or type them in the **Claude Code chat** in the terminal app, with a slash: `/plugin marketplace add AkshayAshokCode/qa-agent`, then `/plugin install qa-agent@qa-agent`. The VS Code extension doesn't have `/plugin`, so use the terminal commands there. Then restart Claude Code (in VS Code: **Developer: Reload Window**).

<details>
<summary><code>zsh: command not found: claude</code>?</summary>

The `claude` command isn't installed, or your shell can't find it. Install it, and add its folder to your PATH:

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
claude --version
```

(For bash, use `~/.bashrc` instead of `~/.zshrc`.)
</details>

**Update:** refresh the list, update the plugin, then restart Claude Code:

```bash
claude plugin marketplace update qa-agent
claude plugin update qa-agent@qa-agent
```

### Codex, Cursor, Gemini CLI, GitHub Copilot and other agents

The skill follows the open [Agent Skills](https://agentskills.io) standard, so any agent that reads `SKILL.md` can use it. Install it with the [skills](https://github.com/vercel-labs/skills) CLI (needs Node.js 22.20+), which finds the agents on your machine and puts the skill where each one looks:

```bash
npx skills add AkshayAshokCode/qa-agent -g              # every agent it finds, for your user
npx skills add AkshayAshokCode/qa-agent -g -a codex     # or pick agents: codex, cursor, gemini-cli, github-copilot, …
```

<details>
<summary>Or copy it by hand</summary>

Copy the whole [skills/test-feature/](skills/test-feature/) folder (not just `SKILL.md`: it needs its `references/`, `scripts/` and `assets/`) into your agent's skills folder:

| Agent | For your user | For one project |
|---|---|---|
| Claude Code | `~/.claude/skills/` | `.claude/skills/` |
| Codex | `~/.agents/skills/` | `.agents/skills/` |
| Cursor | `~/.cursor/skills/` | `.agents/skills/` |
| Gemini CLI | `~/.gemini/skills/` | `.agents/skills/` |
| GitHub Copilot | `~/.copilot/skills/` | `.agents/skills/` |

```bash
git clone https://github.com/AkshayAshokCode/qa-agent
cp -r qa-agent/skills/test-feature ~/.agents/skills/      # e.g. for Codex
```
</details>

### What works where

| | Claude Code | Other agents |
|---|---|---|
| The workflow, test cases, report, layout checks, mobile | ✅ | ✅ |
| Pick-an-option questions | ✅ | If the agent has a multiple-choice question tool; otherwise numbered questions in chat |
| One sub-agent per test case | ✅ | If the agent has sub-agents; otherwise cases run one after another |
| Web testing | Needs a browser tool, e.g. Claude in Chrome | Needs a browser tool, e.g. a Playwright MCP server |
| Effort level per run | ✅ | If the agent lets you set its reasoning level |
| Tested | ✅ | Not yet: follows the standard, but hasn't been run in each agent. [Issues](https://github.com/AkshayAshokCode/qa-agent/issues) welcome. |

The [CLI](#install-the-cli) runs on its own, without any of these agents, but only with Claude: it's built on the Claude Agent SDK.

### Use it

Ask your agent, e.g. "test checkout on my-app" or "test this app on Android". In Claude Code you can also run `/qa-agent:test-feature <product> <feature>`. If you don't name a product, it assumes the one your session is about (what you've been discussing, or the repo you're in), works out the platforms from its code (Gradle → Android, Xcode project → iOS, a web framework → web), and asks you to confirm both before it starts. The first time it sees a product, it sets it up with you.

## What you get

At the end of a run, a summary in chat and a full `report.md`:

> **Checkout: tested on web, Android and iOS**
>
> | | Web | Android | iOS |
> |---|---|---|---|
> | Pass | 21 | 22 | 21 |
> | Fail | 2 | 1 | 2 |
> | Flaky | 1 | 0 | 0 |
> | Blocked | 0 | 1 | 1 |
> | Unclear | 1 | 1 | 1 |
>
> **Top bugs (approved by you):**
> 1. **High, all platforms:** tapping "Apply" twice quickly applies the promo code twice. The server accepts both requests.
> 2. **High, iOS:** the keyboard covers "Continue" on the address step.
> 3. **Medium, web (390px):** the order summary overlaps the "Pay" button by 14px (measured).
>
> **Needs your answer:** should the promo code stay applied after leaving checkout?
> **Blocked:** Android Google Pay (no Google Play on the emulator image).
> Report: `~/.qa-agent/output/my-app/runs/2026-12-06T15-02-11-checkout/report.md`

The report has an environment table (browser and viewports, device and OS, app build per platform), the counts per platform, each bug once with the platforms it reproduced on and evidence for each, measured and visual layout issues, console and network errors, questions for the product owner, flaky and blocked cases, test data left behind, and suggested doc updates.

## Platforms

| Platform | Runs on | Plugin | CLI |
|---|---|---|---|
| Web | A browser, at phone and desktop sizes | ✅ | ✅ |
| Android | The Android emulator | ✅ | Not yet |
| iOS | The iOS simulator (Mac only) | ✅ | Not yet |

### Mobile prerequisites

Before a mobile run, the agent gets you to "ready" step by step:

1. It checks **your machine** (SDKs, emulator or simulator, the control tools) and **your app** (the app ID, a build that matches it and is a simulator build for iOS, the device). It also warns you when the build, or the app on the device, is older than your code.
2. It shows what's ready, what's missing, what to do about each item, and who does it: the agent with your yes, or you.
3. It works through the list with you and checks again until everything is ready.

Nothing is installed without your yes. You can also just ask "am I ready for mobile testing?"

To run the same check yourself, from a clone of this repo:

```bash
npm run doctor -- android --target <product>     # or ios / all; leave out --target to check only the machine
```

| Need | Android | iOS (Mac only) |
|---|---|---|
| Runs the app | [Android Studio](https://developer.android.com/studio) (SDK + Emulator) and an emulator device. Use a Google Play image if the app has Google sign-in. | Xcode (Mac App Store), an iOS runtime and a simulator |
| Controls the app | adb (comes with the SDK) | [AXe](https://github.com/cameroncooke/AXe): `brew install cameroncooke/axe/axe` |
| Layout checks | Node.js 18+ | Node.js 18+ |
| The app | A staging/debug `.apk` (or a command to build one) | A simulator `.app` built with `-sdk iphonesimulator`. App Store/TestFlight builds don't run on the simulator. |

Add the app to the product file under `mobile` (see [the example](skills/test-feature/assets/target-example.json), or [this one](skills/test-feature/assets/target-example-offline.json) for an app with no server or sign-in): `appId`, and either `app` (the build file) or `buildCommand`. The build must point at staging: requests from a native app can't be blocked by network rules, so this is the production safeguard.

### Mobile tools on their own

The mobile scripts are plain Node with no dependencies, so you can also use them without an agent. From a clone, with an emulator or simulator running:

```bash
cd skills/test-feature/scripts
node mobile-ui.mjs android list                  # what's on screen, with tap points
node mobile-ui.mjs android tap "Save" --scroll 8 # tap by name, scrolling down to it
node mobile-ui.mjs android wait "Saved"          # wait for a text
node mobile-ui.mjs android front                 # open another app over yours (also: lock, freeze, doze)
node mobile-ui.mjs ios shot screen.png           # screenshot; fails if it's blank
node mobile-ui.mjs android kill com.example.app  # end the app like the system does, to test lost state

adb shell uiautomator dump /sdcard/ui.xml && adb pull /sdcard/ui.xml
node mobile-layout-audit.mjs android ui.xml --density 420   # your device's value: adb shell wm density
```

Save an app's data and the phone's theme, text size and rotation, and put them back exactly (Android needs a debug build):

```bash
node mobile-state.mjs android save my-backup --app com.example.app
node mobile-state.mjs android restore my-backup --app com.example.app
```

Add `--screenshot screen.png` to the audit to check for cut-off text too (macOS).

### Retest after a change

Ask for it ("retest my-app"), or rerun the saved Android and iOS cases yourself, without AI:

```bash
npm run replay:mobile -- android my-app                 # or ios; --only TC-07,BUG-35 for some of them
```

It saves the app's data first and puts it back at the end, runs a failed case again before it counts, tells you which known bugs are fixed, and refuses to tap anything on the risky list. The format of a saved case is in [mobile.md](skills/test-feature/references/mobile.md).

### What the mobile checks cover

On mobile the agent uses the same workflow, with measured layout checks run on the screen's element tree (tap targets 48dp on Android and 44pt on iOS, overlap, off-screen, edge crowding, unlabeled and symbol-only controls, spacing, alignment), plus cut-off text and numbers broken over two lines: it reads the text actually shown on the screenshot (Apple's text recognition, macOS) and compares it with the full text in the tree. It also adds device cases such as the keyboard, back button, dark mode, large text, rotation, permissions, deep links, the app in the background (another app open, phone locked, frozen or ended by the system), and when notifications really arrive. Details: [skills/test-feature/references/mobile.md](skills/test-feature/references/mobile.md).

## Effort and cost

Effort is how deeply the model thinks on each step. The agent asks for it at the start of every run (CLI: `--effort <level>` skips the question). If you pick `low` or `medium`, it tells you what that gives up and asks you to confirm, and the report states the level, noting that a clean result below `high` is weaker evidence.

| Level | Use it for |
|---|---|
| `low` | A quick smoke test of a simple feature. Cheapest. |
| `medium` | Routine checks. May miss subtle bugs. |
| `high` | Real testing. **Recommended**, and the default. |
| `xhigh` | Tricky flows: payments, permissions, complex state. Costs noticeably more. |
| `max` | The most thorough and the most expensive. |

What a run costs depends on the feature's size, the model and the effort. For reference, TodoMVC's "add and complete a todo" (24 test cases, web, all run) cost **$0.52** on Haiku at `high` effort, in about 20 minutes. The default model, Opus, costs more per token, so expect a higher figure there; check `usage.json` after your first run. CLI runs stop at `limits.maxBudgetUsd` ($15 by default) and save `usage.json` with the cost, turns and tokens per model. As a skill, the run uses your agent's own usage.

To keep cost down without testing less, each test case runs in a fresh sub-agent (so screenshots don't pile up in one long conversation), identical screenshots aren't sent to the model twice, page trees can be narrowed to one region, and only layout cases run at every viewport.

## Skill or CLI

| | Skill (in Claude Code or another agent) | CLI (`npm run qa`) |
|---|---|---|
| Install | One or two commands, nothing to build ([above](#install)) | Clone, `npm install` ([below](#install-the-cli)) |
| Browser | The agent's own browser tool (e.g. Claude in Chrome) | Its own Playwright browser |
| Safety rules | Instructions the agent follows | Enforced in code: production blocked at the network level, risky clicks need your yes, file access sandboxed |
| Videos, layout overlay, replay | Depends on the agent's browser | Built in |

Both use the same workflow ([workflow.md](skills/test-feature/references/workflow.md)) and the same data folder, so you can switch between them.

## Install the CLI

```bash
git clone https://github.com/AkshayAshokCode/qa-agent && cd qa-agent
npm install
npx playwright install chromium
npm run init                    # add a product: URL, production URL to block, code, sign-in, notes
npm run login -- <product>      # only if it needs sign-in: sign in once with a TEST account
```

Claude access comes from your Claude Code login, or set `ANTHROPIC_API_KEY`.

```bash
npm run qa -- <product> "<feature>"                         # asks about videos and effort
npm run qa -- <product> "Checkout" --record failures --effort high --headed
npm run replay -- <product>                                 # rerun saved specs, no AI
npm run targets                                             # list your products
npm run doctor                                              # check mobile testing prerequisites
```

To use a clone as a Claude Code skill without the plugin system, run `npm run install-skill`; then `/qa-agent <product> <feature>` works in any session. This copies the skill folder, so rerun it after you pull changes. For the plugin, see [Update](#claude-code-recommended).

## Your data (`~/.qa-agent`)

Nothing about your products lives in this repo. Everything is in `~/.qa-agent` (set `QA_HOME` to move it), so updates never touch it:

| Path | What |
|---|---|
| `targets/<product>.json` | One file per product ([example](skills/test-feature/assets/target-example.json)) |
| `.env` | Secrets that targets reference as `"env:NAME"` |
| `.auth/` | Saved sign-ins from `npm run login`. Treat them like passwords. |
| `workspace/<product>/` | Product code cloned from `repo.url` |
| `qa.config.json` | Optional overrides for [the defaults](skills/test-feature/assets/qa.config.json): model, default effort, budget, viewports, risky words |
| `output/<product>/` | `product-docs/` (specs you gave it), `features/`, `test-cases/`, `specs/`, `snapshots/` (app data that saved mobile cases start from), `app-memory.md`, and `runs/<time>-<feature>/` with the report, screenshots, videos, logs, test data and `usage.json` (cost, turns and tokens per model) |

### Product fields

| Field | What it's for |
|---|---|
| `baseUrl` | Where to test: staging or a preview |
| `productionUrls` | Blocked unless a run passes `--allow-production` |
| `repo` | `{ "url": … }` is cloned into `workspace/<product>`; `{ "path": … }` uses a local folder. Optional, but the agent finds more with the code. |
| `docs` | Docs to start from (`init` finds them) |
| `auth` | `none`, or `saved-session` with `loginPath` and how users sign in |
| `extraHeaders` | Sent only to the app's own origin, e.g. a staging protection bypass. `"env:NAME"` reads from `.env`. |
| `riskyActions` | Extra words that make a click need your yes, on top of the global list |
| `safeActions` | Words from the global risky list that are harmless in this product (e.g. "finish" in a workout app), so they don't stop to ask |
| `backend` | `"none"` for an app with no server: skips the staging question |
| `notes` | Anything the tester should know: test accounts, areas to avoid |

## Safety (CLI)

- Production URLs are blocked at the network level. `--allow-production` makes you type "production" to confirm.
- Clicks on risky actions (delete, pay, send, notify, publish, leave, …) need your yes in the terminal.
- The agent can read only the product's code and its own output folder, and can write only to its output folder. It can never read `.env`, `.auth/` or key files, and it has no shell.
- It never types credentials; it uses the saved session.
- Each run is capped by `limits.maxBudgetUsd` and `limits.maxTurns` (override per run with `QA_MAX_BUDGET_USD` / `QA_MAX_TURNS`; `QA_MODEL` picks another model).

As a skill, the same rules are written into it, but the agent follows them rather than code enforcing them.

## What's inside

| Path | What |
|---|---|
| [skills/test-feature/](skills/test-feature/) | The skill, self-contained: everything an agent needs is in this folder |
| [SKILL.md](skills/test-feature/SKILL.md) | Maps the workflow onto the agent's own tools |
| [references/workflow.md](skills/test-feature/references/workflow.md), [references/test-runner.md](skills/test-feature/references/test-runner.md) | The workflow and the per-test-case runner, used by both the skill and the CLI |
| [references/mobile.md](skills/test-feature/references/mobile.md) | Mobile setup and the adb / AXe tool mapping |
| [scripts/](skills/test-feature/scripts/) | `layout-audit.js` (measured layout checks, run inside the page), `mobile-check.sh` (prerequisites), `mobile-layout-audit.mjs` (mobile layout checks), `mobile-ui.mjs` (reads, taps and backgrounds a mobile app by name), `mobile-state.mjs` (saves and restores app data and phone settings), `mobile-replay.mjs` (reruns saved mobile cases), their helpers `mobile-device.mjs`, `mobile-tree.mjs` and `png.mjs`, and `screen-text.swift` (reads the text shown on a screenshot) |
| [tests/](tests/) | Made-up screens with planted bugs that measure the mobile layout checks, and tests for the retest and backup logic (`npm test`) |
| [assets/](skills/test-feature/assets/) | `qa.config.json` (default settings) and `target-example.json` (an example product file) |
| [src/](src/) | The CLI: [agent.ts](src/agent.ts) (Claude Agent SDK), [tools.ts](src/tools.ts), [browser.ts](src/browser.ts), and [prompt.ts](src/prompt.ts), which fills in the workflow's placeholders |
| [.claude-plugin/](.claude-plugin/) | Plugin and marketplace manifests |

## Not in v1 yet

Mobile in the CLI (mobile runs work in the skill), Figma comparison, bug tracker integration (Jira/Linear/GitHub), Slack summaries, CI/nightly runs, change-based test selection, test inboxes for email/OTP, and a seeded-bug eval that measures the whole agent (the mobile layout checks have one: `npm test`).

## FAQ

**Does it change my code?** No. It reads the code and writes only to its own data folder.

**Can it run without asking me anything?** Mostly. Tell it to use its own judgment and it skips the approvals and lists its assumptions in the report. Risky clicks, production, sign-in and installs still need your yes.

**It keeps stopping at a harmless button.** Words like "finish" and "complete" are on the risky list. Add the word to `safeActions` in the product file.

**My app has no server, website or sign-in.** Start from [this example](skills/test-feature/assets/target-example-offline.json).

**Can I use a real phone?** Not yet: mobile runs use the Android emulator and the iOS simulator. A few things only show on a real phone, such as whether iOS keeps an app running in the background; the report lists those as not covered.

**The Android screenshots are all white.** Some emulators do that. The agent's screenshot command detects it and uses the emulator's own capture instead; restarting the emulator can also fix it.

## Contributing

Issues and pull requests are welcome. Run `npm test`, `npm run typecheck` and `claude plugin validate .` before opening a PR. For changes to the workflow, include a test run on a public app (e.g. `https://demo.playwright.dev/todomvc`).

## License

[MIT](LICENSE)
