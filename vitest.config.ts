import { defineConfig, configDefaults } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import mdx from "@mdx-js/rollup";
import remarkGfm from "remark-gfm";

import {
  BASE_INCLUDE,
  PARALLEL_TEST_GLOBS,
  ENV_BOUND_EXCLUDES,
  MUTATION_TEST_GLOBS,
  NIGHTLY_ONLY_EXCLUDES,
  TEST_FAST_DEFERRED,
  REPO_ALIAS,
  TEST_TIMEOUT_MS,
} from "./vitest.projects";
import { WeightBalancedSequencer } from "./vitest.sequencer";

// unit-suite.yml sets VITEST_EXCLUDE_ENV_BOUND=1 to drop the env-bound files
// (see vitest.projects.ts). It MUST be a project-level exclude, not a CLI
// `--exclude` flag — vitest ignores CLI `--exclude` once a project defines its
// own `exclude`. Gated so the x-audits' direct `vitest run <file>` (and local
// `pnpm test`) still run those files.
const envBoundExcludes = process.env.VITEST_EXCLUDE_ENV_BOUND === "1" ? ENV_BOUND_EXCLUDES : [];

// The mutation-harness files are excluded from serial UNCONDITIONALLY — they run
// only in the env-gated `mutation` project below (fileParallelism:true, the
// sharding speedup). Project-level exclude, not CLI --exclude (vitest ignores the
// CLI flag once a project defines its own exclude).
const nightlyExcludes = NIGHTLY_ONLY_EXCLUDES;

// test:fast (scripts/test-fast.mjs) overlaps the serial and parallel projects as
// two concurrent processes. Under VITEST_TEST_FAST=1 the parallel project
// excludes TEST_FAST_DEFERRED (re-run in the runner's post-serial epilogue), and
// the Vite cache moves aside so the two concurrent vitest processes never share
// a deps-optimizer dir. Spec: docs/superpowers/specs/2026-07-20-local-suite-wallclock.md §4.1.3.
const testFastExcludes = process.env.VITEST_TEST_FAST === "1" ? TEST_FAST_DEFERRED : [];

