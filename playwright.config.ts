import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";
import path from "node:path";
import { getTarget, loadConfig, storageStatePath, targetDir } from "./src/config.js";

// Replays the specs the agent saved, with no AI in the loop.
// Run through the CLI, which sets QA_TARGET: npm run replay -- <target>
const targetName = process.env.QA_TARGET;
if (!targetName) throw new Error("Set QA_TARGET, or run: npm run replay -- <target>");
const target = getTarget(targetName);
const { viewports } = loadConfig();
const storageState = storageStatePath(targetName);
const dir = targetDir(targetName);

export default defineConfig({
  testDir: path.join(dir, "specs"),
  outputDir: path.join(dir, "replay-results"),
  retries: 1,
  reporter: [["list"], ["html", { open: "never", outputFolder: path.join(dir, "replay-report") }]],
  use: {
    baseURL: target.baseUrl,
    storageState: target.auth.type !== "none" && existsSync(storageState) ? storageState : undefined,
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  projects: Object.entries(viewports).map(([name, viewport]) => ({ name, use: { viewport } })),
});
