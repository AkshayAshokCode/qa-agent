# QA agent

An AI tester for web, Android and iOS apps, for Claude Code. Give it a product and a feature and it:

1. **Asks what to test on and how hard to think:** the platforms (web, Android, iOS; it suggests the ones the feature ships on; the CLI runs web) and the effort level ([below](#effort-and-cost)).
2. **Learns the feature** from the product's spec, its source code (if you give it access) and by walking through the product, then writes `features/<feature>.md`. If it can't find a spec, it asks you for one (paste it, or save it in `product-docs/`) or offers to write one for you to approve, because every expected result comes from it.
3. **Asks you** whatever is still unclear. Blocking questions wait for your answer; the rest go ahead on stated assumptions. You approve the doc.
4. **Writes test cases:** functional, roles and permissions, layout, long text, error states, accessibility. You approve them.
5. **Checks prerequisites:** sign-in, test data, and which cases are blocked.
6. **Runs the tests** in a real browser, emulator or simulator, each test case in its own sub-agent so long runs stay lean. Layout cases run at every viewport, the rest at one. On every screen it runs **measured layout checks** (overlap, cut-off text, including text that's clipped or cut to a few lines when it should wrap, off-screen content, uneven spacing, misalignment, small tap targets) plus a visual review, and it collects console and network errors. Failures are retried before anything counts as a bug.
7. **Saves the runs as Playwright specs** you can rerun without AI. Confirmed bugs are marked `test.fail()`, so the replay tells you when one gets fixed.
8. **Cleans up** the test data it created.
9. **Reports** results per platform, and bugs (each approved by you) with the platforms they reproduce on, steps to reproduce, expected vs actual, screenshots, videos and logs. [Example below](#what-you-get).
10. **Remembers** the app in `app-memory.md` for the next run.

> [!NOTE]
> The agent is an assistant, not a gate. Review its bugs and test cases before acting on them, and point it at staging, not production.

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

1. It checks **your machine** (SDKs, emulator or simulator, the control tools) and **your app** (the app ID, a build that matches it and is a simulator build for iOS, the device).
2. It shows what's ready, what's missing, what to do about each item, and who does it: the agent with your yes, or you.
3. It works through the list with you and checks again until everything is ready.

Nothing is installed without your yes. You can also just ask "am I ready for mobile testing?"

To run the same check yourself:

```bash
npm run doctor -- android --target <product>     # or ios / all; leave out --target to check only the machine
```

| Need | Android | iOS (Mac only) |
|---|---|---|
| Runs the app | [Android Studio](https://developer.android.com/studio) (SDK + Emulator) and an emulator device. Use a Google Play image if the app has Google sign-in. | Xcode (Mac App Store), an iOS runtime and a simulator |
| Controls the app | adb (comes with the SDK) | [AXe](https://github.com/cameroncooke/AXe): `brew install cameroncooke/axe/axe` |
| Layout checks | Node.js 18+ | Node.js 18+ |
| The app | A staging/debug `.apk` (or a command to build one) | A simulator `.app` built with `-sdk iphonesimulator`. App Store/TestFlight builds don't run on the simulator. |

Add the app to the product file under `mobile` (see [targets/example.json](targets/example.json)): `appId`, and either `app` (the build file) or `buildCommand`. The build must point at staging: requests from a native app can't be blocked by network rules, so this is the production safeguard.

On mobile the agent uses the same workflow, with measured layout checks run on the screen's element tree (tap targets 48dp on Android and 44pt on iOS, overlap, off-screen, edge crowding, unlabeled controls, spacing, alignment), plus cut-off text: it reads the text actually shown on the screenshot (Apple's text recognition, macOS) and compares it with the full text in the tree. It also adds device cases such as the keyboard, back button, dark mode, large text, rotation, permissions and deep links. Details: [skills/test-feature/references/mobile.md](skills/test-feature/references/mobile.md).

## Effort and cost

Effort is how deeply the model thinks on each step. The agent asks for it at the start of every run (CLI: `--effort <level>` skips the question). If you pick `low` or `medium`, it tells you what that gives up and asks you to confirm, and the report states the level, noting that a clean result below `high` is weaker evidence.

| Level | Use it for |
|---|---|
| `low` | A quick smoke test of a simple feature. Cheapest. |
| `medium` | Routine checks. May miss subtle bugs. |
| `high` | Real testing. **Recommended**, and the default. |
| `xhigh` | Tricky flows: payments, permissions, complex state. Costs noticeably more. |
| `max` | The most thorough and the most expensive. |

What a run costs depends on the feature's size, the model and the effort. For reference, TodoMVC's "add and complete a todo" (24 test cases, web, all run) cost **$0.52** on Haiku at `high` effort, in about 20 minutes. The default model, Opus, costs more per token, so expect a higher figure there; check `usage.json` after your first run. CLI runs stop at `limits.maxBudgetUsd` ($15 by default) and save `usage.json` with the cost, turns and tokens per model. In plugin mode the run uses your Claude Code session's usage.

To keep cost down without testing less, each test case runs in a fresh sub-agent (so screenshots don't pile up in one long conversation), identical screenshots aren't sent to the model twice, page trees can be narrowed to one region, and only layout cases run at every viewport.

## Two ways to use it

| | Plugin (in a Claude Code session) | CLI (`npm run qa`) |
|---|---|---|
| Install | Two commands, nothing to build | Clone, `npm install` |
| Browser | The session's own browser (e.g. Claude in Chrome) | Its own Playwright browser |
| Safety rules | Instructions the session follows | Enforced in code: production blocked at the network level, risky clicks need your yes, file access sandboxed |
| Videos, layout overlay, replay | Depends on the session's browser | Built in |

Both use the same workflow ([src/prompt.ts](src/prompt.ts)) and the same data folder, so you can switch between them.

## Install as a plugin

In Claude Code:

```
/plugin marketplace add AkshayAshokCode/qa-agent
/plugin install qa-agent@qa-agent
```

Then ask "test checkout on my-app", or run `/qa-agent:test-feature <product> <feature>`. The first time you name a product, it sets it up with you. If you don't name one, it assumes the product your session is about (what you've been discussing, or the repo you're in), works out the platforms from its code (Gradle → Android, Xcode project → iOS, a web framework → web), and asks you to confirm both before it starts.

Update with `/plugin marketplace update qa-agent`.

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

To use a clone as a skill without the plugin system, run `npm run install-skill`; then `/qa-agent <product> <feature>` works in any session.

## Your data (`~/.qa-agent`)

Nothing about your products lives in this repo. Everything is in `~/.qa-agent` (set `QA_HOME` to move it), so updates never touch it:

| Path | What |
|---|---|
| `targets/<product>.json` | One file per product ([example](targets/example.json)) |
| `.env` | Secrets that targets reference as `"env:NAME"` |
| `.auth/` | Saved sign-ins from `npm run login`. Treat them like passwords. |
| `workspace/<product>/` | Product code cloned from `repo.url` |
| `qa.config.json` | Optional overrides for [the defaults](qa.config.json): model, default effort, budget, viewports, risky words |
| `output/<product>/` | `product-docs/` (specs you gave it), `features/`, `test-cases/`, `specs/`, `app-memory.md`, and `runs/<time>-<feature>/` with the report, screenshots, videos, logs, test data and `usage.json` (cost, turns and tokens per model) |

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
| `notes` | Anything the tester should know: test accounts, areas to avoid |

## Safety (CLI)

- Production URLs are blocked at the network level. `--allow-production` makes you type "production" to confirm.
- Clicks on risky actions (delete, pay, send, notify, publish, leave, …) need your yes in the terminal.
- The agent can read only the product's code and its own output folder, and can write only to its output folder. It can never read `.env`, `.auth/` or key files, and it has no shell.
- It never types credentials; it uses the saved session.
- Each run is capped by `limits.maxBudgetUsd` and `limits.maxTurns` (override per run with `QA_MAX_BUDGET_USD` / `QA_MAX_TURNS`; `QA_MODEL` picks another model).

In plugin mode the same rules are written into the skill, but the session follows them rather than code enforcing them.

## What's inside

| Path | What |
|---|---|
| [skills/test-feature/SKILL.md](skills/test-feature/SKILL.md) | The skill: maps the workflow onto a Claude Code session's tools |
| [skills/test-feature/references/mobile.md](skills/test-feature/references/mobile.md) | Mobile setup and the adb / AXe tool mapping |
| [skills/test-feature/scripts/](skills/test-feature/scripts/) | `mobile-check.sh` (prerequisites), `screen-text.swift` (reads the text shown on a screenshot) and `mobile-layout-audit.mjs` (mobile layout checks) |
| [src/prompt.ts](src/prompt.ts) | The workflow, used by both the plugin and the CLI |
| [src/layout-audit.js](src/layout-audit.js) | The measured layout checks, run inside the page |
| [src/agent.ts](src/agent.ts), [src/tools.ts](src/tools.ts), [src/browser.ts](src/browser.ts) | The CLI agent (Claude Agent SDK), its tools and its browser |
| [.claude-plugin/](.claude-plugin/) | Plugin and marketplace manifests |

## Not in v1 yet

Mobile in the CLI (mobile runs work in the plugin), automated replay of mobile runs, Figma comparison, bug tracker integration (Jira/Linear/GitHub), Slack summaries, CI/nightly runs, change-based test selection, test inboxes for email/OTP, and a seeded-bug eval that measures the agent itself.

## Contributing

Issues and pull requests are welcome. Run `npm run typecheck` and `claude plugin validate .` before opening a PR. For changes to the workflow, include a test run on a public app (e.g. `https://demo.playwright.dev/todomvc`).

## License

[MIT](LICENSE)
