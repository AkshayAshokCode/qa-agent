import { appendFileSync } from "node:fs";
import path from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { BrowserSession, Target } from "./browser.js";
import type { RunContext } from "./config.js";
import { ask, color } from "./terminal.js";
import { Progress } from "./progress.js";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

const targetSchema = {
  role: z.string().optional().describe("ARIA role, e.g. button, link, textbox, checkbox, tab, heading"),
  name: z.string().optional().describe("Accessible name to match with role"),
  text: z.string().optional().describe("Visible text"),
  label: z.string().optional().describe("Form field label"),
  placeholder: z.string().optional(),
  selector: z.string().optional().describe("CSS selector — last resort"),
  exact: z.boolean().optional(),
};

function toTarget(a: { role?: string; name?: string; text?: string; label?: string; placeholder?: string; selector?: string; exact?: boolean }): Target {
  if (a.role) return { role: a.role, name: a.name, exact: a.exact };
  if (a.text) return { text: a.text, exact: a.exact };
  if (a.label) return { label: a.label };
  if (a.placeholder) return { placeholder: a.placeholder };
  if (a.selector) return { selector: a.selector };
  throw new Error("Give one of: role (+name), text, label, placeholder, selector.");
}

export function createQaServer(ctx: RunContext, browser: BrowserSession) {
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const risky = new RegExp(`\\b(${ctx.riskyActions.map(escape).join("|")})`, "i");
  const testDataFile = path.join(ctx.runDir, "test-data.md");
  const progress = new Progress(ctx.runDir, (name) => ctx.viewports[name]?.width);

  // Clicks that could delete data, move money or message real people need a
  // person's yes, whatever the agent's reasoning.
  async function confirmRisky(action: string, target: Target): Promise<string | null> {
    const what = await browser.describeTarget(target);
    if (!risky.test(what)) return null;
    console.log(color.yellow(`\n⚠  Risky action: ${action} ${what}`));
    const answer = await ask("   Allow it? [y/N] ");
    return /^y/i.test(answer) ? null : `The user did not allow "${action} ${what}". Skip this step, mark the test case blocked, and note why.`;
  }

  return createSdkMcpServer({
    name: "qa",
    version: "0.1.0",
    alwaysLoad: true,
    timeout: 30 * 60 * 1000, // ask_user / request_approval wait on a person
    tools: [
      tool(
        "ask_user",
        "Ask the user product questions you could not answer from the docs, the code or the product itself. Send all open questions together. Blocking questions wait for an answer; non-blocking ones carry the assumption you'll use if the user skips them.",
        {
          questions: z.array(z.object({
            question: z.string(),
            blocking: z.boolean(),
            assumption: z.string().optional().describe("Required for non-blocking questions"),
            context: z.string().optional().describe("Where this came up (doc section, file:line, screen)"),
          })).min(1),
        },
        async ({ questions }) => {
          console.log(color.bold(color.cyan(`\n❓ The agent has ${questions.length} product question(s):`)));
          const answers: string[] = [];
          for (const [i, q] of questions.entries()) {
            console.log(`\n${i + 1}. ${q.question}${q.blocking ? color.red(" [blocking]") : ""}`);
            if (q.context) console.log(color.dim(`   Context: ${q.context}`));
            if (q.assumption) console.log(color.dim(`   If skipped, assumes: ${q.assumption}`));
            let a = await ask("   Answer: ");
            for (let tries = 0; q.blocking && !a && tries < 3; tries++) a = await ask("   This one is blocking — please answer: ");
            const skipped = q.blocking ? "(no answer — treat the cases that depend on it as blocked)" : `(skipped — use the assumption: ${q.assumption ?? "none given"})`;
            answers.push(`${i + 1}. ${q.question}\n   → ${a || skipped}`);
          }
          return text(`User answers:\n${answers.join("\n")}\n\nRecord these in the feature doc's "Answered questions" section.`);
        },
      ),

      tool(
        "request_approval",
        "Human checkpoint. Use for: the feature doc (before writing test cases), the test case list (before running), each bug (before it goes in the report as confirmed), and anything else the workflow says needs approval.",
        {
          kind: z.enum(["feature_doc", "test_cases", "bug", "other"]),
          title: z.string(),
          summary: z.string().describe("What the user is approving, in a few lines"),
          file: z.string().optional().describe("Path of the file to review"),
        },
        async ({ kind, title, summary, file }) => {
          console.log(color.bold(color.cyan(`\n✋ Approval needed (${kind}): ${title}`)));
          console.log(summary);
          if (file) console.log(color.dim(`   Review: ${file}`));
          const a = await ask("   Approve? [y = yes / anything else = feedback to revise] ");
          return text(/^y(es)?$/i.test(a) ? "Approved." : `Not approved. Feedback: ${a || "(none given — ask what to change)"}`);
        },
      ),

      tool(
        "browser_start_test",
        "Open a fresh signed-in browser for one test case at one viewport. Recording (if enabled) covers exactly this test case.",
        { testCaseId: z.string().describe("e.g. TC-003"), viewport: z.string().describe(`One of: ${Object.keys(ctx.viewports).join(", ")}`) },
        async ({ testCaseId, viewport }) => {
          try { return text(await browser.startTest(testCaseId, viewport)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "set_test_plan",
        "Before the first test runner: give the approved test cases, so the run's progress (done out of total, per platform) can be tracked and shown to the user. Call again if the list changes.",
        {
          cases: z.array(z.object({
            id: z.string().describe("e.g. TC-003"),
            title: z.string(),
            platform: z.string().default("web"),
            viewports: z.array(z.string()).min(1).describe(`The viewports it runs at, from: ${Object.keys(ctx.viewports).join(", ")}`),
          })).min(1),
        },
        async ({ cases }) => {
          const summary = progress.plan(cases);
          console.log(color.bold(`\n▶ ${summary}`));
          return text(`${summary}. Progress is shown to the user after each case and kept in progress.json in the run folder.`);
        },
      ),

      tool(
        "browser_end_test",
        "Finish the current test case. Status: pass, fail (real bug, reproduced), flaky (failed then passed on retry), blocked (couldn't run: environment, data or a denied action), unclear (behavior not covered by the doc).",
        {
          status: z.enum(["pass", "fail", "flaky", "blocked", "unclear"]),
          note: z.string().optional().describe("For anything but pass: a few words on why, shown to the user, e.g. \"applied twice\""),
          retrying: z.boolean().optional().describe("True when ending a failed attempt you are about to retry: it isn't counted in the progress"),
        },
        async ({ status, note, retrying }) => {
          try {
            const current = browser.activeTest;
            const result = await browser.endTest(status);
            const p = current && !retrying && progress.record(current.testCaseId, current.viewport, status, note);
            if (p) {
              const paint = p.status === "pass" ? color.green : p.status === "flaky" || p.status === "unclear" ? color.yellow : color.red;
              console.log(`\n${paint(p.head)}\n${p.rest.map((l) => color.dim(l)).join("\n")}`);
            }
            return text(result);
          } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_navigate",
        `Open a path or URL in the app under test (${ctx.target.baseUrl}). Other origins are refused.`,
        { url: z.string().describe("Path like /settings, or a full URL on the app's origin") },
        async ({ url }) => {
          try { return text(await browser.navigate(url)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_snapshot",
        "Accessibility tree of the current page (roles, names, text). Use it to understand the screen and to pick targets for actions. Long trees are cut; pass `within` to see one region.",
        { within: z.string().optional().describe("CSS selector of the region to show, e.g. main, form, [role=dialog]") },
        async ({ within }) => {
          try { return text(await browser.snapshot(within)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_action",
        "Interact with an element. Prefer role+name, then label/placeholder/text; CSS selector last.",
        { action: z.enum(["click", "fill", "check", "uncheck", "select", "hover"]), value: z.string().optional().describe("For fill/select"), ...targetSchema },
        async ({ action, value, ...t }) => {
          try {
            const target = toTarget(t);
            if (action === "click" || action === "check") {
              const denied = await confirmRisky(action, target);
              if (denied) return text(denied);
            }
            return text(await browser.act(action, target, value));
          } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_press",
        "Press a key or chord on the focused element, e.g. Enter, Escape, Tab, Control+A.",
        { key: z.string() },
        async ({ key }) => {
          try { return text(await browser.press(key)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_wait",
        "Wait for text to appear (preferred), or for a short fixed time (max 5s).",
        { text: z.string().optional(), ms: z.number().optional() },
        async ({ text: t, ms }) => {
          try { return text(await browser.waitFor(t, ms)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_set_viewport",
        "Resize the current page to another configured viewport without restarting the test.",
        { viewport: z.string() },
        async ({ viewport }) => {
          try { return text(await browser.setViewport(viewport)); } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_screenshot",
        "Save a screenshot and look at it. Use it for the visual review of each screen (spacing, alignment, colors, cut-off or overlapping content, broken images).",
        { label: z.string().describe("Short name for the step, e.g. 'after-vote'"), fullPage: z.boolean().optional() },
        async ({ label, fullPage }) => {
          try {
            const shot = await browser.screenshot(label, fullPage);
            const same = browser.seenImage(shot.png, shot.file);
            if (same) return text(`Saved ${shot.file}. The screen looks exactly like ${same}, which you've already seen, so the image isn't sent again.`);
            const content: Content[] = [
              { type: "text", text: `Saved ${shot.file}` },
              { type: "image", data: shot.png.toString("base64"), mimeType: "image/png" },
            ];
            return { content };
          } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_layout_check",
        "Measured layout checks on the current screen: page wider than the viewport, off-screen elements, cut-off text (one line with …, cut to N lines, clipped by its own box or by a container) and text spilling out of its box, overlapping elements, tap targets too small, uneven spacing between siblings, near-miss alignment. Returns the issues and a screenshot with each one outlined and numbered.",
        { label: z.string() },
        async ({ label }) => {
          try {
            const r = await browser.layoutCheck(label);
            const lines = r.issues.map((i, n) => `${n + 1}. [${i.severity}] ${i.type} — ${i.element}: ${i.details}`);
            const summary = `Viewport ${r.viewport.width}x${r.viewport.height}, ${r.scannedElements} elements scanned, ${r.issues.length} issue(s). Annotated screenshot: ${r.annotatedScreenshot}\n${lines.join("\n") || "No measured issues."}`;
            const same = browser.seenImage(r.png, r.annotatedScreenshot);
            if (same) return text(`${summary}\nThe screen looks exactly like ${same}, which you've already seen, so the image isn't sent again.`);
            const content: Content[] = [
              { type: "text", text: summary },
              { type: "image", data: r.png.toString("base64"), mimeType: "image/png" },
            ];
            return { content };
          } catch (e) { return fail(e); }
        },
      ),

      tool(
        "browser_logs",
        "Console errors/warnings, uncaught page errors, failed requests, HTTP 4xx/5xx responses and blocked requests since the last call. Check after every meaningful step.",
        {},
        async () => {
          const logs = browser.drainLogs();
          return text(logs.length ? logs.map((l) => `[${l.kind}] ${l.text}`).join("\n") : "Nothing new logged.");
        },
      ),

      tool(
        "record_test_data",
        "Record something the test created in the app (an account, project, post, order…) so it can be cleaned up afterwards.",
        { description: z.string(), url: z.string().optional(), cleanedUp: z.boolean().optional() },
        async ({ description, url, cleanedUp }) => {
          appendFileSync(testDataFile, `- [${cleanedUp ? "x" : " "}] ${description}${url ? ` — ${url}` : ""} (${browser.activeTest?.testCaseId ?? "setup"})\n`);
          return text(`Recorded in ${path.relative(ctx.targetDir, testDataFile)}.`);
        },
      ),
    ],
  });
}
