import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { runAgent } from "./agent.js";
import {
  EFFORTS, HOME, ROOT, SKILL_DIR, TARGETS_DIR, buildRunContext, loadConfig, extraHeaders, getTarget, listTargets, repoDir, slugify, storageStatePath, tilde,
  writeSpecFixtures, type Effort, type RecordMode, type TargetConfig,
} from "./config.js";
import { ask, closeTerminal, color } from "./terminal.js";

const USAGE = `Usage:
  npm run init                                    Add a product to test (writes ~/.qa-agent/targets/<name>.json)
  npm run targets                                 List the products you've added
  npm run login -- <target>                       Sign in once by hand; the session is saved for test runs
  npm run qa -- <target> "<feature>" [options]    Run the QA agent on one feature
     --record none|failures|all                   Video recording (default: ask)
     --effort low|medium|high|xhigh|max           How deeply the agent thinks (default: ask)
     --allow-production                           Lift the production block (asks to confirm)
     --headed                                     Show the test browser
  npm run replay -- <target>                      Rerun saved Playwright specs without AI
  npm run install-skill                           Let any Claude Code session use the agent (/qa-agent)

Your products, sign-ins and results live in ${tilde(HOME)} (set QA_HOME to move them).`;

const isUrl = (s: string) => {
  try { return Boolean(new URL(s).origin); } catch { return false; }
};

async function askUntil(prompt: string, valid: (s: string) => boolean, hint: string): Promise<string> {
  let a = await ask(prompt);
  while (!valid(a)) a = await ask(color.yellow(`  ${hint} `) + prompt);
  return a;
}

// Doc files worth starting from, found in the repo's top two levels.
function findDocs(dir: string): string[] {
  const found: string[] = [];
  const visit = (rel: string, depth: number) => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const p = path.join(rel, entry.name);
      if (entry.isDirectory() && depth < 1 && /^(docs?|documentation|wiki|specs?)$/i.test(entry.name)) visit(p, depth + 1);
      else if (entry.isFile() && (/\.(md|mdx)$/i.test(entry.name) || /^openapi.*\.(json|ya?ml)$/i.test(entry.name))) found.push(p);
    }
  };
  visit("", 0);
  return found.filter((f) => !/^(CHANGELOG|LICENSE|CODE_OF_CONDUCT|CONTRIBUTING)/i.test(path.basename(f))).slice(0, 15);
}

function syncRepo(target: TargetConfig) {
  const dir = repoDir(target);
  if (!dir) return;
  try {
    if (!existsSync(dir) && target.repo?.url) {
      console.log(color.dim(`Cloning ${target.repo.url}…`));
      execFileSync("git", ["clone", "--depth", "1", "--quiet", target.repo.url, dir], { stdio: "inherit" });
    } else if (existsSync(path.join(dir, ".git"))) {
      execFileSync("git", ["-C", dir, "pull", "--ff-only", "--quiet"], { stdio: "pipe" });
    }
  } catch {
    console.log(color.yellow(`Couldn't update the code at ${dir}; ${existsSync(dir) ? "testing against it as it is" : "the agent will work without it"}.`));
  }
}

