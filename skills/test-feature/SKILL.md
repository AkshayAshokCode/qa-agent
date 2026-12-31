---
name: test-feature
description: 'Test a product feature end to end on web, Android (emulator) or iOS (simulator). Learns the feature from the docs, the code and the product, asks about unclear behavior, writes test cases, runs them with measured layout checks (overlap, spacing, alignment, tap targets), and reports bugs with evidence. Gets the user ready for mobile testing: shows what is missing on their machine and for their app, and helps install or add it. Retests after a fix by rerunning saved cases. Use when asked to QA or test a feature or app, retest or check fixes, write test cases, check UI alignment, check whether they are ready for mobile testing, or "use qa-agent", e.g. "test checkout on my-app", "test login on Android" or "am I set up for iOS testing?".'
argument-hint: '<product> <feature>'
license: MIT
compatibility: 'Works in any agent that supports Agent Skills (Claude Code, Codex, Cursor, Gemini CLI, …); best in Claude Code. Web needs a browser tool in the session (e.g. Claude in Chrome or a Playwright MCP server). Android needs the Android SDK and an emulator; iOS needs a Mac with Xcode and AXe. The skill checks these and helps install what''s missing. Needs Node.js for the layout checks.'
---

# QA agent

You are running the QA agent's workflow yourself, using this session's browser for web and the emulator/simulator for mobile. The skill's files are the source of truth, so read them rather than working from memory.

- **Skill files** (read-only): every path below that starts with `references/`, `scripts/` or `assets/` is inside this skill's folder, the folder this `SKILL.md` is in. Turn it into a full path before you read or run it.
- **Data folder:** `~/.qa-agent` (or `$QA_HOME` if set). Products, saved code, results.

This skill works in any agent that supports Agent Skills. Where it names a tool, use your own tool that does the same job; where your agent has no such tool, use the fallback given.

## Asking the user

When a question has a few clear answers (confirm the product, the platforms, the feature, the effort level, recording, approve a doc or a bug), ask it with your multiple-choice question tool (in Claude Code, `AskUserQuestion`) so the user can pick instead of typing:
- In Claude Code: up to 4 questions per call, each with 2–4 options and a short header. The tool adds "Other" for a typed answer, so don't add one yourself. Other agents' tools have their own limits.
- Put your suggestion first and add "(Recommended)" to its label.
- Use `multiSelect` when more than one answer can apply (platforms, features).
- Say what you found in the question or the option descriptions, since the user may see only the question dialog.

**If the user told you to decide yourself** ("use your judgment", "don't ask me"), don't stop for the approvals in the workflow (the feature doc, the test cases, each bug) or for non-blocking questions. Take the assumption you'd have recommended, record it in the doc, mark bugs "not yet reviewed by you" in the report, and list every assumption at the end. This never covers the hard rules at the end of this file: risky clicks, production, sign-in and installs still need their own yes.

Ask in chat only for open-ended answers (a spec, a URL, a description of expected behavior). If your agent has no question tool, ask in chat as a numbered list with lettered options and your suggestion marked, so the user can answer briefly (e.g. "1a, 2b").

## 1. Product

Products are the files in `~/.qa-agent/targets/`.

**If the user didn't name a product, assume it's the one this session is about** and work out what it is before asking anything. Look in this order:

