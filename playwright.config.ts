import { defineConfig, devices } from "@playwright/test";
import { CAPTURE_LAUNCH_ARGS } from "./scripts/capture-launch-args";
import { localDatabaseUrl } from "./scripts/local-database-url";

// Local sibling-worktree escape hatch: a LIVE sibling session's dev server on
// :3000 would be silently reused (reuseExistingServer) and serve the WRONG
// code. E2E_PORT relocates the baseline server + its baseURLs for THIS run
// only; unset (and in CI) everything stays on 3000 exactly as before.
const E2E_PORT = process.env.E2E_PORT ?? "3000";

// Heap ceiling for every web server below: `pnpm build`, `next start` and `next dev`
// all inherit it. GitHub's AWS-hosted runners give Node a ~2 GB default heap where
// Azure ones give ~4 GB, and `next build` died at the AWS default during "Running
// TypeScript" (crew-e2e on PR #994, app-e2e and crew-e2e on PR #995). It has to be
// NODE_OPTIONS, not a CLI flag: next build type-checks in a worker whose heap flags
// Next builds from NODE_OPTIONS alone (node_modules/next/dist/lib/worker.js).
// Appended, so any ambient flags survive. Every entry's env carries it;
// tests/cross-cutting/ciHeapHeadroom.test.ts fails on one that does not.
const WEB_SERVER_NODE_OPTIONS = [process.env.NODE_OPTIONS, "--max-old-space-size=6144"]
  .filter(Boolean)
  .join(" ");

