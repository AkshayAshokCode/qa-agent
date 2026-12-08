import { mkdirSync, readFileSync, renameSync, rmSync, existsSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { SKILL_DIR, extraHeaders, slugify, type RunContext } from "./config.js";

const LAYOUT_AUDIT_SRC = readFileSync(path.join(SKILL_DIR, "scripts", "layout-audit.js"), "utf8").trim();

export type Target =
  | { role: string; name?: string; exact?: boolean }
  | { text: string; exact?: boolean }
  | { label: string }
  | { placeholder: string }
  | { selector: string };

type LogEntry = { kind: "console" | "pageerror" | "request-failed" | "http-error" | "blocked"; text: string };

export type TestStatus = "pass" | "fail" | "flaky" | "blocked" | "unclear";

export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private current?: { testCaseId: string; viewport: string };
  private logs: LogEntry[] = [];
  private shotCount = 0;
  private readonly allowedOrigin: string;
  private readonly blockedOrigins: string[];
  private readonly appHeaders: Record<string, string>;

  constructor(private readonly ctx: RunContext) {
    this.allowedOrigin = new URL(ctx.target.baseUrl).origin;
    this.appHeaders = extraHeaders(ctx.target);
    this.blockedOrigins = ctx.allowProduction ? [] : ctx.target.productionUrls.map((u) => new URL(u).origin);
    for (const dir of ["screenshots", "videos/tmp", "logs"]) mkdirSync(path.join(ctx.runDir, dir), { recursive: true });
  }

  get activeTest() {
    return this.current;
  }

  // Each test case gets a fresh, signed-in browser context, so tests don't
  // leak state into each other and every video covers exactly one test case.
  async startTest(testCaseId: string, viewportName: string): Promise<string> {
    // One browser, one test at a time: refuse rather than silently end another test.
    if (this.current) throw new Error(`${this.current.testCaseId} (${this.current.viewport}) is still open. Tests run one at a time; it has to end with browser_end_test first.`);
    const viewport = this.ctx.viewports[viewportName];
    if (!viewport) throw new Error(`Unknown viewport "${viewportName}". Options: ${Object.keys(this.ctx.viewports).join(", ")}`);

    this.browser ??= await chromium.launch({ headless: process.env.QA_HEADED !== "1" });
    this.context = await this.browser.newContext({
      viewport,
      baseURL: this.ctx.target.baseUrl,
      storageState: existsSync(this.ctx.storageStatePath) ? this.ctx.storageStatePath : undefined,
      recordVideo: this.ctx.recordMode === "none" ? undefined : { dir: path.join(this.ctx.runDir, "videos", "tmp"), size: viewport },
      isMobile: viewport.width < 600,
      hasTouch: viewport.width < 600,
    });

    // Safety: never let a request reach production, and keep top-level
    // navigation on the app under test.
    await this.context.route("**/*", (route) => {
      const req = route.request();
      let origin: string;
      try {
        origin = new URL(req.url()).origin;
      } catch {
        return route.continue();
      }
      if (this.blockedOrigins.includes(origin)) {
        this.log({ kind: "blocked", text: `Blocked request to production: ${req.method()} ${req.url()}` });
        return route.abort("blockedbyclient");
      }
      if (req.isNavigationRequest() && req.frame() === this.page?.mainFrame() && origin !== this.allowedOrigin) {
        this.log({ kind: "blocked", text: `Blocked navigation away from the app: ${req.url()}` });
        return route.abort("blockedbyclient");
      }
      if (origin === this.allowedOrigin && Object.keys(this.appHeaders).length) {
        return route.continue({ headers: { ...req.headers(), ...this.appHeaders } });
      }
      return route.continue();
    });

    this.page = await this.context.newPage();
    this.page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") this.log({ kind: "console", text: `[${m.type()}] ${m.text()}` });
    });
    this.page.on("pageerror", (e) => this.log({ kind: "pageerror", text: e.message }));
    this.page.on("requestfailed", (r) => {
      const reason = r.failure()?.errorText ?? "failed";
      if (reason !== "net::ERR_BLOCKED_BY_CLIENT" && reason !== "net::ERR_ABORTED") this.log({ kind: "request-failed", text: `${r.method()} ${r.url()} — ${reason}` });
    });
    this.page.on("response", (r) => {
      if (r.status() >= 400) this.log({ kind: "http-error", text: `${r.status()} ${r.request().method()} ${r.url()}` });
    });

    this.current = { testCaseId, viewport: viewportName };
    this.logs = [];
    this.shotCount = 0;
    this.lastImage = undefined;
    return `Started ${testCaseId} on ${viewportName} (${viewport.width}x${viewport.height}), signed in: ${existsSync(this.ctx.storageStatePath)}.`;
  }

  async endTest(status: TestStatus): Promise<string> {
    if (!this.context || !this.current) return "No test is running.";
    const { testCaseId, viewport } = this.current;
    const video = this.page?.video();
    await this.context.close(); // finalizes the video file
    let note = "No recording.";
    if (video) {
      const tmp = await video.path();
      const keep = this.ctx.recordMode === "all" || (this.ctx.recordMode === "failures" && status !== "pass");
      if (keep) {
        // A retry of the same case gets its own file instead of overwriting the first attempt.
        const base = path.join(this.ctx.runDir, "videos", `${slugify(testCaseId)}-${viewport}-${status}`);
        let dest = `${base}.webm`;
        for (let n = 2; existsSync(dest); n++) dest = `${base}-attempt${n}.webm`;
        renameSync(tmp, dest);
        note = `Recording: ${path.relative(this.ctx.runDir, dest)}`;
      } else {
        rmSync(tmp, { force: true });
        note = "Recording discarded (passed).";
      }
    }
    this.context = undefined;
    this.page = undefined;
    this.current = undefined;
    return `Ended ${testCaseId} [${viewport}] as ${status}. ${note}`;
  }

  async close() {
    if (this.current) await this.endTest("unclear");
    await this.browser?.close();
    rmSync(path.join(this.ctx.runDir, "videos", "tmp"), { recursive: true, force: true });
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("No test is running. Call browser_start_test first.");
    return this.page;
  }

  private log(entry: LogEntry) {
    this.logs.push(entry);
    const label = this.current ? `${this.current.testCaseId}/${this.current.viewport}` : "-";
    appendFileSync(path.join(this.ctx.runDir, "logs", "browser.log"), `${new Date().toISOString()} ${label} ${entry.kind} ${entry.text}\n`);
  }

  locate(target: Target): Locator {
    const page = this.requirePage();
    if ("role" in target) return page.getByRole(target.role as Parameters<Page["getByRole"]>[0], { name: target.name, exact: target.exact });
    if ("text" in target) return page.getByText(target.text, { exact: target.exact });
    if ("label" in target) return page.getByLabel(target.label);
    if ("placeholder" in target) return page.getByPlaceholder(target.placeholder);
    return page.locator(target.selector);
  }

  // Accessible name of what a click would hit — used for the risky-action check.
  async describeTarget(target: Target): Promise<string> {
    const loc = this.locate(target).first();
    const text = await loc.evaluate((el) => (el.getAttribute("aria-label") || (el as HTMLElement).innerText || "").trim()).catch(() => "");
    return [JSON.stringify(target), text].filter(Boolean).join(" ");
  }

  async navigate(urlOrPath: string): Promise<string> {
    const page = this.requirePage();
    const url = new URL(urlOrPath, this.ctx.target.baseUrl);
    if (url.origin !== this.allowedOrigin) throw new Error(`Refusing to open ${url.origin}: only ${this.allowedOrigin} is allowed.`);
    const res = await page.goto(url.toString(), { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    return `Opened ${page.url()} (HTTP ${res?.status() ?? "?"}). Title: ${await page.title()}`;
  }

  // Every tool result stays in the conversation and is re-sent on each later
  // turn, so long trees are capped; `within` narrows the tree to one region.
  async snapshot(within?: string): Promise<string> {
    const page = this.requirePage();
    const root = within ? page.locator(within).first() : page.locator("body");
    const tree = await root.ariaSnapshot({ timeout: 5000 }).catch(() => {
      throw new Error(within ? `Nothing matches "${within}" on this page. Call browser_snapshot without within to see the whole page.` : "Couldn't read the page.");
    });
    const MAX = 12000;
    const body = tree.length <= MAX ? tree
      : `${tree.slice(0, MAX)}\n… (cut: ${tree.length - MAX} more characters. Call again with \`within\`, e.g. "main", "form", "[role=dialog]", to see one region.)`;
    return `URL: ${page.url()}${within ? ` (within ${within})` : ""}\n\n${body}`;
  }

  // An image identical to the last one sent in this test isn't sent again.
  private lastImage?: { hash: string; file: string };
  seenImage(png: Buffer, file: string): string | null {
    const hash = createHash("sha1").update(png).digest("hex");
    if (this.lastImage?.hash === hash) return this.lastImage.file;
    this.lastImage = { hash, file };
    return null;
  }

  async act(action: "click" | "fill" | "check" | "uncheck" | "select" | "hover", target: Target, value?: string): Promise<string> {
    const page = this.requirePage();
    const loc = this.locate(target);
    const count = await loc.count();
    if (count === 0) throw new Error(`No element matches ${JSON.stringify(target)}. Take a browser_snapshot to see what's on screen.`);
    const el = loc.first();
    switch (action) {
      case "click": await el.click({ timeout: 10000 }); break;
      case "fill": await el.fill(value ?? "", { timeout: 10000 }); break;
      case "check": await el.check({ timeout: 10000 }); break;
      case "uncheck": await el.uncheck({ timeout: 10000 }); break;
      case "select": await el.selectOption(value ?? "", { timeout: 10000 }); break;
      case "hover": await el.hover({ timeout: 10000 }); break;
    }
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return `${action} done${count > 1 ? ` (first of ${count} matches — be more specific if that was wrong)` : ""}. Now at ${page.url()}`;
  }

  async press(key: string): Promise<string> {
    await this.requirePage().keyboard.press(key);
    return `Pressed ${key}.`;
  }

  async waitFor(text: string | undefined, ms: number | undefined): Promise<string> {
    const page = this.requirePage();
    if (text) {
      await page.getByText(text).first().waitFor({ timeout: Math.min(ms ?? 10000, 20000) });
      return `"${text}" is visible.`;
    }
    await page.waitForTimeout(Math.min(ms ?? 1000, 5000));
    return `Waited ${Math.min(ms ?? 1000, 5000)}ms.`;
  }

  async setViewport(name: string): Promise<string> {
    const viewport = this.ctx.viewports[name];
    if (!viewport) throw new Error(`Unknown viewport "${name}".`);
    await this.requirePage().setViewportSize(viewport);
    if (this.current) this.current.viewport = name;
    return `Viewport is now ${name} (${viewport.width}x${viewport.height}).`;
  }

  private nextShotPath(label: string): string {
    const t = this.current ? `${slugify(this.current.testCaseId)}-${this.current.viewport}` : "misc";
    this.shotCount += 1;
    return path.join(this.ctx.runDir, "screenshots", `${t}-${String(this.shotCount).padStart(2, "0")}-${slugify(label)}.png`);
  }

  async screenshot(label: string, fullPage = false): Promise<{ file: string; png: Buffer }> {
    const file = this.nextShotPath(label);
    const png = await this.requirePage().screenshot({ path: file, fullPage });
    return { file: path.relative(this.ctx.runDir, file), png };
  }

  // Measured layout checks, plus a screenshot with every issue outlined and numbered.
  async layoutCheck(label: string) {
    const page = this.requirePage();
    const viewport = page.viewportSize();
    const minTapTarget = viewport && viewport.width < 600 ? 44 : 24;
    const result = (await page.evaluate(`${LAYOUT_AUDIT_SRC}(${JSON.stringify({ minTapTarget })})`)) as {
      viewport: { width: number; height: number };
      scannedElements: number;
      issues: Array<{ type: string; severity: string; element: string; details: string; rect?: { x: number; y: number; w: number; h: number } }>;
    };

    const boxes = result.issues.map((issue, i) => ({ n: i + 1, rect: issue.rect, severity: issue.severity })).filter((b) => b.rect);
    await page.evaluate((items) => {
      const layer = document.createElement("div");
      layer.setAttribute("data-qa-overlay", "");
      layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
      for (const { n, rect, severity } of items) {
        if (!rect) continue;
        const color = severity === "high" ? "#ff1f4b" : severity === "medium" ? "#ff9f1a" : "#2f9bff";
        const b = document.createElement("div");
        b.style.cssText = `position:absolute;left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px;outline:2px solid ${color};outline-offset:1px`;
        const tag = document.createElement("span");
        tag.textContent = String(n);
        tag.style.cssText = `position:absolute;left:-2px;top:-16px;background:${color};color:#fff;font:bold 11px/14px sans-serif;padding:0 4px;border-radius:3px`;
        b.appendChild(tag);
        layer.appendChild(b);
      }
      document.body.appendChild(layer);
    }, boxes);
    const shot = await this.screenshot(`layout-${label}`);
    await page.evaluate(() => document.querySelectorAll("[data-qa-overlay]").forEach((n) => n.remove()));
    return { ...result, annotatedScreenshot: shot.file, png: shot.png };
  }

  // Returns and clears everything logged since the last call.
  drainLogs(): LogEntry[] {
    const out = this.logs;
    this.logs = [];
    return out;
  }
}
