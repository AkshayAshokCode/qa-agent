import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { query, type HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { BrowserSession } from "./browser.js";
import { writeSpecFixtures, type RunContext } from "./config.js";
import { systemPrompt, testRunnerPrompt } from "./prompt.js";
import { closeTerminal, color } from "./terminal.js";
import { createQaServer } from "./tools.js";

const SECRET_PATH = /(^|\/)(\.env[^/]*|\.auth|credentials?[^/]*|[^/]*service-account[^/]*|[^/]*\.pem|[^/]*\.key)(\/|$)/i;

const inside = (file: string, dir: string) => {
  const rel = path.relative(dir, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const resolveReal = (p: string) => {
  try { return realpathSync(p); } catch { return p; }
};

// Reads: only the repo under test and the agent's own folder, never secrets.
// Writes: only the agent's own folder.
function fileGuard(ctx: RunContext): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = (input.tool_input ?? {}) as Record<string, unknown>;
    const raw = (args.file_path ?? args.path ?? ctx.targetDir) as string;
    const file = resolveReal(path.resolve(ctx.targetDir, raw));
    const isWrite = input.tool_name === "Write" || input.tool_name === "Edit";
    const deny = (reason: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason },
    });

    if (SECRET_PATH.test(file)) return deny("Secrets and credential files are off-limits.");
    if (isWrite && !inside(file, ctx.targetDir)) return deny(`Writes are only allowed inside ${ctx.targetDir}.`);
    const readable = [ctx.targetDir, ...(ctx.repoDir ? [ctx.repoDir] : [])];
    if (!isWrite && !readable.some((dir) => inside(file, dir))) return deny(`Reads are only allowed in ${readable.join(" and ")}.`);
    return {};
  };
}

// What a test runner may use: the browser, and recording test data. No
// questions or approvals (the main agent asks), no file writes, no sub-agents.
const RUNNER_QA_TOOLS = [
  "browser_start_test", "browser_end_test", "browser_navigate", "browser_snapshot", "browser_action", "browser_press",
  "browser_wait", "browser_set_viewport", "browser_screenshot", "browser_layout_check", "browser_logs", "record_test_data",
];

function printToolCall(name: string, input: Record<string, unknown>) {
  const short = name.replace(/^mcp__qa__/, "");
  if (short === "ask_user" || short === "request_approval") return; // they print themselves
  const detail = input.file_path ?? input.pattern ?? input.url ?? input.testCaseId ?? input.label ?? input.description ?? (input.action ? `${input.action} ${input.name ?? input.text ?? input.label ?? input.selector ?? ""}` : "");
  console.log(color.dim(`  → ${short}${detail ? ` ${String(detail).slice(0, 100)}` : ""}`));
}

export async function runAgent(ctx: RunContext) {
  for (const dir of ["features", "test-cases", "specs"]) mkdirSync(path.join(ctx.targetDir, dir), { recursive: true });
  mkdirSync(ctx.runDir, { recursive: true });
  writeSpecFixtures(ctx.targetName);

  const browser = new BrowserSession(ctx);
  const guard = fileGuard(ctx);

  try {
    const run = query({
      prompt: `Test this feature: "${ctx.feature}". Work through the steps in order.`,
      options: {
        model: ctx.model,
        effort: ctx.effort,
        systemPrompt: systemPrompt(ctx),
        cwd: ctx.targetDir,
        additionalDirectories: ctx.repoDir ? [ctx.repoDir] : [],
        tools: ["Read", "Grep", "Glob", "Write", "Edit", "Agent"],
        mcpServers: { qa: createQaServer(ctx, browser) },
        allowedTools: ["Read", "Grep", "Glob", "Write", "Edit", "Agent", "Task", "mcp__qa"],
        // Step 6: each test case runs in a fresh sub-agent, so screenshots don't
        // pile up in one long conversation. Same model and effort as the main agent.
        agents: {
          "test-runner": {
            description: "Runs one test case in the browser at the given viewports and reports the results with evidence.",
            prompt: testRunnerPrompt(ctx),
            model: "inherit",
            effort: ctx.effort,
            background: false,
            maxTurns: 80,
            // Exactly these tools, whatever else is installed.
            tools: ["Read", "Grep", "Glob", ...RUNNER_QA_TOOLS.map((t) => `mcp__qa__${t}`)],
          },
        },
        permissionMode: "dontAsk",
        settingSources: [], // don't inherit the user's Claude Code settings, hooks or CLAUDE.md
        // Only the qa server: no claude.ai connectors (Notion, Canva…) or other
        // MCP servers. Besides keeping the agent away from the user's accounts,
        // their tool definitions cost ~140K tokens on every sub-agent call.
        strictMcpConfig: true,
        settings: { disableClaudeAiConnectors: true },
        hooks: { PreToolUse: [{ matcher: "Read|Grep|Glob|Write|Edit", hooks: [guard], onFailure: "block" }] },
        maxTurns: ctx.limits.maxTurns,
        maxBudgetUsd: ctx.limits.maxBudgetUsd,
      },
    });

    for await (const msg of run) {
      if (msg.type === "assistant") {
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text.trim()) console.log(`\n${block.text.trim()}`);
          if (block.type === "tool_use") printToolCall(block.name, block.input as Record<string, unknown>);
        }
      } else if (msg.type === "result") {
        // Token use per model, so cost changes can be measured run against run.
        writeFileSync(path.join(ctx.runDir, "usage.json"), JSON.stringify({
          feature: ctx.feature, model: ctx.model, effort: ctx.effort, status: msg.subtype,
          costUsd: msg.total_cost_usd, turns: msg.num_turns, minutes: +(msg.duration_ms / 60000).toFixed(1),
          modelUsage: msg.modelUsage,
        }, null, 2));
        const cost = `$${msg.total_cost_usd.toFixed(2)}, ${msg.num_turns} turns, ${Math.round(msg.duration_ms / 60000)} min`;
        if (msg.subtype === "success") {
          console.log(color.green(`\n✔ Done (${cost})`));
        } else {
          const why = { error_max_turns: "hit the turn limit", error_max_budget_usd: "hit the budget limit" }[msg.subtype as string] ?? msg.subtype;
          console.log(color.red(`\n✖ Stopped: ${why} (${cost}). Partial results are in ${ctx.runDir}`));
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await browser.close();
    closeTerminal();
  }
  console.log(`Run folder: ${ctx.runDir}`);
}
