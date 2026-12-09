import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { premise } from "../_shared/premise";

/**
 * Every GitHub-hosted runner label is pinned to a versioned image, never a
 * floating `*-latest` alias.
 *
 * `ubuntu-latest` moved from Ubuntu 24.04 to 26.04 around 2026-11-15 without
 * any change in this repo. Playwright 1.59.1 has no Ubuntu 26.04 build (support
 * landed in 1.61), so every job that runs `playwright install chromium` began
 * failing with "Playwright does not support chromium on ubuntu26.04-x64": the
 * mutation-harness source shards, mutation-browser and dev-gate-e2e nightlies
 * all went red the same night, and unit-suite / crew-e2e / app-e2e would have
 * failed on the next pull request. Moving to a newer image is fine, but it has
 * to be a commit that also bumps Playwright, not something GitHub does to us.
 */
const ROOT = process.cwd();
const WORKFLOW_DIR = ".github/workflows";

type Job = { "runs-on"?: unknown };
type Workflow = { jobs?: Record<string, Job> };

/** Every runner label a workflow's jobs name, as `<job>: <label>` pairs. */
function runnerLabels(source: string): Array<{ job: string; label: string }> {
  const workflow = (parseYaml(source) ?? {}) as Workflow;
  const out: Array<{ job: string; label: string }> = [];
  for (const [job, body] of Object.entries(workflow.jobs ?? {})) {
    const runsOn = body?.["runs-on"];
    const raw =
      runsOn !== null && typeof runsOn === "object" && !Array.isArray(runsOn)
        ? (runsOn as { labels?: unknown }).labels
        : runsOn;
    const labels = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    for (const label of labels) out.push({ job, label: String(label) });
  }
  return out;
}

const isFloating = (label: string): boolean => /-latest$/.test(label.trim());

function workflowFiles(): string[] {
  return readdirSync(join(ROOT, WORKFLOW_DIR))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(WORKFLOW_DIR, name));
}

describe("workflow runner labels are pinned", () => {
  it("the detector flags a floating label in every runs-on form", () => {
    const forms = [
      "jobs:\n  a:\n    runs-on: ubuntu-latest\n",
      "jobs:\n  a:\n    runs-on: [ubuntu-latest]\n",
      "jobs:\n  a:\n    runs-on:\n      labels: ubuntu-latest\n",
    ];
    for (const source of forms) {
      expect(
        runnerLabels(source).filter(({ label }) => isFloating(label)),
        source,
      ).toHaveLength(1);
    }
    expect(
      runnerLabels("jobs:\n  a:\n    runs-on: ubuntu-24.04\n").filter(({ label }) =>
        isFloating(label),
      ),
    ).toEqual([]);
  });

  it("no job in .github/workflows runs on a *-latest image", () => {
    const all = workflowFiles().flatMap((file) =>
      runnerLabels(readFileSync(join(ROOT, file), "utf8")).map((entry) => ({ file, ...entry })),
    );
    premise("runner labels read from .github/workflows", all.length, 0);
    const floating = all
      .filter(({ label }) => isFloating(label))
      .map(({ file, job, label }) => `${file} ${job}: ${label}`);
    expect(floating).toEqual([]);
  });
});
