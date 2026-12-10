import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import playwrightConfig from "@/playwright.config";
import vitestConfig from "@/vitest.config";

import { premise } from "../_shared/premise";

/**
 * The heavy Node processes in the required checks set their own heap ceiling
 * instead of inheriting V8's default, which scales with the runner's RAM.
 *
 * From 2026-12 GitHub serves ubuntu-24.04 and ubuntu-latest jobs from two
 * fleets. Azure runners give Node a ~4 GB default heap; AWS (us-west-2) runners
 * give ~2 GB. The same commit passed on Azure and died with "JavaScript heap
 * out of memory" on AWS in PR #993 (run 48433888557 and siblings), in two
 * required checks:
 *   - x2-no-raw-codes: `pnpm gen:internal-code-enums` peaks at 3.6 GB RSS
 *     under a 4 GB heap and dies under a 2 GB one (measured locally).
 *   - unit-suite-db: a `serial` forks worker running
 *     tests/cross-cutting/no-absolute-self-redirect.test.ts dies under a 2 GB
 *     heap (2.36 GB RSS at death, 10 of 143 tests lost).
 *
 * `NODE_OPTIONS` cannot carry the ceiling: scripts/ci/assert-pnpm-sources-clean.sh
 * rejects it in unit-suite.yml and x-audits.yml, because a NODE_OPTIONS preload
 * can exit node before any test runs. So the flag rides each command instead.
 * A ceiling, not a reservation: a process that needs less uses less.
 *
 * The e2e jobs hit the same split in their Playwright web servers. On PRs #994
 * and #995, `next build` died at the AWS default heap during "Running
 * TypeScript" (crew-e2e, phantom-gap-e2e, app-e2e). Those web servers DO take
 * NODE_OPTIONS, and must: next build runs its type check in a worker
 * (node_modules/next/dist/build/type-check.js), and Next builds that worker's
 * heap flags from NODE_OPTIONS alone (node_modules/next/dist/lib/worker.js), so
 * a flag on the parent's command line never reaches it. The guard above does
 * not cover playwright.config.ts, and no e2e workflow is in its scan.
 */
const FLOOR_MB = 4096;

function heapCeilingMb(args: readonly string[]): number | null {
  for (const arg of args) {
    const m = /^--max-old-space-size=(\d+)$/.exec(arg);
    if (m) return Number(m[1]);
  }
  return null;
}

type ProjectTest = { name?: string; execArgv?: string[] };

describe("CI heap headroom does not depend on the runner's RAM", () => {
  it("the helper reads a ceiling and rejects lookalikes", () => {
    expect(heapCeilingMb(["--max-old-space-size=6144"])).toBe(6144);
    expect(heapCeilingMb(["--max-semi-space-size=64"])).toBeNull();
    expect(heapCeilingMb([])).toBeNull();
  });

  it("every vitest project's forks workers set a heap ceiling at or above the floor", () => {
    const projects = (vitestConfig.test?.projects ?? []) as Array<{ test?: ProjectTest }>;
    const unitProjects = projects
      .map((p) => p.test)
      .filter((t): t is ProjectTest => t?.name === "serial" || t?.name === "parallel");
    premise("unit-suite projects found in vitest.config.ts", unitProjects.length, 1);
    const ceilings = Object.fromEntries(
      unitProjects.map((t) => [t.name, heapCeilingMb(t.execArgv ?? [])]),
    );
    expect(ceilings).toEqual({
      serial: expect.any(Number),
      parallel: expect.any(Number),
    });
    for (const [name, mb] of Object.entries(ceilings)) {
      expect(mb, `${name} execArgv heap ceiling`).toBeGreaterThanOrEqual(FLOOR_MB);
    }
    // A cap on serial too: x4-no-global-cursor runs in it, and its ts-morph walk of
    // every project file got about twice as slow at a 6144 MB ceiling. On Azure
    // runners it took 71-137 s before 6144 landed (9cd0d531f) and 202-245 s after,
    // timing out at 240 s on d4f809618. 4096 is the ~4 GB default Azure runners gave
    // when it was fast.
    const SERIAL_CAP_MB = 4096;
    expect(ceilings.serial, "serial execArgv heap ceiling").toBeLessThanOrEqual(SERIAL_CAP_MB);
  });

  it("the x2 generator sets a heap ceiling at or above the floor", () => {
    const scripts = (
      JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }
    ).scripts;
    const command = scripts["gen:internal-code-enums"] ?? "";
    expect(command.split(/\s+/)[0]).toBe("tsx");
    const mb = heapCeilingMb(command.split(/\s+/));
    expect(mb, command).not.toBeNull();
    expect(mb as number).toBeGreaterThanOrEqual(FLOOR_MB);
  });

  it("every Playwright web server sets a NODE_OPTIONS heap ceiling at or above the floor", () => {
    const servers = [playwrightConfig.webServer ?? []].flat();
    // Unfiltered here (no HELP_DOCS_WALKER_ONLY / CREW_E2E_ONLY / DEV_GATE_ONLY in
    // the unit run), so every entry the e2e jobs can select is in view.
    premise("web servers found in playwright.config.ts", servers.length, 4);
    const ceilings = servers.map((server) => ({
      url: server.url,
      mb: heapCeilingMb((server.env?.NODE_OPTIONS ?? "").split(/\s+/)),
    }));
    for (const { url, mb } of ceilings) {
      expect(mb, `${url} NODE_OPTIONS heap ceiling`).not.toBeNull();
      expect(mb as number, `${url} NODE_OPTIONS heap ceiling`).toBeGreaterThanOrEqual(FLOOR_MB);
    }
  });
});
