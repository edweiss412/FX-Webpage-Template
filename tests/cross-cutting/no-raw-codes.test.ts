import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { INTERNAL_CODE_ENUMS } from "@/lib/messages/__generated__/internal-code-enums";
import { RETIRED_CODES, SPEC_CODES } from "@/lib/messages/__generated__/spec-codes";
import {
  auditNoRawCodesInSourceFiles,
  buildForbiddenCodeIndex,
  formatRawCodeViolation,
} from "@/tests/cross-cutting/no-raw-codes-audit";

const FIXTURE_ROOT = "tests/cross-cutting/fixtures/no-raw-codes";

function fixture(path: string): string {
  return `${FIXTURE_ROOT}/${path}`;
}

function audit(paths: string[]) {
  return auditNoRawCodesInSourceFiles(paths, buildForbiddenCodeIndex());
}

describe("AC-X.2 internal code enum manifest", () => {
  test("committed manifest carries provenance from parser, sync-status, pending-ingestion, and admin-alert sources", () => {
    // Reads the COMMITTED manifest, not a fresh extraction. Since the
    // type-aware parse-warning pass landed, extracting costs a ts-morph project
    // load (~39s), and the suite deliberately performs exactly ONE extraction —
    // in tests/messages/_metaParseWarningSiteCoverage.test.ts, which also asserts
    // the manifest equals a fresh extraction. So these spot-checks are equivalent
    // and free; doing them here against a fresh extract would make this a second
    // extractor (spec §3.5).
    const manifest = INTERNAL_CODE_ENUMS as Record<string, { source: string }>;
    expect(manifest.UNKNOWN_FIELD?.source).toContain("parse_warnings.code");
    expect(manifest.UNKNOWN_ROLE_TOKEN?.source).toContain("parse_warnings.code");
    expect(manifest.pending_review?.source).toContain("shows.last_sync_status");
    expect(manifest.sheet_unavailable?.source).toContain("shows.last_sync_status");
    expect(manifest["MI-1_VERSION_DETECTION_FAILED"]?.source).toContain(
      "pending_ingestions.last_error_code",
    );
    expect(manifest.WIZARD_ISOLATION_INDEXES_MISSING?.source).toContain("admin_alerts.code");
  });

  test("forbidden set dedupes catalog, retired, and internal provenance", () => {
    const index = buildForbiddenCodeIndex();
    expect(index.get("SHEET_UNAVAILABLE")?.sources).toContain("catalog");
    expect(index.get("FIRST_SEEN_REVIEW")?.sources).toContain("retired");
    expect(index.get("UNKNOWN_FIELD")?.sources).toContain("parse_warnings.code");
    expect(index.get("SHEET_UNAVAILABLE")?.sources).toContain("catalog");
    expect(index.get("sheet_unavailable")?.sources).toContain("shows.last_sync_status");
    expect(Object.keys(SPEC_CODES).length).toBeGreaterThan(0);
    expect(Object.keys(RETIRED_CODES).length).toBeGreaterThan(0);
  });
});

describe("AC-X.2 AST audit fixtures", () => {
  test.each([
    ["bad-jsx-text-raw-code.tsx", "jsx-text"],
    ["bad-jsx-attr-string-literal.tsx", "jsx-attribute"],
    ["bad-jsx-attr-expression.tsx", "jsx-attribute"],
    ["bad-jsx-attr-template-literal.tsx", "jsx-attribute"],
  ])("fails %s via %s raw-code rendering", (file, expectedKind) => {
    const violations = audit([fixture(file)]);
    expect(violations.map((violation) => violation.kind)).toContain(expectedKind);
    expect(violations.map((violation) => violation.code)).toContain("SHEET_UNAVAILABLE");
  });

  test.each([
    "good-via-messageFor.tsx",
    "good-via-error-explainer.tsx",
    "good-via-help-affordance.tsx",
    "good-discriminated-union.tsx",
    "good-switch-case.tsx",
    "good-data-testid.tsx",
    "good-code-array.tsx",
    "good-set-error.tsx",
    "good-noncontrolled-input.tsx",
  ])("passes non-rendering discrimination fixture %s", (file) => {
    expect(audit([fixture(file)]).map(formatRawCodeViolation)).toEqual([]);
  });
});

describe("AC-X.2 repository audit", () => {
  test("app/components JSX surfaces do not render raw catalog, retired, or internal codes", () => {
    expect(
      auditNoRawCodesInSourceFiles(undefined, buildForbiddenCodeIndex()).map(
        formatRawCodeViolation,
      ),
    ).toEqual([]);
  });

  test("x2-no-raw-codes is wired as a named audit script and workflow job", () => {
    const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(packageJson.scripts?.["gen:internal-code-enums"]).toBe(
      "tsx --max-old-space-size=6144 scripts/extract-internal-code-enums.ts",
    );
    expect(packageJson.scripts?.["test:audit:x2-no-raw-codes"]).toContain(
      "vitest run tests/cross-cutting/no-raw-codes.test.ts",
    );

    const workflowPath = ".github/workflows/x-audits.yml";
    expect(existsSync(workflowPath)).toBe(true);
    const workflow = readFileSync(workflowPath, "utf8");
    expect(workflow).toContain("x2-no-raw-codes:");
    expect(workflow).toContain("pnpm test:audit:x2-no-raw-codes");
    expect(workflow).toContain("pnpm gen:internal-code-enums");
    expect(workflow).toContain(
      "name: x1-catalog-parity-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}",
    );
    expect(workflow).toContain(
      "name: x2-no-raw-codes-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.job }}",
    );
  });
});