/**
 * Playwright config — three test surfaces:
 *
 *   1. mobile-safari / desktop-chromium — M0 baseline regression projects
 *      (run against a generic dev server on port 3000).
 *   2. dev-build — built with ADMIN_DEV_PANEL_ENABLED=true on port 3001;
 *      validates that /admin/dev is reachable (with admin) and rejects
 *      non-admin (403) under the dev build artifact.
 *   3. prod-build — built with ADMIN_DEV_PANEL_ENABLED unset on port 3002;
 *      validates that /admin/dev returns 404 even for an authenticated admin,
 *      proving the build-artifact gate (NOT just runtime env state).
 *
 * CARVE-OUT: these blanket "/admin/dev 404 in prod" statements cover the dev
 * PANEL + source-link-dim + telemetry-dim harnesses only. /admin/dev/telemetry
 * is the deliberate PROD-available exception (developer-gated at runtime, not
 * build-gated).
 *
 * The dev-build / prod-build approach was ratified during M3 spec review:
 * a single build with runtime-toggled env defeats the build-artifact gate.
 * See docs/superpowers/plans/2026-04-30-fxav-crew-pages-v1/03-04-tiles.md:13-19.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false, // multiple webServer ports + shared dev.* state requires serialization
  // Single-worker run. Suites sharing the Waldorf seed mutate its
  // crew_members / rooms / transportation rows between cases, and two
  // workers running file-level parallel would race those mutations — e.g.
  // one suite strips a viewer's role_flags while another asserts
  // visibility for the same identity. Serialize.
  //
  // The M4 tile suites that first motivated this were deleted 2026-08-09
  // (superseded — spec docs/superpowers/specs/ci/
  // 2026-08-09-resurrect-mobile-safari-e2e-design.md §2.3). The constraint
  // still binds: crew-page.spec.ts mutates the seed's room A/V in beforeAll.
  // (right-now-transitions.spec.ts is a live DB writer too — un-skipped
  // 2026-08-10, M-wave 2 W-E2E — but it seeds a fresh per-test show and writes
  // only its own rows, never the shared Waldorf seed. It is serialized here for
  // the shared dev.* stack, not for seed contention.)
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${E2E_PORT}`,
    trace: "on-first-retry",
    viewport: { width: 390, height: 844 }, // mobile-primary per §8.4
  },
  projects: [
    {
      // Mobile-primary project. Covers M0 baseline (sample.spec.ts) AND the
      // crew page (crew-page.spec.ts) — both run against the generic dev server
      // on port 3000 because the public crew route doesn't depend on any of the
      // dev-build / prod-build env gates. That route is
      // /show/[slug]/[shareToken]; the slug-only /show/[slug] form this comment
      // used to name has no page.tsx and is retired.
      name: "mobile-safari",
      // `picker-flow` and `stage-restricted-crew-schedule` deliberately do NOT run
      // here — both are in desktop-chromium, and for the same cookie reason.
      // Measured 2026-07-25: over plain http WebKit refuses to STORE the server's
      // own Set-Cookie for the `__Host-`-prefixed, Secure picker envelope, so the
      // first-contact bootstrap and any real selection never persist and a
      // correct implementation reads as broken. Chromium's localhost exemption
      // DOES store it, which is why the suite lives there. (Chromium has the
      // mirror-image limit — its CDP rejects addCookies for a `__Host-` cookie —
      // so that suite stages state by driving the picker instead of injecting.)
      // `canonical-class-dimensions` is mobile-safari ONLY (AC-11): both its targets'
      // precedents live here, and it is deliberately NOT named `canonical-layout-dimensions`
      // — that would substring-match the `layout-dimensions` alternative in BOTH projects
      // and silently run where it was never meant to.
      // `tap-target-inline-controls.layout` is mobile-safari ONLY for the same
      // reason its floors matter most on a phone: sites 6/7 are the tel:/mailto:
      // links an operator taps from a load-out card. Its dot is escaped so the
      // alternative cannot match a neighbouring basename.
      testMatch:
        /(confirm-focus-probe|font-rendering-census|sample|crew-page|tap-target-inline-controls\.layout|crew-section-toggle|report-modal|canonical-class-dimensions|crew-layout-dimensions|admin-layout-dimensions|admin-nav-layout-dimensions|control-outline-dimensions\.layout|control-outline-contrast\.live|control-outline-pill\.route|theme-toggle|empty-state-reachability|admin-layout|admin-lifecycle-layout|admin-changes-feed-layout|admin-lifecycle-transitions|admin-parse-panel|sign-in-page|me-page|onboarding-wizard-step1|admin-phase2-surfaces|no-raw-codes|help-pages|notify-toggles|needs-attention-page|root-landing)\.spec\.ts/,
      use: {
        ...devices["iPhone 14"],
        viewport: { width: 390, height: 844 },
        // M5 §B Task 5.7 I2: 127.0.0.1 (NOT localhost) — matches the
        // explicit `-H 127.0.0.1` binding on the port-3000 webServer
        // and the auth-chain spec's TEST_BASE_URL. Avoids dual-stack
        // ::1 vs 127.0.0.1 mismatch on macOS / Linux.
        baseURL: `http://127.0.0.1:${E2E_PORT}`,
      },
    },
    {
      name: "desktop-chromium",
      testMatch:
        /(admin-upstream-retry|picker-flow|crew-search|stage-restricted-crew-schedule|sample|font-binding|right-now-transitions|crew-wide-nav|report-modal|crew-layout-dimensions|admin-layout-dimensions|admin-nav-layout-dimensions|source-link-dimensional|telemetry-layout|theme-toggle|theme-persistence-note|bell-panel-layout|admin-changes-feed-layout|admin-layout|admin-parse-panel|admin-route-boundaries|staged-preview|admin-settings-admins-refresh|roles-settings-layout|developer-tier|sign-in-page|me-page|notify-toggles|needs-attention-page|root-landing|published-review-modal\.interactions|published-review-modal\.deeplink|published-review-modal\.layout|published-review-modal\.prefetch|published-review-modal\.reopen|published-review-modal\.closeFreshness|published-review-modal\.realtime|published-review-modal\.crew-actions|step3-review-modal\.interactions|step3-review-modal\.agenda|wizard-attention-menu|warning-panel-polish|dev-capture|published-show-attention|alert-action-links|nojs-loading-notice|font-rendering-census|needs-attention-holds|rowactions-geometry|forcedColors)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        // M5 §B Task 5.7 I2: see mobile-safari baseURL comment.
        baseURL: `http://127.0.0.1:${E2E_PORT}`,
      },
    },
    {
      // Crew page saved copy (spec docs/superpowers/specs/2026-10-26-crew-offline-saved-copy-design.md
      // §7), Chromium half. Both offline projects drive the production server through a
      // loopback proxy that refuses or holds requests (tests/e2e/helpers/crewOfflineProxy.ts);
      // the cases navigate to the proxy origin the fixture hands them, never to baseURL.
      // Chromium alone runs the realtime spec: the realtime path is engine-independent
      // client code, and one engine proves it.
      name: "crew-offline-chromium",
      testMatch:
        /(crew-offline|crew-offline-layout|crew-offline-realtime|crew-offline-reports)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
      },
    },
    {
      // WebKit half. Over plain http WebKit never stores the `__Host-` picker cookie, so
      // the fixture sends WebKit to the proxy's https listener, whose certificate is a
      // per-run throwaway: ignoreHTTPSErrors covers that loopback origin and nothing else.
      name: "crew-offline-webkit",
      testMatch: /(crew-offline|crew-offline-layout|crew-offline-reports)\.spec\.ts/,
      use: {
        ...devices["iPhone 14"],
        viewport: { width: 390, height: 844 },
        ignoreHTTPSErrors: true,
      },
    },
    {
      name: "dev-build",
      // Explicit allow-list: a spec absent from this regex runs NOWHERE and
      // silently proves nothing. attention-modal-gallery needs the built
      // ADMIN_DEV_PANEL_ENABLED=true artifact and its own port, so it belongs
      // here rather than on the :3000 project a sibling worktree can occupy.
      testMatch: /(admin-dev|attention-modal-gallery)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        baseURL: "http://localhost:3001",
      },
    },
    {
      name: "prod-build",
      testMatch: /admin-dev\.spec\.ts/,
      // Run after dev-build so the shared admin fixture user is not racing
      // multiple webServers' signInAs paths concurrently. Playwright's
      // `dependencies` field enforces project-level serialization.
      dependencies: ["dev-build"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        baseURL: "http://localhost:3002",
      },
    },
    {
      // Round 1 Finding 1 regression project. Built with
      // ADMIN_DEV_PANEL_ENABLED UNSET (production posture) but STARTED with
      // ADMIN_DEV_PANEL_ENABLED=true at runtime. Tests verify /admin/dev is
      // STILL 404 — proving the gate is a true build-artifact decision, not
      // just a runtime env-var check that an attacker / operator typo could
      // flip live.
      name: "prod-runtime-flip",
      testMatch: /admin-dev\.spec\.ts/,
      // Run after prod-build (which runs after dev-build) for the same
      // serialization reason: the admin fixture user is shared across
      // projects via the auth.users table.
      dependencies: ["prod-build"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        baseURL: "http://localhost:3003",
      },
    },
    {
      // Phase F.4: setup-project pattern for the screenshot harness.
      // Setup projects run real test files. A default-exported
      // `globalSetup()` function here would not execute.
      name: "screenshots-help-setup",
      testMatch: /screenshots-help-setup\.ts/,
    },
    {
      name: "screenshots-help",
      testMatch: /help-screenshots-clock-pipeline\.spec\.ts/,
      dependencies: ["screenshots-help-setup"],
      use: {
        ...devices["Desktop Chrome"],
        baseURL: "http://localhost:3004",
        colorScheme: "light",
        contextOptions: {
          reducedMotion: "reduce",
        },
        launchOptions: {
          // Shared with captureAll() + playwright.screenshots.config.ts so
          // the clock-pipeline spec runs the same raster path under
          // `pnpm test:e2e` as under `pnpm screenshot:help` (Codex R3, PR #22).
          // Rationale for each flag: scripts/capture-launch-args.ts.
          args: CAPTURE_LAUNCH_ARGS,
        },
        locale: "en-US",
        timezoneId: "America/New_York",
        viewport: { width: 1280, height: 800 },
      },
    },
    // Note: the WebP-writing `screenshots-help-capture` project lives ONLY
    // in `playwright.screenshots.config.ts`. Keeping it out of the default
    // config means `pnpm test:e2e` cannot inadvertently overwrite the
    // committed x64-Linux WebP baselines with host-architecture bytes
    // (the byte-comparison CI gate discipline — Phase F r3 / r5).
    // `pnpm screenshot:help` remains the only path that runs captureAll().
    {
      name: "help-docs-setup",
      testMatch: /help-docs-setup\.ts/,
    },
    {
      name: "help-docs",
      testMatch: /(deep-link-walker|help-auth|help-mobile|help-typography)\.spec\.ts/,
      dependencies: ["help-docs-setup"],
      use: {
        ...devices["iPhone 14"],
        baseURL: "http://localhost:3004",
        contextOptions: {
          reducedMotion: "reduce",
        },
        locale: "en-US",
        timezoneId: "America/New_York",
        viewport: { width: 390, height: 844 },
      },
    },
    {
      // M12.12 Task 11: desktop pass of the deep-link affordance walker.
      // Same server/setup as help-docs but a 1280x800 desktop viewport (no
      // iPhone device spread) so desktop-only matrix rows (visibleAt:
      // "desktop", e.g. the dashboard needs-attention inbox tooltip) are
      // actually exercised — the walker skips rows per walksAt() at runtime.
      // ONLY the walker spec runs here: the help-auth / help-mobile specs in
      // the shared help-docs testMatch are mobile-shaped.
      name: "help-docs-desktop",
      testMatch: /(deep-link-walker|help-typography|help-tour-layout-dimensions)\.spec\.ts/,
      dependencies: ["help-docs-setup"],
      use: {
        baseURL: "http://localhost:3004",
        contextOptions: {
          reducedMotion: "reduce",
        },
        locale: "en-US",
        timezoneId: "America/New_York",
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  // In CI the help-affordances walker boots ONLY the :3004 server: the five
  // entries below share one source tree, and scripts/with-admin-dev-flag.mjs
  // physically holds app/admin/dev aside during flag-UNSET builds — parallel
  // cold builds race that window (real-CI round 3: the :3000 type-check died
  // on a missing app/admin/dev/page.js mid-hold). The help-docs-setup /
  // help-docs / help-docs-desktop projects all target :3004 exclusively
  // (project baseURL), so HELP_DOCS_WALKER_ONLY=1 keeps CI to one build.
  // Local runs without the flag boot everything, unchanged.
  webServer: [
    {
      // M0 baseline server — widened in M5 §B to support the auth-chain
      // spec (signInAs(ADMIN_FIXTURE) / signInAs(NON_ADMIN_CREW_FIXTURE)
      // POSTs /api/test-auth/set-session, so the baseline server needs
      // the same ENABLE_TEST_AUTH+TEST_AUTH_SECRET pair the dev-build /
      // prod-build webServers carry). The endpoint's gates (host
      // allowlist, email allowlist, create-only) keep the surface
      // bounded; the secret is the same per-run constant the other
      // servers use.
      //
      // Hostname binding (M5 §B Task 5.7 I2 fix): the auth-chain spec
      // uses 127.0.0.1 as TEST_BASE_URL because Playwright's addCookies
      // rejects "localhost" as a domain attribute. On dual-stack systems
      // where `localhost` resolves to `::1`, a server bound to "localhost"
      // alone may not be reachable via 127.0.0.1. We bind explicitly to
      // 127.0.0.1 via Next.js's `-H` flag (dev) / `--hostname` (start)
      // and continue to use `url: http://127.0.0.1:3000` so Playwright's
      // readiness probe targets the same address tests do. Other server
      // entries (3001/3002/3003) only exercise admin-dev specs which
      // don't use addCookies and aren't affected.
      //
      // ADMIN_DEV_PANEL_ENABLED=true is also set so the chain-adapter's
      // requireAdmin() call (after isAdminSession success — controller
      // Issue 5 + plan §276) can pass requireAdmin's build-time gate. The
      // /admin/dev page itself isn't exercised on this project (only the
      // admin-dev project hits it), so the wider gate doesn't affect any
      // other test surface.
      command: process.env.CI
        ? "JWT_SIGNING_SECRET=redeem-link-test-secret-32-bytes-min ADMIN_DEV_PANEL_ENABLED=true ENABLE_TEST_AUTH=true TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP pnpm build && JWT_SIGNING_SECRET=redeem-link-test-secret-32-bytes-min ADMIN_DEV_PANEL_ENABLED=true ENABLE_TEST_AUTH=true TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP pnpm start -H 127.0.0.1 -p " +
          E2E_PORT
        : "JWT_SIGNING_SECRET=redeem-link-test-secret-32-bytes-min ADMIN_DEV_PANEL_ENABLED=true ENABLE_TEST_AUTH=true TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP pnpm dev -H 127.0.0.1 -p " +
          E2E_PORT,
      // Playwright forwards a web server's stderr by default but its stdout ONLY on an explicit
      // "pipe" (its web-server plugin gates the two streams differently). `log.debug` reaches
      // stdout, so without this every SUPABASE_UPSTREAM_FAULT record is discarded inside
      // Playwright before app-e2e.yml's redirect could capture it. No other log level is
      // available: warn and error persist, and info persists whenever it carries a code.
      stdout: "pipe" as const,
      env: {
        NODE_OPTIONS: WEB_SERVER_NODE_OPTIONS,
        // NEVER the ambient TEST_DATABASE_URL. `.env.local` points it at the REMOTE
        // validation project for the schema-parity gates, and `next dev` / `next start`
        // load `.env.local` INSIDE this server, so an absent key lets the remote value
        // straight back in. Both names carry the same LOCAL DSN. Rationale and probes:
        // docs/superpowers/specs/ci/2026-08-28-local-e2e-webserver-validation-pooler.md
        DATABASE_URL: localDatabaseUrl(),
        TEST_DATABASE_URL: localDatabaseUrl(),
        // Blank, never absent: `next start` loads `.env.local` without replacing a set
        // variable, and `parseRepo` (lib/github/issues.ts) throws on an empty repo before
        // any network call. So no e2e request can file a real issue, whatever the route
        // does: crew-offline-reports.spec.ts sends real POSTs through this server.
        GITHUB_REPO: "",
        GITHUB_API_TOKEN: "",
      },
      url: `http://127.0.0.1:${E2E_PORT}`,
      reuseExistingServer: !process.env.CI,
      // 300s in CI: the crew-e2e job (CREW_E2E_ONLY) boots ONLY this server and it
      // cold-`pnpm build`s before `start` — the prior 120s never ran in CI (no job
      // booted :3000) and is too short for a cold Next build. Mirrors the
      // dev-gate/:3001-3003 servers' 300_000.
      timeout: process.env.CI ? 300_000 : 60_000,
    },
    {
      // dev-build artifact (port 3001) — built with ADMIN_DEV_PANEL_ENABLED=true
      // via the canonical `pnpm build` script (which routes through
      // scripts/with-admin-dev-flag.mjs per Round 2 Finding 1). NEXT_DIST_DIR
      // keeps the artifact separate from the prod-build .next. TEST_AUTH_SECRET
      // (Round 1 Finding 3 hardening) is required by the test-auth endpoint
      // as a per-run secret; signInAs sends it via Authorization: Bearer
      // header on every POST. The wrapper is a no-op when
      // ADMIN_DEV_PANEL_ENABLED=true (files stay in place).
      command:
        "ADMIN_DEV_PANEL_ENABLED=true ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-dev " +
        "pnpm build && " +
        "ADMIN_DEV_PANEL_ENABLED=true ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-dev " +
        "pnpm exec next start --port 3001",
      env: {
        NODE_OPTIONS: WEB_SERVER_NODE_OPTIONS,
        // NEVER the ambient TEST_DATABASE_URL. `.env.local` points it at the REMOTE
        // validation project for the schema-parity gates, and `next dev` / `next start`
        // load `.env.local` INSIDE this server, so an absent key lets the remote value
        // straight back in. Both names carry the same LOCAL DSN. Rationale and probes:
        // docs/superpowers/specs/ci/2026-08-28-local-e2e-webserver-validation-pooler.md
        DATABASE_URL: localDatabaseUrl(),
        TEST_DATABASE_URL: localDatabaseUrl(),
      },
      url: "http://localhost:3001",
      // false (not !CI): the gallery e2e MUST run against a freshly BUILT
      // artifact (ADMIN_DEV_PANEL_ENABLED=true). Reusing a stale port-3001
      // server would test yesterday's bundle and silently pass (plan Task 5b).
      reuseExistingServer: false,
      timeout: 300_000,
    },
    {
      // prod-build artifact (port 3002) — built via the canonical `pnpm build`
      // script with ADMIN_DEV_PANEL_ENABLED unset. The build script
      // (package.json) routes through scripts/with-admin-dev-flag.mjs so the
      // page.tsx / actions.ts files are physically renamed away before
      // `next build` reads them. The .next-prod artifact will literally NOT
      // contain app/admin/dev/* — proving the gate via the SAME canonical
      // command CI / Vercel / local would use (Round 2 Finding 1).
      // ENABLE_TEST_AUTH=true + TEST_AUTH_SECRET so signInAs(ADMIN_FIXTURE)
      // still works (signin proves the 404 holds even WITH admin auth).
      command:
        "ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-prod " +
        "pnpm build && " +
        "ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-prod " +
        "pnpm exec next start --port 3002",
      env: {
        NODE_OPTIONS: WEB_SERVER_NODE_OPTIONS,
        // NEVER the ambient TEST_DATABASE_URL. `.env.local` points it at the REMOTE
        // validation project for the schema-parity gates, and `next dev` / `next start`
        // load `.env.local` INSIDE this server, so an absent key lets the remote value
        // straight back in. Both names carry the same LOCAL DSN. Rationale and probes:
        // docs/superpowers/specs/ci/2026-08-28-local-e2e-webserver-validation-pooler.md
        DATABASE_URL: localDatabaseUrl(),
        TEST_DATABASE_URL: localDatabaseUrl(),
      },
      url: "http://localhost:3002",
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
    {
      // prod-runtime-flip artifact (port 3003) — Round 1 Finding 1 + Round 2
      // Finding 1 regression. Built via the canonical `pnpm build` script
      // (same command CI / Vercel / local use) with ADMIN_DEV_PANEL_ENABLED
      // UNSET — the production posture. Then STARTED with
      // ADMIN_DEV_PANEL_ENABLED=true at runtime, simulating an operator
      // misconfiguring a real prod deployment with the flag turned on. The
      // Playwright test asserts /admin/dev is STILL 404, proving the
      // canonical build path produces a safe artifact and the gate cannot
      // be flipped via runtime env-var alone.
      command:
        "ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-prod-flip " +
        "pnpm build && " +
        "ADMIN_DEV_PANEL_ENABLED=true " +
        "ENABLE_TEST_AUTH=true " +
        "TEST_AUTH_SECRET=fxav-m3-test-auth-2026-DO-NOT-SHIP " +
        "NEXT_DIST_DIR=.next-prod-flip " +
        "pnpm exec next start --port 3003",
      env: {
        NODE_OPTIONS: WEB_SERVER_NODE_OPTIONS,
        // NEVER the ambient TEST_DATABASE_URL. `.env.local` points it at the REMOTE
        // validation project for the schema-parity gates, and `next dev` / `next start`
        // load `.env.local` INSIDE this server, so an absent key lets the remote value
        // straight back in. Both names carry the same LOCAL DSN. Rationale and probes:
        // docs/superpowers/specs/ci/2026-08-28-local-e2e-webserver-validation-pooler.md
        DATABASE_URL: localDatabaseUrl(),
        TEST_DATABASE_URL: localDatabaseUrl(),
      },
      url: "http://localhost:3003",
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
    {
      // Phase F screenshot/help-docs server (port 3004). Port 3003 is
      // already reserved by prod-runtime-flip above.
      command: "pnpm build && pnpm exec next start --port 3004",
      env: {
        NODE_OPTIONS: WEB_SERVER_NODE_OPTIONS,
        ADMIN_DEV_PANEL_ENABLED: "true",
        ENABLE_TEST_AUTH: "true",
        // Build-time required: lib/email/hashForLog.ts throws at module
        // evaluation unless HASH_FOR_LOG_PEPPER is >= 32 chars (R41
        // admin_alerts PII-hash contract). `next build` collects page data
        // for /api/auth/picker-bootstrap, which imports hashForLog, so the
        // build fails without it. CI checkouts have no .env.local, so the
        // deterministic fallbacks below must mirror
        // playwright.screenshots.config.ts's 3004 webServer env (the
        // M12.12 help-affordances workflow boots THIS entry on a bare
        // runner; first real-CI run failed exactly here).
        // OnboardingWizard renders its steps only when this parses with a
        // client_email (OnboardingWizard.tsx:48-59, gate at :335) — without
        // it the wizard rows' testids never mount (real-CI round 4: all
        // three wizard rows failed on a bare runner; .env.local supplies
        // the real value locally). Only client_email is read on the render
        // path; the walker never triggers Drive API calls.
        GOOGLE_SERVICE_ACCOUNT_JSON:
          process.env.GOOGLE_SERVICE_ACCOUNT_JSON ??
          '{"client_email":"walker-fixture@seed-mode.iam.gserviceaccount.com"}',
        HASH_FOR_LOG_PEPPER:
          process.env.HASH_FOR_LOG_PEPPER ?? "fxav-r41-test-pepper-32-chars-min-deterministic",
        JWT_SIGNING_SECRET: "redeem-link-test-secret-32-bytes-min",
        NEXT_DIST_DIR: ".next-screenshots-help",
        NEXT_PUBLIC_SUPABASE_URL:
          process.env.NEXT_PUBLIC_SUPABASE_URL ??
          process.env.SUPABASE_URL ??
          "http://127.0.0.1:54321",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
          process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0",
        NEXT_PUBLIC_SUPABASE_ANON_KEY:
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0",
        SUPABASE_ANON_KEY:
          process.env.SUPABASE_ANON_KEY ??
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0",
        SUPABASE_SECRET_KEY:
          process.env.SUPABASE_SECRET_KEY ??
          process.env.SUPABASE_SERVICE_ROLE_KEY ??
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU",
        SUPABASE_SERVICE_ROLE_KEY:
          process.env.SUPABASE_SERVICE_ROLE_KEY ??
          process.env.SUPABASE_SECRET_KEY ??
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU",
        SUPABASE_URL: process.env.SUPABASE_URL ?? "http://127.0.0.1:54321",
        // NEVER the ambient TEST_DATABASE_URL. In this repo `.env.local` points that
        // variable at the REMOTE validation project on purpose (the schema-parity gates
        // need a validation credential), and lib/sync/_databaseUrl.ts and its ~19 inline
        // twins resolve `TEST_DATABASE_URL ?? DATABASE_URL ?? loopback` — so forwarding it
        // pointed the app server under test at validation, where the notify cron then sent
        // real mail (nine alerts, 2026-08-26 01:10-03:10 CDT).
        //
        // The key is PINNED rather than dropped: `next dev` loads `.env.local` itself and
        // an explicit value in this env wins, where an absent one would let the remote
        // value straight back in. Both names carry the same LOCAL DSN.
        DATABASE_URL: localDatabaseUrl(),
        TEST_DATABASE_URL: localDatabaseUrl(),
        TEST_AUTH_SECRET: "test-secret-fixture",
      },
      url: "http://localhost:3004",
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
  ].filter((server) => {
    // Boot ONLY the :3004 webServer for the help-affordances walker (see the
    // long comment above the webServer array).
    if (process.env.HELP_DOCS_WALKER_ONLY) return server.url === "http://localhost:3004";
    // Boot ONLY the :3000 baseline server for the crew-e2e CI job. That job runs
    // crew-section-toggle.spec under mobile-safari, plus picker-flow.spec,
    // alert-action-links.spec and stage-restricted-crew-schedule.spec under
    // desktop-chromium; every project points at :3000, so one server serves all
    // four.
    // Without this the :3001-:3004 servers
    // also cold-build (4 wasted builds contending on the with-admin-dev-flag
    // lock); the crew specs only need :3000. See .github/workflows/crew-e2e.yml.
    // CREW_E2E_ONLY is the original (crew-e2e.yml) name; BASELINE_SERVER_ONLY is
    // the same filter under a job-agnostic name, used by bell-panel-e2e.yml —
    // any job that needs ONLY the :3000 app server and none of the
    // :3001-:3004 build-gate servers.
    if (process.env.CREW_E2E_ONLY || process.env.BASELINE_SERVER_ONLY) {
      // E2E_PORT-aware: the baseline server's url moves with E2E_PORT (sibling
      // escape hatch above); comparing a hardcoded :3000 here would filter out
      // EVERY server and the run would ECONNREFUSED.
      return server.url === `http://127.0.0.1:${E2E_PORT}`;
    }
    // Boot ONLY the three dev-gate webServers (:3001 dev-build, :3002 prod-build,
    // :3003 prod-runtime-flip) for the B1-D4 dev-gate CI workflow. The baseline
    // :3000 and screenshots/help :3004 servers ALSO run `pnpm build`, and every
    // build serializes on the shared with-admin-dev-flag lock — booting all five
    // means five cold builds contend on that lock and the last exceeds the wait
    // window (DEFERRED.md B1-D4). Scoping to the three dev-gate ports leaves only
    // the builds the admin-dev.spec.ts projects actually need.
    if (process.env.DEV_GATE_ONLY) {
      return (
        server.url === "http://localhost:3001" ||
        server.url === "http://localhost:3002" ||
        server.url === "http://localhost:3003"
      );
    }
    // Boot ZERO webServers for the step3 live-bundle interaction spec: it is fully
    // self-contained (its own node:http server + esbuild browser bundle in
    // beforeAll) and never touches the app on any of :3000-:3004. See
    // .github/workflows/step3-live-bundle.yml.
    if (process.env.STEP3_LIVE_BUNDLE_ONLY) return false;
    return true;
  }),
});