async function init() {
  console.log(color.bold("Add a product to test. Press Enter to skip optional questions.\n"));
  const name = slugify(await askUntil("Short name (e.g. my-app): ", (s) => slugify(s).length > 0, "Required."));
  const file = path.join(TARGETS_DIR, `${name}.json`);
  if (existsSync(file) && !/^y/i.test(await ask(`${tilde(file)} exists. Overwrite? [y/N] `))) return;

  const description = await ask("One line about what it does (optional): ");
  const baseUrl = await askUntil("URL to test — staging or preview, not production: ", isUrl, "Enter a full URL, e.g. https://staging.example.com");
  const productionUrls = (await ask("Production URL(s) to block, comma-separated: ")).split(",").map((s) => s.trim()).filter(isUrl);
  if (!productionUrls.length) console.log(color.yellow("  No production URL given — nothing will be blocked. You can add it later in the file."));

  const repoAnswer = await ask("Source code — git URL or local folder (optional, but the agent tests better with it): ");
  const repo = !repoAnswer ? undefined : isUrl(repoAnswer) || repoAnswer.startsWith("git@") ? { url: repoAnswer } : { path: path.resolve(repoAnswer.replace(/^~/, os.homedir())) };

  const needsLogin = /^y/i.test(await ask("Does the app need sign-in? [y/N] "));
  const auth: TargetConfig["auth"] = needsLogin
    ? { type: "saved-session", loginPath: (await ask("Login page path [/login]: ")) || "/login", notes: (await ask("How do users sign in? (e.g. Google, email + password, SSO): ")) || undefined }
    : { type: "none" };

  let headers: Record<string, string> | undefined;
  const header = await ask("Is staging behind protection that a header can bypass (e.g. Vercel: x-vercel-protection-bypass)? Header name, or Enter for none: ");
  if (header) {
    const envName = (await ask("Name of the .env variable that will hold its value [STAGING_BYPASS_SECRET]: ")) || "STAGING_BYPASS_SECRET";
    headers = { [header]: `env:${envName}` };
    if (header === "x-vercel-protection-bypass") headers["x-vercel-set-bypass-cookie"] = "samesitenone";
    console.log(color.dim(`  Put ${envName}=<secret> in ${tilde(path.join(HOME, ".env"))}`));
  }

  const platforms: TargetConfig["platforms"] = { web: baseUrl };
  const android = await ask("Android app link (Play Store or repo), if any: ");
  const ios = await ask("iOS app link (App Store or repo), if any: ");
  if (android) platforms.android = android;
  if (ios) platforms.ios = ios;
  const notes = await ask("Anything else the tester should know (test accounts, areas to avoid…): ");

  const target: Omit<TargetConfig, "name"> = {
    description: description || undefined,
    baseUrl,
    productionUrls,
    repo,
    platforms,
    auth,
    extraHeaders: headers,
    notes: notes || undefined,
  };
  syncRepo({ ...target, name });
  const dir = repoDir({ ...target, name });
  if (dir && existsSync(dir)) {
    target.docs = findDocs(dir);
    if (target.docs.length) console.log(color.dim(`  Found docs: ${target.docs.join(", ")}`));
  }

  mkdirSync(TARGETS_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(target, null, 2) + "\n");
  console.log(color.green(`\nSaved ${tilde(file)}`));
  console.log(`Next: ${needsLogin ? `npm run login -- ${name}   then   ` : ""}npm run qa -- ${name} "<feature>"`);
}

function targets() {
  const names = listTargets();
  if (!names.length) return console.log("No products yet. Add one with: npm run init");
  for (const name of names) {
    const t = getTarget(name);
    const signedIn = t.auth.type === "none" ? "public" : existsSync(storageStatePath(name)) ? "signed in" : "needs npm run login";
    console.log(`${color.bold(name)}  ${t.baseUrl}  ${color.dim(`(${signedIn})`)}${t.description ? `\n  ${t.description}` : ""}`);
  }
}

