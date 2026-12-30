import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The skill folder holds the workflow, the layout check and the default settings, so it works on its own.
export const SKILL_DIR = path.join(ROOT, "skills", "test-feature");
// Your products, sign-ins, clones and results. They live outside the checkout,
// so updating the agent (git pull or a plugin update) never touches them.
export const HOME = process.env.QA_HOME ? path.resolve(process.env.QA_HOME) : path.join(os.homedir(), ".qa-agent");
export const TARGETS_DIR = path.join(HOME, "targets");

export type Viewport = { width: number; height: number };
export type RecordMode = "none" | "failures" | "all";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export type Platform = "web" | "android" | "ios";

// One product under test. Lives in ~/.qa-agent/targets/<name>.json; skills/test-feature/assets/target-example.json shows every field.
export type TargetConfig = {
  name: string;
  description?: string;
  // Where the agent tests. Should be staging or a preview, not production.
  baseUrl: string;
  // Requests to these are blocked unless a run passes --allow-production.
  productionUrls: string[];
  // Source code, if the agent may read it: a git URL (cloned into ~/.qa-agent/workspace/<name>) or a local path.
  repo?: { url?: string; path?: string };
  // Docs to start from: paths inside the repo. The agent also searches for others.
  docs?: string[];
  platforms?: Partial<Record<Platform, string>>;
  // Native apps to test on the Android emulator / iOS simulator (plugin mode).
  mobile?: Partial<Record<"android" | "ios", MobileApp>>;
  // "none": the app has no server at all, so there's no staging or production to tell apart.
  backend?: "none";
  auth: {
    // "none": public app. "saved-session": a person signs in once (npm run login) and the session is reused.
    type: "none" | "saved-session";
    loginPath?: string;
    // e.g. "Google sign-in only", "email + password", "SSO". Context for the agent.
    notes?: string;
  };
  // Headers sent only to the app's own origin, e.g. a staging protection bypass.
  // Values of the form "env:NAME" are read from the environment (~/.qa-agent/.env).
  extraHeaders?: Record<string, string>;
  // Extra words that mark a click as risky, on top of the global defaults.
  riskyActions?: string[];
  // Words from the global list that are harmless in this product (e.g. "finish" ends a
  // workout), so they don't stop to ask. The user decides these, not the agent.
  safeActions?: string[];
  // Anything else the agent should know about the product.
  notes?: string;
};

export type MobileApp = {
  // Package name (Android) or bundle ID (iOS) of a staging/debug build.
  appId: string;
  // Installable build: an .apk, or a simulator .app (not an App Store/TestFlight build).
  app?: string;
  // Or: how to build it, run in the app's code folder, e.g. "./gradlew assembleStagingDebug".
  buildCommand?: string;
  // The app's code, if different from the top-level repo.
  repo?: { url?: string; path?: string };
  // Emulator (AVD) or simulator name to use. Default: the first one available.
  device?: string;
};

type GlobalConfig = {
  model: string;
  effort: Effort;
  limits: { maxBudgetUsd: number; maxTurns: number };
  viewports: Record<string, Viewport>;
  riskyActions: string[];
};

export type RunContext = {
  targetName: string;
  target: TargetConfig;
  model: string;
  effort: GlobalConfig["effort"];
  limits: GlobalConfig["limits"];
  viewports: Record<string, Viewport>;
  riskyActions: string[];
  feature: string;
  recordMode: RecordMode;
  allowProduction: boolean;
  repoDir?: string;
  // Persistent per-target knowledge: feature docs, test cases, specs, app memory.
  targetDir: string;
  // This run only: screenshots, videos, logs, report.
  runDir: string;
  storageStatePath: string;
};

// Defaults ship with the agent; ~/.qa-agent/qa.config.json can override any top-level key.
export function loadConfig(): GlobalConfig {
  const defaults = JSON.parse(readFileSync(path.join(SKILL_DIR, "assets", "qa.config.json"), "utf8"));
  const local = path.join(HOME, "qa.config.json");
  return existsSync(local) ? { ...defaults, ...JSON.parse(readFileSync(local, "utf8")) } : defaults;
}

