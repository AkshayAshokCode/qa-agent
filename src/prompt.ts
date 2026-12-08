import { readFileSync } from "node:fs";
import path from "node:path";
import { SKILL_DIR, type RunContext } from "./config.js";

// The workflow lives in the skill's folder as Markdown, so the skill is
// self-contained and any agent can follow it. The CLI fills in the
// placeholders here; an agent running the skill fills them in itself.
function render(file: string, vars: Record<string, string>): string {
  const template = readFileSync(path.join(SKILL_DIR, "references", file), "utf8").replace(/^<!--[\s\S]*?-->\n/, "");
  const lines = template.trimEnd().split("\n").flatMap((line) => {
    const filled = line.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
      if (!(key in vars)) throw new Error(`${file}: unknown placeholder {{${key}}}`);
      return vars[key];
    });
    // A line that was only a placeholder and came out empty is dropped.
    return filled === "" && /^\{\{\w+\}\}$/.test(line) ? [] : [filled];
  });
  return lines.join("\n");
}

const viewportList = (ctx: RunContext) => Object.entries(ctx.viewports).map(([k, v]) => `${k} (${v.width}x${v.height})`).join(", ");

export function systemPrompt(ctx: RunContext): string {
  const t = ctx.target;
  const loginPath = t.auth.loginPath ?? "/login";
  return render("workflow.md", {
    product: ctx.targetName,
    productDescription: t.description ? ` — ${t.description}` : "",
    platforms: Object.entries(t.platforms ?? { web: t.baseUrl }).map(([k, v]) => `${k}: ${v}`).join("; "),
    baseUrl: t.baseUrl,
    productionRule: ctx.allowProduction
      ? "Production is allowed for this run."
      : `Production (${t.productionUrls.join(", ") || "none listed"}) is blocked by the browser; never try to reach it.`,
    sourceCode: ctx.repoDir
      ? `- Source code (read-only): ${ctx.repoDir}.${t.docs?.length ? ` Start with these docs: ${t.docs.join(", ")}.` : ""} Also look for other docs (README, docs/, *.md, API specs).`
      : "- Source code: not available for this product. Work from the product itself and any docs the user points you to; say in the feature doc that code was not checked.",
    workingFolder: ctx.targetDir,
    runFolder: path.relative(ctx.targetDir, ctx.runDir) || ".",
    login: t.auth.type === "none"
      ? "- Login: none — the app is public."
      : `- Login: ${t.auth.notes ?? "required"}. A saved signed-in browser session is loaded into every test automatically; you never type credentials. If a test lands on ${loginPath}, the session has expired: stop and tell the user to run \`npm run login -- ${ctx.targetName}\`.`,
    loginPath,
    teamNotes: t.notes ? `- Notes from the team about this product: ${t.notes}` : "",
    viewports: viewportList(ctx),
    firstViewport: Object.keys(ctx.viewports)[0],
    recordMode: ctx.recordMode,
    effort: ctx.effort,
    effortNote: ["low", "medium"].includes(ctx.effort)
      ? ` — run at ${ctx.effort} effort: a clean result here is weaker evidence than at high effort, because subtle bugs (edge cases, state across screens, rules from the code) are more likely to be missed. Rerun at high before relying on it.`
      : "",
  });
}

// The sub-agent that runs one test case (Step 6). It starts with a clean
// context, so the screenshots of one case don't pile up across the whole run.
export function testRunnerPrompt(ctx: RunContext): string {
  const t = ctx.target;
  const loginPath = t.auth.loginPath ?? "/login";
  return render("test-runner.md", {
    baseUrl: t.baseUrl,
    productionRule: ctx.allowProduction ? "Production is allowed for this run." : "Production is blocked by the browser; never try to reach it.",
    workingFolder: ctx.targetDir,
    runFolderPath: ctx.runDir,
    viewports: viewportList(ctx),
    signIn: t.auth.type === "none"
      ? "No sign-in needed."
      : `A saved signed-in session is loaded into every test; you never type credentials. If a test lands on ${loginPath}, the session has expired: stop and report it.`,
  });
}