- **The conversation so far.** If the session has been about a specific product, app or repo (code you've been reading or changing, a feature you've been building, a URL or app you've been discussing), that's the product, and a feature discussed there is likely the feature to test.
- **The current repo** (the session's working directory), if the conversation doesn't point anywhere else.

Then, for the product's code (the repo the conversation was about, or the current one):

1. **Match it to a target.** A target matches if its `repo.path` (or a `mobile.<platform>.repo.path`) is this folder, or its `repo.url` (or a `mobile.<platform>.repo.url`) matches this repo's `git remote get-url origin`, ignoring `.git`, `https://` vs `git@` and case.
2. **Detect the platform from the code**, whether or not a target matched:
   - Android: `build.gradle`/`build.gradle.kts` with `com.android.application`, `AndroidManifest.xml`. Take the app ID from `applicationId`.
   - iOS: `*.xcodeproj`/`*.xcworkspace`, `Package.swift` with an iOS app target, `Info.plist`. Take the app ID from `PRODUCT_BUNDLE_IDENTIFIER`.
   - Web: `package.json` with a web framework (Next, React, Vue, Svelte, Angular, Vite, …), or `index.html`.
   - Cross-platform: React Native/Expo (`app.json`, `android/` + `ios/`) or Flutter (`pubspec.yaml`) usually means Android and iOS, plus web if a web target is configured.
3. **Confirm with the user in one question-tool call** (see "Asking the user"), and don't start until they answer:
   - **Product:** the one you assumed (the matched target's name, or the repo's name if none matched) and why, e.g. "the repo you're in" or "the checkout work in this session". Options: that product (Recommended), plus a different one via "Other".
   - **Platforms** (`multiSelect`): the ones you detected, pre-recommended, with what told you so in the description (e.g. "`app/build.gradle` has `applicationId com.acme.app`").
   - **Feature** (`multiSelect`), unless the user or the conversation already named it: up to 4 candidates you found (recent changes, the docs), the likeliest first.
   - **Effort level** (section 2).

   Recording (none / failures only / all) and other choices can follow in a second call. Don't mention other targets: only the product you assumed is relevant.

If neither the conversation nor the current folder points to a product (no git repo, the agent's own repo, or nothing you can detect), ask which target to use, with the targets as options. If the user confirms a repo that has no target, set one up with them, pre-filling what you detected: `repo.path` set to this folder, `platforms`, and for mobile `mobile.<platform>.appId` and, if you can tell, a `buildCommand`.

If there are no targets, or the named one is missing, set it up with the user: ask for the fields shown in `assets/target-example.json` (at minimum a name, the URL to test, the production URL to block, and whether there's sign-in; for an app with no website, server or sign-in, start from `assets/target-example-offline.json`), then write `~/.qa-agent/targets/<name>.json`.

From the target file use `baseUrl`, `productionUrls` (never open these), `repo` (`url` means the code is in `~/.qa-agent/workspace/<name>`, so clone it there if it's missing; `path` means that folder), `docs`, `platforms`, `auth`, `riskyActions`, `safeActions` and `notes`. Global settings (`viewports`, `riskyActions`) are in `assets/qa.config.json`; `~/.qa-agent/qa.config.json` overrides any key it sets. If the code is a git checkout, run `git pull --ff-only` in it first.

If `extraHeaders` is set (e.g. a staging protection bypass), your browser can't send those headers. Ask the user to open the app once in that browser so the bypass cookie is set, or to sign in to the protection themselves.

## 2. Workflow

Read `references/workflow.md`. It is your workflow: Steps 1–10 and the Rules. Fill in its `{{placeholders}}` from the target and the global config (the comment at the top of the file says what each one is), and follow the steps in order.

Where the workflow or `test-runner.md` talks about web only, a browser, viewports or `browser_*` tools, that's the CLI speaking. On Android and iOS read it as the emulator or simulator, the device, and the commands in `mobile.md` section 4. Step 1 there says runs are web only, and Step 4 says to mark mobile cases "not run"; that's the CLI's limit, not yours. For each platform chosen, write and run its cases (mobile cases in `mobile.md` section 5). If the user named platforms, use them. Otherwise suggest the ones you detected for the product (section 1) or the target's `platforms`, narrowed to the ones the feature ships on, and ask them to confirm or change the list. Test each one they confirm.

In the same question-tool call, ask what effort level to use for the testing: how deeply the model thinks on each step. Higher catches more subtle bugs and costs more. The tool allows 4 options, so offer these and say in the question that `max` (the most thorough and the most expensive) can be typed under "Other":
- `high (Recommended)`: thorough
- `xhigh`: deeper reasoning on tricky flows; costs noticeably more
- `medium`: thinks less on routine steps; may miss subtle bugs
- `low`: quickest and cheapest; fine for a smoke test of a simple feature

If they choose `low` or `medium`, tell them what it means before starting, and go ahead only if they confirm:
- `low`: "At low effort the agent thinks less before each step. It's more likely to miss subtle bugs: edge cases, state that carries over between screens, and rules it has to piece together from the code. It also looks less closely at visual details. A clean result means less than at high. Continue with low?"
- `medium`: "At medium effort the agent thinks less on steps that look routine, so it can miss subtle bugs in edge cases and in state that carries over between screens. A clean result means less than at high. Continue with medium?"

Put the level in the report (the `Effort:` line under the title) and in your closing summary. Below `high`, add the note from the template: a clean result is weaker evidence and should be rerun at high before anyone relies on it.

Pass the level they choose as `effort` to every test-runner sub-agent (Step 6), if your agent lets you set it. Your own steps run at this session's effort or reasoning setting; if it's lower than their choice, or your agent has no such setting, say so, so they can change it.

## Mobile (Android / iOS)

For each mobile platform in the run, read `references/mobile.md` and follow it. In short:

1. **Readiness comes first.** Run `bash scripts/mobile-check.sh <android|ios> --target <product>` (with the script's full path). It checks this machine (SDKs, emulator/simulator, adb/AXe) and the app (ID, build file, simulator build, device). Show the user what's ready, what's missing, what to do about each, and who does it (you, with their yes, or them). Then work through the list until it prints READY. Nothing is installed without their yes. If the user only asks whether they're ready for mobile testing, do just this step.
2. **App:** a staging/debug build from the target's `mobile.<platform>` (ask for it and save it to the target if missing), installed on the emulator/simulator.
3. **Save first:** `node scripts/mobile-state.mjs <platform> save …` before the first test, and `restore` at the end, also when the run stops early (`mobile.md` section 3).
4. **Test** with the same workflow, using the mapping in `mobile.md`. Layout checks: `node scripts/mobile-layout-audit.mjs` with `--screenshot`, which also finds cut-off text. Tapping, waiting, scrolling and putting the app in the background: `node scripts/mobile-ui.mjs`. If anything in the feature takes time or can be left unfinished, the background cases in `mobile.md` section 5 are required, not optional.

## Retest

If the user asks to retest, check that bugs are fixed, or test again after a change, don't start from Step 1: rerun what's saved, then test what changed.
- **Web:** `npm run replay -- <product>` from a clone of the agent's repo. Without a clone, do the steps of the saved specs in the browser.
- **Android and iOS:** `mobile.md` section 7.
- **Nothing saved?** Take the cases from `test-cases/` and the bugs from the last `report.md`, run those, and save them so the next retest is quick.

Always list what was not rerun. A retest that covers only the fixed bugs says nothing about the rest.

## 3. Folders

Persistent files go in `~/.qa-agent/output/<product>/` (`product-docs/`, `features/`, `test-cases/`, `specs/`, `snapshots/` (app data that saved mobile cases start from), `app-memory.md`). This run's files go in `runs/<YYYY-MM-DDTHH-MM>-<feature-slug>/` inside it (`screenshots/`, `videos/`, `logs/`, `test-data.md`, `report.md`).

## Tool mapping

The workflow names the agent's own tools. Use these instead:

| Workflow says | You do |
|---|---|
| `ask_user` | Questions with a few clear answers go through the question tool (see "Asking the user"), batched up to 4 per call, with your assumption as the recommended option. Open-ended questions go in chat, all in one message, each marked blocking or non-blocking with an assumption for every non-blocking one. |
| `request_approval` | Stop and get the user's yes, with the question tool where it's available (e.g. "Approve" / "Change something"). Required for the feature doc, the test cases and each bug. |
| `browser_start_test` / `browser_end_test` | Start each test case fresh at the right viewport. Record the status: pass / fail / flaky / blocked / unclear. |
| `set_test_plan` and the progress lines (Step 6) | You keep the progress yourself. Before the first case, write `progress.json` in the run folder: `{ "updatedAt", "platforms": { "<platform>": { "total", "done", "pass", "fail", "flaky", "blocked", "unclear" } }, "cases": [{ "id", "title", "platform", "status": "pending" }] }`, and tell the user how many cases will run on each platform (e.g. "Running 24 cases: 18 on web, 6 on Android"). Each time a case has run at all its viewports, update its status (the worst across viewports; a retry replaces the earlier attempt, so count each case once) and the counts, rewrite the file, and post in chat the two lines Step 6 shows, using the case's platform (Web, Android, iOS), ✓ pass, ✗ fail, ~ flaky, ⊘ blocked or ? unclear, and for anything but a pass the width that failed and a few words on why. When a platform's last case is done, its second line is "<Platform> finished: … out of N" instead of "so far". Don't estimate time left. If you lose track, read `progress.json`. |
| `browser_navigate`, `browser_snapshot`, `browser_action`, `browser_screenshot`, … | Your own browser tools (e.g. Claude in Chrome, or a Playwright MCP server), on the target's `baseUrl` only. Save screenshots into the run folder. If your agent has no browser tool, say so and stop before Step 2's walkthrough: web testing needs one. |
| `browser_layout_check` | Read `scripts/layout-audit.js` once. On every new screen and at each viewport, run its full contents in the page followed by `({ minTapTarget: 44 })` (viewport under 600px wide) or `({ minTapTarget: 24 })`. It returns `{ issues }`, which are measured facts. Then take a screenshot for the visual review. |
| `browser_logs` | Check the console and network for errors after each meaningful step. |
| `record_test_data` | Add a line to the run's `test-data.md`. |
| Spec check (Step 2) | Ask in chat. Unlike the CLI, you can open links: use this session's tools (e.g. a Notion or Google Drive connector, or a web fetch for public pages). If a link won't open, ask the user to paste it. Either way, save it as `product-docs/<feature-slug>.md` with the source link at the top so later runs find it. |
| Recording | If your browser can record, keep a video per test case per the user's choice (ask once with the question tool: none / failures only / all). If it can't, say so in the report. |
| Sign-in | If the app needs sign-in and the browser isn't signed in, ask the user to sign in with a test account in that browser, then continue. |
| Test runners (Step 6) | Hand each case to a sub-agent only if your agent has sub-agents and they can use the same browser or device. Give it the chosen `effort`, the case, the viewports and `references/test-runner.md` with its placeholders filled in, and run one at a time. Otherwise run the cases yourself, in order, following the "How to run the case" steps in that file. |
| Report (Step 9) | Fill in the Environment and Summary tables for every platform in the run, and list each bug once with all the platforms it reproduced on. |
| Specs (Step 7) | Write them as the workflow says, importing from `./fixtures.js`. Replaying them needs the npm CLI from a clone of the agent's repo (`npm run replay -- <product>`); tell the user that if they ask. Android and iOS cases go in `specs/<feature-slug>.mobile.json` instead (`mobile.md` section 6), and need no clone. |

## Hard rules

The npm CLI enforces these in code. Here they depend on you, so follow them without exception:

- Never open a `productionUrls` URL unless the user explicitly allows it for this run.
- Before any click whose label matches a risky word (global `riskyActions` without the target's `safeActions`, plus the target's own `riskyActions`: delete, pay, send, notify, leave, publish, …), stop and ask the user. Only the user adds to `safeActions`: if a harmless main button keeps matching ("Finish" in a workout app), suggest it.
- Never type passwords, OTPs or payment details, and never sign in yourself.
- Never install a build that talks to production, and never wipe a device (`emulator -wipe-data`, `xcrun simctl erase`) or install software without the user's yes.
- Write only inside `~/.qa-agent/output/<product>/` (and `~/.qa-agent/targets/` when setting up a product with the user). Don't edit the agent's files or the product's code. Don't read `.env`, `.auth/` or key files.
- Prefix test data with `QA-TEST` and clean it up at the end (Step 8).

Finish with the closing summary described in the workflow's last rule: the effort level, the counts per platform as a table, the top bugs with severity and platforms, questions for the user, blocked cases, test data left behind, and the path to `report.md`.