async function login(targetName: string) {
  const target = getTarget(targetName);
  if (target.auth.type === "none") return console.log(`${targetName} is public; no sign-in needed.`);
  const file = storageStatePath(targetName);
  const loginPath = target.auth.loginPath ?? "/login";
  mkdirSync(path.dirname(file), { recursive: true });

  // Google and some SSO providers refuse sign-in from automation-flagged
  // browsers, so use the installed Chrome without the automation switches.
  const launch = { headless: false, ignoreDefaultArgs: ["--enable-automation"], args: ["--disable-blink-features=AutomationControlled"] };
  const browser = await chromium.launch({ ...launch, channel: "chrome" }).catch(() => chromium.launch(launch));
  const context = await browser.newContext({ viewport: null });
  const headers = extraHeaders(target);
  const appOrigin = new URL(target.baseUrl).origin;
  if (Object.keys(headers).length) {
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === appOrigin
        ? route.continue({ headers: { ...route.request().headers(), ...headers } })
        : route.continue(),
    );
  }
  const page = await context.newPage();
  await page.goto(new URL(loginPath, target.baseUrl).toString());

  console.log(color.bold(`\nSign in to ${target.baseUrl} in the browser window. Use a test account, not your personal one.`));
  await ask("When you're signed in and see the app, press Enter here… ");
  if (new URL(page.url()).pathname.startsWith(loginPath)) {
    console.log(color.red("Still on the login page — nothing saved. Run the command again after signing in."));
    process.exitCode = 1;
  } else {
    // Some auth libraries (e.g. Firebase) keep the session in IndexedDB, so include it.
    await context.storageState({ path: file, indexedDB: true });
    console.log(color.green(`Saved signed-in session to ${tilde(file)}. Treat it like a password.`));
  }
  await browser.close();
}

async function run(args: string[]) {
  const [targetName, feature] = args.filter((a) => !a.startsWith("--") && !["none", "failures", "all", ...EFFORTS].includes(a));
  if (!targetName || !feature) throw new Error(USAGE);
  const flag = (name: string) => args.includes(`--${name}`);
  const recordArg = args[args.indexOf("--record") + 1];

  const target = getTarget(targetName);
  syncRepo(target);
  if (!repoDir(target)) console.log(color.yellow("No source code configured — the agent will work from the product and docs only."));

  let allowProduction = false;
  if (flag("allow-production")) {
    const a = await ask(color.red(`Allow requests to production (${target.productionUrls.join(", ")})? Type "production" to confirm: `));
    allowProduction = a === "production";
  }
  const isProd = target.productionUrls.some((u) => new URL(u).origin === new URL(target.baseUrl).origin);
  if (isProd && !allowProduction) throw new Error(`baseUrl ${target.baseUrl} is production. Point it at staging, or pass --allow-production.`);

  const session = storageStatePath(targetName);
  if (target.auth.type !== "none") {
    if (!existsSync(session)) throw new Error(`No saved sign-in for ${targetName}. Run: npm run login -- ${targetName}`);
    const ageDays = (Date.now() - statSync(session).mtimeMs) / 86_400_000;
    if (ageDays > 7) console.log(color.yellow(`Saved sign-in is ${Math.floor(ageDays)} days old; if tests land on the login page, run npm run login -- ${targetName} again.`));
  }

  let recordMode: RecordMode;
  if (["none", "failures", "all"].includes(recordArg)) recordMode = recordArg as RecordMode;
  else {
    const a = await ask("Record videos of the test runs? [n]one / [f]ailures only / [a]ll (default: failures) ");
    recordMode = a.startsWith("a") ? "all" : a.startsWith("n") ? "none" : "failures";
  }
  const effort = await chooseEffort(args);
  if (flag("headed")) process.env.QA_HEADED = "1";

  const ctx = buildRunContext({ targetName, feature, recordMode, allowProduction, effort });
  console.log(color.bold(`\nQA agent → ${targetName} · "${feature}" · ${target.baseUrl} · recording: ${recordMode} · effort: ${ctx.effort}`));
  console.log(color.dim(`Budget: $${ctx.limits.maxBudgetUsd}, ${ctx.limits.maxTurns} turns. Output: ${ctx.runDir}\n`));
  await runAgent(ctx);
}

