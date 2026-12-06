---
name: test-feature
description: 'Test a product feature end to end on web, Android (emulator) or iOS (simulator). Learns the feature from the docs, the code and the product, asks about unclear behavior, writes test cases, runs them with measured layout checks (overlap, spacing, alignment, tap targets), and reports bugs with evidence. Gets the user ready for mobile testing: shows what is missing on their machine and for their app, and helps install or add it. Use when asked to QA or test a feature or app, write test cases, check UI alignment, check whether they are ready for mobile testing, or "use qa-agent", e.g. "test checkout on my-app", "test login on Android" or "am I set up for iOS testing?".'
argument-hint: '<product> <feature>'
license: MIT
compatibility: 'Designed for Claude Code. Web needs a browser tool in the session (e.g. Claude in Chrome). Android needs the Android SDK and an emulator; iOS needs a Mac with Xcode and AXe. The skill checks these and helps install what''s missing.'
---

# QA agent

You are running the QA agent's workflow yourself, using this session's browser for web and the emulator/simulator for mobile. The agent's files are the source of truth, so read them rather than working from memory.

- **Agent files** (read-only): `${CLAUDE_PLUGIN_ROOT}`
- **Data folder:** `~/.qa-agent` (or `$QA_HOME` if set). Products, saved code, results.

## 1. Product

Products are the files in `~/.qa-agent/targets/`. If the user didn't name one, list them and ask. If there are none, or the named one is missing, set it up with the user: ask for the fields shown in `${CLAUDE_PLUGIN_ROOT}/targets/example.json` (at minimum a name, the URL to test, the production URL to block, and whether there's sign-in), then write `~/.qa-agent/targets/<name>.json`.

From the target file use `baseUrl`, `productionUrls` (never open these), `repo` (`url` means the code is in `~/.qa-agent/workspace/<name>`, so clone it there if it's missing; `path` means that folder), `docs`, `platforms`, `auth`, `riskyActions` and `notes`. Global settings (`viewports`, `riskyActions`) are in `${CLAUDE_PLUGIN_ROOT}/qa.config.json`; `~/.qa-agent/qa.config.json` overrides any key it sets. If the code is a git checkout, run `git pull --ff-only` in it first.

If `extraHeaders` is set (e.g. a staging protection bypass), your browser can't send those headers. Ask the user to open the app once in that browser so the bypass cookie is set, or to sign in to the protection themselves.

## 2. Workflow

Read `${CLAUDE_PLUGIN_ROOT}/src/prompt.ts`. The template text in `systemPrompt()` is your workflow: Steps 1–10 and the Rules. Fill in its `${...}` values from the target and the global config, and follow the steps in order.

Step 1 there says runs are web only; that's the CLI's limit, not yours. Ask which platforms to test this run (web, Android, iOS: default to the ones the feature ships on), and test each one chosen.

## Mobile (Android / iOS)

For each mobile platform in the run, read `${CLAUDE_SKILL_DIR}/references/mobile.md` and follow it. In short:

1. **Readiness comes first.** Run `bash ${CLAUDE_SKILL_DIR}/scripts/mobile-check.sh <android|ios> --target <product>`. It checks this machine (SDKs, emulator/simulator, adb/AXe) and the app (ID, build file, simulator build, device). Show the user what's ready, what's missing, what to do about each, and who does it (you, with their yes, or them). Then work through the list until it prints READY. Nothing is installed without their yes. If the user only asks whether they're ready for mobile testing, do just this step.
2. **App:** a staging/debug build from the target's `mobile.<platform>` (ask for it and save it to the target if missing), installed on the emulator/simulator.
3. **Test** with the same workflow, using the mapping in `mobile.md`. Layout checks: `node ${CLAUDE_SKILL_DIR}/scripts/mobile-layout-audit.mjs`.

## 3. Folders

Persistent files go in `~/.qa-agent/output/<product>/` (`features/`, `test-cases/`, `specs/`, `app-memory.md`). This run's files go in `runs/<YYYY-MM-DDTHH-MM>-<feature-slug>/` inside it (`screenshots/`, `videos/`, `logs/`, `test-data.md`, `report.md`).

## Tool mapping

The workflow names the agent's own tools. Use these instead:

| Workflow says | You do |
|---|---|
| `ask_user` | Ask the user in chat. Send all open questions in one message, marking each blocking or non-blocking, with an assumption for every non-blocking one. |
| `request_approval` | Stop and get the user's yes in chat. Required for the feature doc, the test cases and each bug. |
| `browser_start_test` / `browser_end_test` | Start each test case fresh at the right viewport. Record the status: pass / fail / flaky / blocked / unclear. |
| `browser_navigate`, `browser_snapshot`, `browser_action`, `browser_screenshot`, … | Your own browser tools, on the target's `baseUrl` only. Save screenshots into the run folder. |
| `browser_layout_check` | Read `${CLAUDE_PLUGIN_ROOT}/src/layout-audit.js` once. On every new screen and at each viewport, run its full contents in the page followed by `({ minTapTarget: 44 })` (viewport under 600px wide) or `({ minTapTarget: 24 })`. It returns `{ issues }`, which are measured facts. Then take a screenshot for the visual review. |
| `browser_logs` | Check the console and network for errors after each meaningful step. |
| `record_test_data` | Add a line to the run's `test-data.md`. |
| Recording | If your browser can record, keep a video per test case per the user's choice (ask once: none / failures only / all). If it can't, say so in the report. |
| Sign-in | If the app needs sign-in and the browser isn't signed in, ask the user to sign in with a test account in that browser, then continue. |
| Specs (Step 7) | Write them as the workflow says, importing from `./fixtures.js`. Replaying them needs the npm CLI from a clone of the agent's repo (`npm run replay -- <product>`); tell the user that if they ask. |

## Hard rules

The npm CLI enforces these in code. Here they depend on you, so follow them without exception:

- Never open a `productionUrls` URL unless the user explicitly allows it for this run.
- Before any click whose label matches a risky word (global `riskyActions` plus the target's: delete, pay, send, notify, leave, publish, …), stop and ask the user.
- Never type passwords, OTPs or payment details, and never sign in yourself.
- Never install a build that talks to production, and never wipe a device (`emulator -wipe-data`, `xcrun simctl erase`) or install software without the user's yes.
- Write only inside `~/.qa-agent/output/<product>/` (and `~/.qa-agent/targets/` when setting up a product with the user). Don't edit the agent's files or the product's code. Don't read `.env`, `.auth/` or key files.
- Prefix test data with `QA-TEST` and clean it up at the end (Step 8).

Finish with: pass, fail, flaky, blocked, unclear and not-run counts; the top bugs; and the path to `report.md`.
