import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { premise, premiseHolds } from "../_shared/premise";
import { enumerateSites, siteId, type OperatorName } from "./source/operators";
import { GUARD_SURFACES } from "./source/registry";

/**
 * Every accepted row must name a site that EXISTS in its surface's source.
 *
 * A siteId is keyed by LINE, so any edit above a row in an enrolled source moves
 * the site out from under it. The mutation gate notices, but only when it runs,
 * and the source shards skip on `pull_request`. So the PR that moves the lines
 * merges green, and the first anyone hears of it is a nightly. PR #984 added
 * twenty lines of data rows to `scripts/scan-interaction-timings.ts`, all
 * seventeen of that surface's accepted rows went stale at once, and the nightly
 * reported seventeen unaccepted survivors from 2026-11-01 (run 41313737093)
 * until the rows were re-keyed five weeks later. Not one mutant had changed
 * verdict. The equivalent mutants were exactly where they had always been, under
 * new line numbers.
 *
 * This is the part of the gate that needs no mutant run, so it can run on every
 * PR. It asks whether each row POINTS AT a live site. It does not ask whether
 * the site still survives (the nightly decides that), and it does not ask
 * whether the row's argument describes the code at that site
 * (`_metaAcceptedRowSymbolCorrespondence.test.ts` covers the rows that make a
 * checkable claim). DOCUMENTED LIMIT: a drifted row that lands on another site
 * with the same operator, column and text resolves, and this check passes it.
 * The nightly still reports that case as a stale row plus an unaccepted
 * survivor.
 *
 * Repair when this fails: `pnpm mutation:sites <sourcePath>` prints the live ids
 * and marks the stale rows.
 */

type Row = { readonly siteId: string };
type Surface = {
  readonly id: string;
  readonly sourcePath: string;
  readonly operators: readonly OperatorName[];
  readonly accepted: readonly Row[];
};

const SURFACES = GUARD_SURFACES as readonly Surface[];

function staleRows(surface: Surface, text: string): string[] {
  const live = new Set(enumerateSites(surface.sourcePath, text, surface.operators).map(siteId));
  return surface.accepted.map((row) => row.siteId).filter((id) => !live.has(id));
}

describe("every accepted mutation row resolves to a live site", () => {
  it("holds on every enrolled surface", () => {
    const checked = SURFACES.filter((s) => s.accepted.length > 0);
    // Population premises, so a registry that stopped loading (or a filter that
    // stopped matching) cannot turn this into a test that passes on nothing.
    premise("enrolled surfaces carrying accepted rows", checked.length, 20);
    premise(
      "accepted rows checked",
      checked.reduce((n, s) => n + s.accepted.length, 0),
      200,
    );
    premiseHolds(
      "the surface whose drift motivated this check is among those checked",
      checked.some((s) => s.id === "interactionTimingScan"),
    );

    const stale = checked.flatMap((s) =>
      staleRows(s, readFileSync(s.sourcePath, "utf8")).map((id) => `${s.id}: ${id}`),
    );
    expect(stale, "re-key with `pnpm mutation:sites <sourcePath>`").toEqual([]);
  });

  it("reports every row stale when lines are inserted above them, the shape #984 had", () => {
    const surface = SURFACES.find((s) => s.id === "interactionTimingScan")!;
    const text = readFileSync(surface.sourcePath, "utf8");
    premiseHolds("the live rows resolve before the edit", staleRows(surface, text).length === 0);
    premise("rows to drift", surface.accepted.length, 0);

    // Twenty lines above every site, as #984's data rows were.
    const drifted = "// inserted\n".repeat(20) + text;
    expect(staleRows(surface, drifted)).toEqual(surface.accepted.map((row) => row.siteId));

    // And the same rows, re-keyed by the inserted line count, resolve again,
    // so the check is sensitive to the line and nothing else.
    const rekeyed: Surface = {
      ...surface,
      accepted: surface.accepted.map((row) => {
        const [operator, line, ...rest] = row.siteId.split(":");
        return { siteId: [operator, String(Number(line) + 20), ...rest].join(":") };
      }),
    };
    expect(staleRows(rekeyed, drifted)).toEqual([]);
  });
});