// Effort is how deeply the model thinks on each step. Higher catches more
// subtle bugs and costs more, so the user picks it per run.
async function chooseEffort(args: string[]): Promise<Effort> {
  const fallback = loadConfig().effort;
  const given = args.includes("--effort") ? args[args.indexOf("--effort") + 1] : undefined;
  if (given) {
    if (!(EFFORTS as readonly string[]).includes(given)) throw new Error(`--effort must be one of: ${EFFORTS.join(", ")}`);
    if (given === "low" || given === "medium") console.log(color.yellow(lowEffortWarning(given)));
    return given as Effort;
  }
  console.log(color.bold("\nHow much effort should the agent put into this run?"));
  console.log(color.dim("  low     quickest and cheapest; fine for a smoke test of a simple feature"));
  console.log(color.dim("  medium  thinks less on routine steps; may miss subtle bugs"));
  console.log(color.dim("  high    thorough; the recommended level for real testing"));
  console.log(color.dim("  xhigh   deeper reasoning on tricky flows; costs noticeably more"));
  console.log(color.dim("  max     the most thorough and the most expensive"));
  for (let tries = 0; ; tries++) {
    if (tries === 3) { console.log(color.yellow("No level confirmed; using high.")); return "high"; }
    const a = (await ask(`Effort? [low / medium / high / xhigh / max] (default: ${fallback}) `)).trim().toLowerCase();
    const pick = !a ? fallback : EFFORTS.find((e) => e === a) ?? EFFORTS.find((e) => e.startsWith(a));
    if (!pick) { console.log(color.yellow(`"${a}" isn't a level.`)); continue; }
    if (pick !== "low" && pick !== "medium") return pick;
    console.log(color.yellow(lowEffortWarning(pick)));
    if (/^y/i.test(await ask(`Continue with ${pick}? [y/N] `))) return pick;
  }
}

// A clean report at low effort looks the same as one at high, so say plainly
// what the lower level gives up before the run starts.
function lowEffortWarning(level: "low" | "medium"): string {
  return level === "low"
    ? "At low effort the agent thinks less before each step. It's more likely to miss subtle bugs: edge cases, state that carries over between screens, and rules it has to piece together from the code. It also looks less closely at visual details. A clean result means less than at high, and the report will say so."
    : "At medium effort the agent thinks less on steps that look routine, so it can miss subtle bugs in edge cases and in state that carries over between screens. A clean result means less than at high, and the report will say so.";
}

// Reruns the saved specs with plain Playwright — no AI, no cost.
function replay(args: string[]) {
  const [targetName, ...playwrightArgs] = args;
  if (!targetName) throw new Error("Usage: npm run replay -- <target> [playwright test options]");
  getTarget(targetName);
  writeSpecFixtures(targetName);
  try {
    execFileSync("npx", ["playwright", "test", ...playwrightArgs], { stdio: "inherit", cwd: ROOT, env: { ...process.env, QA_TARGET: targetName } });
  } catch {
    process.exitCode = 1;
  }
}

// For use without the plugin: writes the plugin's skill with this checkout's
// location in place of the plugin root. Outside a plugin there's no prefix,
// so it's named qa-agent rather than test-feature.
function installSkill() {
  // The skill folder is self-contained: copy all of it, under the name qa-agent so the command is /qa-agent.
  const dest = path.join(os.homedir(), ".claude", "skills", "qa-agent");
  rmSync(dest, { recursive: true, force: true });
  cpSync(SKILL_DIR, dest, { recursive: true });
  const skillFile = path.join(dest, "SKILL.md");
  writeFileSync(skillFile, readFileSync(skillFile, "utf8").replace(/^name: .*$/m, "name: qa-agent"));
  console.log(color.green(`Installed ${dest}`));
  console.log("In any Claude Code session: /qa-agent <target> <feature>   (restart open sessions if it doesn't appear)");
  console.log(color.dim("This is a copy: run it again after you pull changes."));
}

// Secrets referenced as "env:NAME" in targets live in ~/.qa-agent/.env.
if (existsSync(path.join(HOME, ".env"))) process.loadEnvFile(path.join(HOME, ".env"));

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "init") await init();
  else if (command === "targets") targets();
  else if (command === "login" && rest[0]) await login(rest[0]);
  else if (command === "run") await run(rest);
  else if (command === "replay") replay(rest);
  else if (command === "install-skill") installSkill();
  else console.log(USAGE);
} catch (e) {
  console.error(color.red(e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
} finally {
  closeTerminal();
}