// Shows paths under the home folder as ~/… in messages.
export function tilde(p: string): string {
  return p.startsWith(os.homedir()) ? `~${p.slice(os.homedir().length)}` : p;
}

export function listTargets(): string[] {
  if (!existsSync(TARGETS_DIR)) return [];
  return readdirSync(TARGETS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""));
}

export function getTarget(name: string): TargetConfig {
  const file = path.join(TARGETS_DIR, `${name}.json`);
  if (!existsSync(file)) {
    const known = listTargets();
    throw new Error(`Unknown target "${name}". ${known.length ? `Known: ${known.join(", ")}. ` : ""}Add one with: npm run init`);
  }
  return { ...JSON.parse(readFileSync(file, "utf8")), name };
}

export function repoDir(target: TargetConfig): string | undefined {
  if (target.repo?.path) return path.resolve(HOME, target.repo.path.replace(/^~(?=\/|$)/, os.homedir()));
  if (target.repo?.url) return path.join(HOME, "workspace", target.name);
  return undefined;
}

export function storageStatePath(targetName: string): string {
  return path.join(HOME, ".auth", `${targetName}.json`);
}

export function targetDir(targetName: string): string {
  return path.join(HOME, "output", targetName);
}

// Saved specs import from ./fixtures.js. It points at this checkout's fixtures by
// absolute path, so it's rewritten before every run and replay in case the agent moved.
export function writeSpecFixtures(targetName: string) {
  const specs = path.join(targetDir(targetName), "specs");
  mkdirSync(specs, { recursive: true });
  const fixtures = path.join(ROOT, "src", "replay-fixtures.ts");
  writeFileSync(path.join(specs, "fixtures.ts"), `// Generated by qa-agent; don't edit.\nexport { test, expect } from ${JSON.stringify(fixtures)};\n`);
  // The agent's code is ESM; without this, specs outside the checkout load as CommonJS.
  writeFileSync(path.join(specs, "package.json"), `{ "type": "module" }\n`);
}

// The product's own risky words always win over its safe ones.
export function riskyWords(config: Pick<GlobalConfig, "riskyActions">, target: Pick<TargetConfig, "riskyActions" | "safeActions">): string[] {
  const safe = new Set((target.safeActions ?? []).map((w) => w.toLowerCase()));
  return [...config.riskyActions.filter((w) => !safe.has(w.toLowerCase())), ...(target.riskyActions ?? [])];
}

// Resolves "env:NAME" values; headers whose variable is unset are dropped.
export function extraHeaders(target: TargetConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [header, value] of Object.entries(target.extraHeaders ?? {})) {
    const resolved = value.startsWith("env:") ? process.env[value.slice(4)] : value;
    if (resolved) out[header] = resolved;
  }
  return out;
}

export function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

export function buildRunContext(opts: {
  targetName: string;
  feature: string;
  recordMode: RecordMode;
  allowProduction: boolean;
  effort?: Effort;
}): RunContext {
  const config = loadConfig();
  const target = getTarget(opts.targetName);
  const dir = targetDir(opts.targetName);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const repo = repoDir(target);
  return {
    targetName: opts.targetName,
    target,
    model: process.env.QA_MODEL ?? config.model,
    effort: opts.effort ?? config.effort,
    limits: {
      maxBudgetUsd: Number(process.env.QA_MAX_BUDGET_USD ?? config.limits.maxBudgetUsd),
      maxTurns: Number(process.env.QA_MAX_TURNS ?? config.limits.maxTurns),
    },
    viewports: config.viewports,
    riskyActions: riskyWords(config, target),
    feature: opts.feature,
    recordMode: opts.recordMode,
    allowProduction: opts.allowProduction,
    repoDir: repo && existsSync(repo) ? repo : undefined,
    targetDir: dir,
    runDir: path.join(dir, "runs", `${stamp}-${slugify(opts.feature)}`),
    storageStatePath: storageStatePath(opts.targetName),
  };
}