// M11 Phase E real-render assertions: per-page smoke tests `await import`
// the .mdx page module. Without an MDX→JS transformer in the Vitest graph
// those imports fail to resolve. `@mdx-js/rollup` plugs into Vitest's Vite
// pipeline; `@next/mdx` is the production build path and stays separate.
// Production runtime is unchanged.
//
// remarkGfm MUST mirror next.config.ts's createMDX remarkPlugins so the test
// MDX pipeline renders the /help catalog tables (Chunk 2) the same way the
// production build does — otherwise vitest would render `| a | b |` as literal
// text and page render-tests would assert against a degraded shape.
//
// The suite is split into two projects (see vitest.projects.ts for the partition
// rationale + single source of truth): a SERIAL project (fileParallelism:false)
// for the DB/fixture-corpus-bound suites, and a PARALLEL project for the
// verified DB-free files (see vitest.projects.ts). This replaces the previous global
// `fileParallelism: false`, which serialized the ENTIRE suite (the largest chunk
// of the unit-suite CI wall-clock). vitest runs the projects in separate
// sequential phases, so the parallel project never overlaps the serial one.
export default defineConfig({
  ...(process.env.VITEST_TEST_FAST === "1" ? { cacheDir: "node_modules/.vite-testfast" } : {}),
  plugins: [
    mdx({
      jsxImportSource: "react",
      providerImportSource: "@mdx-js/react",
      remarkPlugins: [remarkGfm],
    }),
  ],
  test: {
    // Root-level options inherited by BOTH projects via `extends: true`. The
    // node environment is correct even for the React atom tests under
    // tests/components/atoms/ — they pure-server-render via renderToStaticMarkup.
    environment: "node",
    globals: false,
    setupFiles: ["tests/setup.ts"],
    // Timeout floor for the DB-bound suites (BL-CONCURRENT-RETRY-DB-TIMEOUT-FLAKE).
    // Vitest's 5s/10s defaults fit a psql-per-assertion test on a quiet box and
    // not on a loaded 2-core CI runner, where the miss surfaces as a TIMEOUT on
    // healthy code and reds the required `unit-suite` gate until someone re-runs
    // the leg. 242 test files reach a database (counted 2026-08-03 with the
    // guard's own marker set), and after this change none of them carries a
    // budget BELOW the floor, so the floor belongs here, at the root both
    // projects inherit, not sprinkled per-file. A file needing MORE still raises
    // its own (the 90s
    // doc-scan in tests/scripts/validation-report-fixtures.test.ts) — vi.setConfig
    // wins over the config file. Pinned by tests/cross-cutting/db-test-timeout-floor.test.ts,
    // which also bans the OTHER wall-clock budget this class hides behind:
    // vi.waitFor's own 1000ms default, which testTimeout does not govern.
    // Cost: a genuinely hung test burns 30s before failing instead of 5s.
    testTimeout: TEST_TIMEOUT_MS,
    hookTimeout: TEST_TIMEOUT_MS,
    // PR E: weight-balanced --shard partition (the two hot serial files no longer
    // both land in shard 1). No-op unless --shard is passed (vitest gates shard()
    // on config.shard), so local `pnpm test` + the x-audits' `vitest run <file>`
    // are unaffected. Root-level (ProjectConfig omits `sequencer`).
    sequence: { sequencer: WeightBalancedSequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "serial",
          include: BASE_INCLUDE,
          // configDefaults.exclude keeps node_modules/dist/etc. excluded (setting
          // `exclude` overrides the default); then everything in the parallel set
          // is removed so it runs ONLY in the parallel project. New dirs default
          // here (safe).
          exclude: [
            ...configDefaults.exclude,
            ...PARALLEL_TEST_GLOBS,
            ...envBoundExcludes,
            ...nightlyExcludes,
          ],
          fileParallelism: false,
          // Heap ceiling for the single serial forks worker. Floor:
          // tests/cross-cutting/no-absolute-self-redirect.test.ts dies under a 2 GB heap
          // (2,356,363,264 bytes max RSS at death, 10 of 143 tests lost), and AWS-hosted
          // GitHub runners default Node to ~2 GB where Azure ones give ~4 GB (unit-suite-db
          // OOM on PR #993). Cap: x4-no-global-cursor runs here, and its ts-morph walk got
          // twice as slow at 6144 (local, same file: 131.6 s at 6144, 57.0 s and 63.6 s at
          // 4096; on CI it timed out at 240 s). 4096 is the default Azure gave when x4 was
          // fast. Both bounds are pinned by tests/cross-cutting/ciHeapHeadroom.test.ts.
          execArgv: ["--max-old-space-size=4096"],
        },
      },
      {
        extends: true,
        test: {
          name: "parallel",
          include: PARALLEL_TEST_GLOBS,
          // tests/parser/** became a parallel glob in Phase 2, which would
          // otherwise sweep the nightly mutationHarness shards (~102k mutants)
          // into every unit-suite leg — they live ONLY in the env-gated
          // mutation project below. testFastExcludes is empty unless
          // VITEST_TEST_FAST=1 (scripts/test-fast.mjs overlap; spec §4.1.3).
          exclude: [...configDefaults.exclude, ...nightlyExcludes, ...testFastExcludes],
          // Pool: the vitest default (forks). `pool: "threads"` was measured and
          // REJECTED per the spec §4.2 decision procedure: nil local effect
          // (57.1s vs 57.9s on a quiet box) and no CI improvement (max leg 253s
          // vs main's 246-269s). `isolate: false` is separately DEAD — it leaks
          // mock/DOM state across files (spec §1.1). Do not re-propose either
          // without new measurements.
          fileParallelism: true,
          // Heap ceiling for each forks worker. tests/styles/_metaControlOutlineResidue.test.ts
          // compiles Tailwind oracles over scratch corpora and peaks at ~4.1 GB, the V8 default
          // ceiling: 4,107,517,952 bytes max RSS on main at 7e927e927 (96/96), 4,132,438,016 on
          // feat/crew-page-redesign-pr-b (88/96, heap OOM), where the show-panels class strings
          // tipped it over and also failed _metaScratchRootCleanup, whose child run spawns it.
          // A ceiling, not a reservation: workers that need less use less.
          execArgv: ["--max-old-space-size=6144"],
        },
      },
      // Nightly-only third project (sharding spec §3.4): exists ONLY when the
      // workflow/dev opts in, so default discovery (`pnpm test`, unit-suite legs)
      // never even collects the corpus-scale shard files. fileParallelism:true is
      // the whole point — 8 LPT-balanced shards ride vitest's forks pool.
      ...(process.env.VITEST_INCLUDE_MUTATION_HARNESS === "1"
        ? [
            {
              extends: true as const,
              test: {
                name: "mutation",
                include: MUTATION_TEST_GLOBS,
                fileParallelism: true,
              },
            },
          ]
        : []),
    ],
  },
  resolve: {
    alias: REPO_ALIAS(dirname(fileURLToPath(import.meta.url))),
    // Allow `await import("@/app/help/<slug>/page")` to resolve `.mdx`
    // without a literal extension in the import specifier. Mirrors
    // next.config.ts's `pageExtensions` registration of `mdx`.
    extensions: [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json", ".mdx"],
  },
});
