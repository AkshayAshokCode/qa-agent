import { writeFileSync } from "node:fs";
import path from "node:path";
import type { TestStatus } from "./browser.js";

type PlannedCase = { id: string; title: string; platform: string; viewports: string[] };
type CaseState = PlannedCase & {
  results: Record<string, { status: TestStatus; note?: string }>; // latest result per viewport; a retry replaces it
};
type Counts = Record<TestStatus, number>;

const SYMBOL: Record<TestStatus, string> = { pass: "✓", fail: "✗", flaky: "~", blocked: "⊘", unclear: "?" };
// Worst first: a case's status is the worst one across its viewports.
const SEVERITY: TestStatus[] = ["fail", "blocked", "unclear", "flaky", "pass"];

// Tracks how far a run has got, per platform, and keeps progress.json in the
// run folder up to date so the counts survive a long run and can be read back.
export class Progress {
  private cases = new Map<string, CaseState>();
  private readonly file: string;

  constructor(runDir: string, private readonly viewportWidth: (name: string) => number | undefined) {
    this.file = path.join(runDir, "progress.json");
  }

  plan(cases: PlannedCase[]): string {
    for (const c of cases) {
      const prev = this.cases.get(c.id);
      this.cases.set(c.id, { ...c, results: prev?.results ?? {} });
    }
    this.save();
    const perPlatform = Object.entries(this.byPlatform()).map(([p, cs]) => `${cs.length} on ${label(p)}`).join(", ");
    return `Running ${this.cases.size} cases: ${perPlatform}`;
  }

  // Record one viewport's result. Returns the progress lines once the case
  // has a result at every viewport, or null while viewports are still to run.
  record(id: string, viewport: string, status: TestStatus, note?: string): { status: TestStatus; head: string; rest: string[] } | null {
    let c = this.cases.get(id);
    if (!c) {
      // Not in the plan: count it anyway rather than lose it.
      c = { id, title: "", platform: "web", viewports: [viewport], results: {} };
      this.cases.set(id, c);
    }
    if (!c.viewports.includes(viewport)) c.viewports.push(viewport);
    c.results[viewport] = { status, note };
    this.save();

    const status_ = this.caseStatus(c);
    if (!status_) return null;

    const cases = this.byPlatform()[c.platform];
    const done = cases.filter((x) => this.caseStatus(x)).length;
    const pct = Math.round((done / cases.length) * 100);
    const worst = c.viewports.find((v) => c.results[v]?.status === status_);
    const width = worst ? this.viewportWidth(worst) : undefined;
    const where = status_ !== "pass" && c.viewports.length > 1 && worst ? ` at ${width ? `${width}px` : worst}` : "";
    const why = status_ !== "pass" && worst && c.results[worst].note ? ` (${c.results[worst].note})` : "";
    const head = `[${label(c.platform)} · ${done}/${cases.length} · ${pct}%] ${SYMBOL[status_]} ${c.id}${c.title ? ` ${c.title}` : ""}: ${status_.toUpperCase()}${where}${why}`;
    const counts = countsLine(this.counts(cases));
    const rest = [done === cases.length ? `${label(c.platform)} finished: ${counts} out of ${cases.length}` : `${label(c.platform)} so far: ${counts}`];
    return { status: status_, head, rest };
  }

  private caseStatus(c: CaseState): TestStatus | undefined {
    const statuses = c.viewports.map((v) => c.results[v]?.status);
    if (statuses.some((s) => !s)) return undefined;
    return SEVERITY.find((s) => statuses.includes(s));
  }

  private byPlatform(): Record<string, CaseState[]> {
    const out: Record<string, CaseState[]> = {};
    for (const c of this.cases.values()) (out[c.platform] ??= []).push(c);
    return out;
  }

  private counts(cases: CaseState[]): Counts {
    const counts: Counts = { pass: 0, fail: 0, flaky: 0, blocked: 0, unclear: 0 };
    for (const c of cases) {
      const s = this.caseStatus(c);
      if (s) counts[s]++;
    }
    return counts;
  }

  private save() {
    const platforms = Object.fromEntries(Object.entries(this.byPlatform()).map(([p, cases]) => [p, {
      total: cases.length,
      done: cases.filter((c) => this.caseStatus(c)).length,
      ...this.counts(cases),
    }]));
    const cases = [...this.cases.values()].map((c) => ({
      id: c.id, title: c.title, platform: c.platform, status: this.caseStatus(c) ?? (Object.keys(c.results).length ? "running" : "pending"), results: c.results,
    }));
    writeFileSync(this.file, JSON.stringify({ updatedAt: new Date().toISOString(), platforms, cases }, null, 2));
  }
}

const label = (platform: string) => ({ web: "Web", android: "Android", ios: "iOS" })[platform.toLowerCase()] ?? platform;
const countsLine = (n: Counts) => `${n.pass} passed · ${n.fail} failed · ${n.flaky} flaky · ${n.blocked} blocked · ${n.unclear} unclear`;
