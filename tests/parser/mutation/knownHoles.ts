// tests/parser/mutation/knownHoles.ts
/**
 * `text_drift` (spec 2026-08-09-warning-shape-mutation-stability §11): payload equal,
 * every code count exactly preserved, only a warning's human-readable text moved. A
 * distinct bucket from `signal_loss`, which remains never-deferrable.
 */
export type Alarm = {
  siteId: string;
  kind: "wrong" | "signal_loss" | "text_drift";
  fingerprint: string;
};
export type KnownHole = Alarm & {
  finding: string; // audit finding ref (#N) or a BACKLOG.md id (BL-MUTATION-*)
  note: string;
};

/** Stable comparison key — a hole is identified by (siteId, kind, fingerprint) so a
 *  DEEPENED hole (same site/kind, changed behavior fingerprint) reads as both a stale
 *  old row AND a new alarm, never silently absorbed (plan-R9). */
export const ledgerKey = (a: Alarm): string => `${a.siteId}|${a.kind}|${a.fingerprint}`;

/** Result of a ledger reconciliation. `newAlarms`/`staleRows` are the raw bidirectional set
 *  diff (kept for callers that only care whether the run is clean); the four `*Holes`/`drifted*`
 *  fields PARTITION those two lists so a red nightly is triageable in seconds instead of an audit:
 *    newAlarms  = newHoles ∪ driftedAlarms
 *    staleRows  = fixedHoles ∪ driftedStale
 *  The partition key is (siteId, kind) — one level coarser than the full (siteId, kind, fingerprint)
 *  identity — so a fingerprint-only change (parser output shape shifted at a KNOWN hole) reads as
 *  DRIFT on both sides, distinct from a genuinely new/absent (siteId, kind). */
export type LedgerReconciliation = {
  /** actual ∖ ledger by full key (union of the two classified buckets below). */
  newAlarms: string[];
  /** ledger ∖ actual by full key (union of the two classified buckets below). */
  staleRows: string[];
  /** newAlarms whose (siteId, kind) has NO ledger row at all → genuine REGRESSION (a site that
   *  never survived mutation now does). Never re-bless blindly; investigate the parser change. */
  newHoles: string[];
  /** newAlarms whose (siteId, kind) IS ledgered but the fingerprint changed → benign IFF the parser
   *  output change was intentional. Re-bless by regenerating the ledger (BL-MUTATION-LEDGER-*). */
  driftedAlarms: string[];
  /** staleRows whose (siteId, kind) has NO surviving alarm → hole CLOSED (coverage win). Shrink the
   *  ledger by deleting these rows. */
  fixedHoles: string[];
  /** staleRows that are the ledger side of a drift pair (their (siteId, kind) still survives with a
   *  different fingerprint). Same benign-drift class as driftedAlarms. */
  driftedStale: string[];
};

/** Bidirectional set diff, then partitioned by (siteId, kind) into regression / fixed / drift so the
 *  nightly harness failure message names WHICH happened (a red run is triaged, not auto-healed — a
 *  golden baseline that auto-accepts its own new state cannot detect regressions). */
export function reconcileLedger(
  actual: readonly Alarm[],
  ledger: readonly KnownHole[],
): LedgerReconciliation {
  const a = new Set(actual.map(ledgerKey));
  const l = new Set(ledger.map(ledgerKey));
  const newAlarms = [...a].filter((k) => !l.has(k));
  const staleRows = [...l].filter((k) => !a.has(k));

  // (siteId, kind) presence on each side — the coarser key that separates drift from new/fixed.
  const siteKind = (x: Alarm): string => `${x.siteId}|${x.kind}`;
  const actualSK = new Set(actual.map(siteKind));
  const ledgerSK = new Set(ledger.map(siteKind));
  // Map each full key back to its (siteId, kind) without re-parsing the string: siteId contains ':'
  // but never '|', kind and fingerprint are pipe-free, so the objects are the reliable source.
  const skByKey = new Map<string, string>();
  for (const x of actual) skByKey.set(ledgerKey(x), siteKind(x));
  for (const x of ledger) skByKey.set(ledgerKey(x), siteKind(x));
  const skOf = (k: string): string => skByKey.get(k)!;

  return {
    newAlarms,
    staleRows,
    newHoles: newAlarms.filter((k) => !ledgerSK.has(skOf(k))),
    driftedAlarms: newAlarms.filter((k) => ledgerSK.has(skOf(k))),
    fixedHoles: staleRows.filter((k) => !actualSK.has(skOf(k))),
    driftedStale: staleRows.filter((k) => actualSK.has(skOf(k))),
  };
}

/**
 * Operator → audit finding # or BACKLOG.md id (Codex whole-diff R3 [medium]: the ledger must be
 * triageable — a failure of 1000s of rows needs a mapping to which parser fix shrinks which class,
 * NOT a blanket "unaudited"). `header-typo` and `blank-row:*` map to numbered audit findings; the
 * rest map to BL-MUTATION-* sub-items (BACKLOG.md § BL-MUTATION-HARNESS-OPEN-HOLES). Enforced by
 * knownHoles.test.ts ("no blanket 'unaudited'"). Keyed on the operator prefix of the siteId.
 */
export const OPERATOR_FINDING_MAP: Record<string, string> = {
  "header-typo": "#5", // short-header typo intolerance (audit #5)
  "ref-sub": "BL-MUTATION-REF-SUB", // #REF! value corruption absorbed
  "unicode-inject": "BL-MUTATION-UNICODE", // zero-width char retained
  "column-shift": "BL-MUTATION-COLUMN-SHIFT", // leading-column layout shift
  "blank-row:inject": "#10", // blank-row segmentation split (audit #10)
  "blank-row:remove": "#10", // blank-row segmentation fuse (audit #10)
  "merged-cell": "BL-MUTATION-MERGED-CELL", // exported merged-cell fusion
  // VALUE UNCHANGED on purpose (wave plan 05-section-order Task 4 Step 2): the 59 rows
  // that remain still resolve through this id, and an ARCHIVED entry keeps its id
  // resolvable exactly as BL-MUTATION-HARNESS-OPEN-HOLES did before it. (59, not the 72 the
  // wave plan predicted — the collected run closed 24 of the 82, not 10.)
  "section-reorder": "BL-MUTATION-SECTION-ORDER", // documented: source order ratified (spec 2026-08-07 §7; archived row)
};

/** Resolve a siteId's finding via its operator prefix (longest key first so `blank-row:inject`
 *  wins over any shorter key). Throws on an unmapped operator — a NEW operator must add a row to
 *  OPERATOR_FINDING_MAP, so the ledger can never silently regress to "unaudited". */
export function findingFor(siteId: string): string {
  const keys = Object.keys(OPERATOR_FINDING_MAP).sort((a, b) => b.length - a.length);
  for (const op of keys) if (siteId.startsWith(op + ":")) return OPERATOR_FINDING_MAP[op]!;
  throw new Error(`findingFor: no OPERATOR_FINDING_MAP entry for siteId ${siteId}`);
}

// ─── LEDGER (ratchet-shrunk 2026-07-28 by the blank-row segmentation fix on this branch
//     (BL-EXPORT-BLANK-ROW-SEGMENTATION, header-aware splitBlocks): 62 fixed holes dropped —
//     56 blank-row:inject plus 6 header-typo:*:B5-ish DRESS-header sites (whole-diff r1 F1:
//     a typoed DRESS header orphans its crew-shaped rows, so ORPHANED_CREW_ROWS now alarms —
//     detection-under-corruption; the corpus walker pins zero valid-sheet false positives) —
//     0 rows added, 0 fingerprint drift; regenerated from the sharded HEAD corpus, 8 LPT shard
//     dumps, re-verified byte-identical after the r1 F2/F3 repairs. Prior re-bless 2026-07-28
//     (hotel ambiguity-judgment drift, PR #633); before that 2026-07-22 (autocorrect field). ────
// ─── RE-BLESSED 2026-09-01 (`fix/mutation-harness-main-schedule`, PR #966): 791 drifted
//     fingerprints at STABLE (siteId, kind) pairs — 0 new holes, 0 fixed holes, 1019 rows before
//     and after, and the by-operator and by-kind census below unmoved. Two intentional parser
//     changes caused it and neither ran the refresh their fingerprints require: PR #939
//     `fix/nearmiss-non-field-blocks` (lib/parser/blocks/_rowScan.ts, lib/parser/fieldNearMiss.ts)
//     and PR #948 `feat/ref-error-cell-anchors`. Main's nightly had been red on this since
//     2026-08-29; the 2026-08-16 instance was the same class on one fixture (PR #790 rewrote an
//     Internet cell in 2026-04-asset-mgmt-cfo-coo-waldorf) and was re-blessed without a row.
//     REGENERATED BY A COMMITTED TOOL for the first time: scripts/rebless-parser-ledger.ts, from
//     the eight alarm dumps of run 33488302278 at head 391b5171. It refuses anything but pure
//     fingerprint movement from ONE complete run — a new hole, a fixed hole, a missing shard, a
//     (siteId, kind) carrying two fingerprints on either side, or files from two runs. The
//     previous four re-blesses were done by hand or by a script nobody committed. ────
// ─── SHRUNK 2026-08-08 by the parseSheet-entry zero-width strip (`feat/mutation-unicode`,
//     PR #736, mutation wave 1/5): 827 unicode-inject holes closed, the WHOLE class, taking
//     7842 → 7015. Same commit RE-BLESSED 2497 drifted fingerprints that origin/main already
//     carried — the 2026-07-31 hotel inline-later-group wave changed parse output (an
//     intentional, ratified change: HOTEL_INLINE_GROUP_* shipped with full registration
//     lockstep) without the ledger refresh its fingerprints require. Fingerprint-only movement
//     at the SAME siteIds; zero new siteIds, zero fixed holes. ────
// ─── SHRUNK 2026-08-09 by the REF_ERROR_LITERAL detector (`feat/mutation-ref-sub`,
//     mutation wave 2/5): 3314 ref-sub holes closed, the WHOLE class and the largest in
//     the harness, taking 7015 → 3701. ────
// ─── The SIGNAL_TEXT_DRIFT split (2026-08-09, spec parser/2026-08-09-warning-shape-
//     mutation-stability §11): 143 rows re-kinded signal_loss → text_drift by the
//     classifier (fingerprints re-blessed from the run that produced them; findings
//     PRESERVED so they stay resolvable; mechanism triage owed, BL-MUTATION-DRIFT-TRIAGE),
//     plus 7 new text_drift rows for the REF_ERROR_LITERAL sites, each mechanism-named.
//     35 rows discriminated as GENUINE signal_loss and were left alone. ────
// ─── SHRUNK 2026-08-09/10 by the ROW_CELLS_FUSED width discriminator
//     (`feat/mutation-merged-cell`, mutation wave 3/5): 2294 holes closed, 3708 → 1414.
//     The class it targeted is `merged-cell` (2285 of its 2407 rows). The shrink is NOT
//     scoped to that operator, deliberately: short-by-one is the SHAPE the discriminator
//     recognizes, and `column-shift` produces it too (9 rows). That is a real coverage win
//     for a class branch 4 owns, so branch 4 should re-derive its blast radius from this
//     ledger rather than trust the figure in its plan.
//
//     DERIVED TWICE, and the second derivation is the one that counts. The first pass ran
//     against a parser that cross-model review then rewrote — escape-aware cell counting,
//     structural rather than lexical section boundaries, the header excluded from the
//     measured population, and abstention on an ambiguous run. 101 mutants that the first
//     parser caught survive the final one, and every one of them was ADDED BACK by the
//     re-derivation rather than left out. That is the ratchet working: the ledger records
//     what the CURRENT parser actually catches, and a row whose mutant survives again
//     belongs in it. Quietly keeping the smaller number would have been 101 silent holes.
//
//     RESIDUE: 122 merged-cell mutants survive by design (spec §5.3). The fused row sits
//     where the discriminator has no well-defined modal to be short of — a section under
//     the 3-data-row floor (every `B0:L0` row is the one-data-row title block), a section
//     whose width distribution ties, a HEADER row (excluded from the population, since a
//     narrower section title is ordinary authoring), or a run holding a second
//     delimiter-shaped row, which is ambiguous by construction and abandoned whole.
//
//     Say what that means precisely, because an earlier draft of this note said "zero
//     corruption" and that was WRONG: these 122 rows are ledgered holes, so the MUTANTS do
//     corrupt payload silently. What is zero is the DETECTOR'S OUTPUT — it abstains where
//     it cannot tell rather than guessing. The corruption is real, still ledgered, and
//     still owed to a future pass. ────
// ─── SHRUNK 2026-08-14 by the leading-column normalization (`feat/mutation-column-shift`,
//     mutation wave 4/5): 326 holes closed, 1414 → 1088. All four reconciliation buckets
//     empty against the full 8-shard run.
//
//     THE SHRINK IS DERIVED FROM THE HARNESS, and the two figures that looked authoritative
//     were both wrong to delete by. The plan said 211; this ledger's own `column-shift` rows
//     numbered 202, and the branch-3 note directly above already said to prefer the ledger.
//     Deleting the 202 was TRIED and the harness rejected it: five of eight shards returned
//     `newHoles`, the bucket spec §9 marks HARD. The parser was fine — the fix restores 508
//     of 535 sites, so the 27 that stay unrestored still survive, and removing their rows
//     reclassified them from known holes into new ones. Sizing a shrink by an operator's row
//     count silently asserts the fix closes every row of that operator; here that was false
//     by 12 within `column-shift` alone.
//
//     The correct shrink is the harness's own `fixedHoles` set, collected via
//     COLLECT_MUTATION_ALARMS and reconciled against the UNTOUCHED ledger. It is both
//     SMALLER within the target operator (190 of 202 `column-shift` rows) and LARGER overall
//     (326), because dropping a uniformly-empty leading column also closes 136
//     `blank-row:inject` holes — the same cross-operator effect branch 3 recorded from the
//     other side, and the reason a per-operator count is the wrong instrument in both
//     directions. `newHoles` against the FULL ledger measured 0, which is what proves the
//     earlier rejection was the ledger edit and not a parser regression.
//
//     RESIDUE: 12 `column-shift` rows remain, spread over 8 shows. They are the part of the
//     27 unrestored sites that carries ledgered mutants; 14 of the 27 are a pre-existing
//     vocabulary gap (`COI` and `IN HOUSE AV` are in `knownSections.ts` and in the harness's
//     own map but absent from `sectionKind.ts`'s `LABEL_TO_KIND`), deliberately untouched
//     because growing that table widens the cell-2 opener's false-positive surface — the
//     exact class that took three review rounds to close. ────
// ─── REGENERATED 2026-08-15 by the content-keyed field near-miss detector
//     (`feat/mutation-section-order`, mutation wave 5/5): 1088 → 1019. The positional
//     `UNKNOWN_FIELD` sweep read `parseVenue`'s SCOPE WINDOW, so its emissions moved
//     whenever a block moved and the swap oracle saw real signal loss. The replacement
//     is keyed on row CONTENT alone and reads nothing positional, which is why the
//     section-order holes close — but the same property reaches every operator, and it
//     moved 1,002 of the 1,088 committed fingerprints. This ledger is therefore
//     REGENERATED from the harness's own alarms rather than edited: 86 holes closed,
//     17 opened, and every surviving row re-fingerprinted.
//
//     THE AUTHORED ID-SET WAS THE WRONG INSTRUMENT, AGAIN. The wave plan named ten
//     `section-reorder` rows to delete. The harness's own `fixedHoles` set, collected via
//     COLLECT_MUTATION_ALARMS and reconciled against the untouched ledger, is 86 — of
//     which 24 are `section-reorder` (the plan's ten are a strict subset), 49 are
//     `blank-row`, 10 `header-typo`, 3 `merged-cell`. Branch 4 recorded this exact class
//     from the other side and wrote the rule directly above; this arc re-learned it by
//     shipping the authored set and watching five shards go red. Size a shrink by the
//     harness, never by an operator's row count or a plan's id list.
//
//     THE 17 NEW HOLES ARE THE RATIFIED QUIETING'S MEASURED COST, and they are ledgered
//     with their mechanism rather than re-blessed. Probe:
//     `docs/superpowers/specs/parser/probes/2026-08-16-newhole-mechanism.md`. All 17 were
//     `SIGNALED` pre-arc, and in all 17 the ONLY signal was the positional sweep: 14 by a
//     changed `UNKNOWN_FIELD` COUNT between baseline and mutant, 3 by a changed MESSAGE at
//     an unchanged count of 119 (a typo replaced one flagged label with another, e.g.
//     'dAditional Room Setup'). The old sweep flagged any unrecognized venue row, so a
//     header typo inside a venue block always produced a new message; the content-keyed
//     detector deliberately does not, because a transposition typo is not a near-miss of a
//     field the sheet shows and spec §1.1 item 4 ratifies NO edit-distance fuzzing in v1.
//     Those three rows are the live instances that spec §9 names as the precondition for
//     admitting edit distance later.
// ─── SHRUNK 2026-12-09 (`fix/parser-mutation-shards`): 10 holes closed, 1019 → 1009.
//     The nightly parser shards were red from main `0a18befd3` on. The 10 rows are the
//     collected run's own `fixedHoles` set (run 48434040590, all eight shards, at the
//     fix commit), and each was probed site by site: still generated, verdict now caught.
//     Nine flipped SILENT_WRONG to SIGNALED on a notice that landed after the last
//     re-bless. VENUE_ADDRESS_MISSING (`0922b6d51`) catches eight `merged-cell` fusions
//     that blank the venue address; PULL_SHEET_MISSING (`70afb1d2c`) catches one
//     `header-typo` that loses the pull sheet. The tenth, a `text_drift` row in the
//     consultants `Client:/Contact:` quote header, is ABSORBED: `eaf4a683f` withdrew that
//     block from near-miss candidacy, so the mutant no longer moves anything.
//
//     The nightly showed only five of the ten. Shards 1, 3 and 6 failed their NEW
//     assertion first, and NEW runs before FIXED, so their fixed rows never printed.
//     Those three NEW holes were a parser REGRESSION and were repaired, not ledgered:
//     `eaf4a683f`'s label-opener arm read an alignment cell (`:---:`) as a label, so a
//     `blank-row:inject` at gap 0, which cuts a header row off from its alignment row,
//     lost the near-miss it used to raise. Against the repaired parser `newHoles` is 0.
//
//     Then every surviving row was RE-FINGERPRINTED, all 1009, by
//     `scripts/rebless-parser-ledger.ts` from the same run (0 new, 0 fixed, 1009 drifted
//     at stable (siteId, kind) pairs). The nightly printed drift for only shards 0 and 2,
//     because the other six failed an earlier assertion. A fingerprint hashes the whole
//     baseline signal list, and that list moved on all 17 fixtures between the last green
//     run (`d8ba3aaf0`) and this one; `0a18befd3` alone took the near-miss baseline from 33
//     to 5. A drift this wide is the expected shape.
//     The repair is not in it: recomputed at all 1009 sites on `origin/main` and on the
//     repaired parser, kind and fingerprint agree row for row. ────
// 1009 known silent holes = current parser reality, pinned so a REGRESSION (a NEW silent
// hole) or a FIX (a resolved hole → stale row) both fail the nightly harness. Stored as
// pipe-delimited rows inside a TEMPLATE LITERAL (prettier leaves its interior intact, so each hole
// stays ONE line instead of prettier exploding 1009 object literals to ~12k lines). Row format:
//   siteId|kind|fingerprint|finding|note      (fields are pipe-free: siteId uses ':', fp is hex)
// finding = OPERATOR_FINDING_MAP[operator] (audit #N or BL-MUTATION-* — never a blanket "unaudited",
// Codex R3). Fingerprints use the EXHAUSTIVE-by-type signal redaction (oracle.ts redactNode) so an
// in-ledger drift on ANY signal field is caught (Codex R3). Ratchet: SHRINK this list as holes are
// fixed; never grow it silently.
//
// BREAKDOWN, computed from the rows below by the same script that wrote them:
//   by operator: blank-row 696, header-typo 132, merged-cell 110, section-reorder 59,
//   column-shift 12;
//   total 1009 = 993 wrong + 12 text_drift + 4 signal_loss;
//   section-reorder = 59, ALL of kind `wrong` — the operator's entire signal_loss and
//   text_drift population closed with the positional sweep;
//   all others = 950 — 934 wrong + 12 text_drift + 4 signal_loss.
//
// THE FIGURES BEFORE THIS ARC WERE STALE, and by more than any of its shrinks: they read
// "= 82; all others = 1332; by kind: 1349 wrong + 35 signal_loss + 30 text_drift", which
// sums to 1414 — the pre-wave-4 total. The wave-4 shrink (1414 → 1088) moved the rows and
// left the line behind, so only the `82` was ever true at HEAD. Recounted here in full
// rather than decremented, since decrementing a wrong number keeps it wrong.
const RAW_HOLES = `
blank-row:inject:2024-05-east-coast-family-office:B10:L80:Xgap11|wrong|ef8ff48d741cc45b|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L208:Xgap1|wrong|f61da7a2efbf442d|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L209:Xgap2|wrong|20a09997bc8cb1be|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L210:Xgap3|wrong|5da6c87580b7e613|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L211:Xgap4|wrong|b2210ce9e5756c4c|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L212:Xgap5|wrong|163010372c942f98|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L213:Xgap6|wrong|4e187edd0e8c234f|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L214:Xgap7|wrong|cf4344d95e09a5e8|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L215:Xgap8|wrong|a42a0a77044db154|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L216:Xgap9|wrong|8ce382db4fe8d8d3|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L217:Xgap10|wrong|750e0a85850d5e44|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L218:Xgap11|wrong|6e372e6fc9938b58|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L219:Xgap12|wrong|924dbd0b0502e2c3|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L220:Xgap13|wrong|446505734a120e43|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L221:Xgap14|wrong|0d10b2fe266b8ce7|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L222:Xgap15|wrong|9e68655f9d39db9b|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L223:Xgap16|wrong|ce5a7fd3ddfe19dd|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L224:Xgap17|wrong|b5e18b917564c5ee|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L225:Xgap18|wrong|09d1275f496ed1f7|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L226:Xgap19|wrong|fd91c662e58b0878|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L227:Xgap20|wrong|abee6243f56dd278|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L228:Xgap21|wrong|04e182404f955c76|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L229:Xgap22|wrong|d6cc0ac66dd13f61|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L230:Xgap23|wrong|33854999a8a4d90a|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L231:Xgap24|wrong|917d92b2cb15f44e|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L232:Xgap25|wrong|61bec87d07a76db6|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L233:Xgap26|wrong|fd14e36092369785|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L234:Xgap27|wrong|75c300161d0497d4|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L235:Xgap28|wrong|33b24a0b82920fac|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L236:Xgap29|wrong|2ce7ccc7a7826731|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L237:Xgap30|wrong|ed5b0ab410cb2427|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L238:Xgap31|wrong|ed4ad502f71b9ea1|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L239:Xgap32|wrong|36088a94dac8ad36|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L240:Xgap33|wrong|a11f6b7f0d106b9c|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L241:Xgap34|wrong|cdff75e1d932a47b|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L242:Xgap35|wrong|344636eb3decf8b8|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L243:Xgap36|wrong|9b7aeb5c7474eda3|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L244:Xgap37|wrong|48041cc295f1c3d9|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L245:Xgap38|wrong|32202e3eda8016e3|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L246:Xgap39|wrong|a16da9ce2c3cbd19|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L247:Xgap40|wrong|2cd451a8089ea10a|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L248:Xgap41|wrong|b0b7ff9a2b84c7ba|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L249:Xgap42|wrong|c0a1b25c9aa6a2a8|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L250:Xgap43|wrong|ae705d658f0359c5|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L251:Xgap44|wrong|0825e51a79e95463|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L252:Xgap45|wrong|29973004e23d879c|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L253:Xgap46|wrong|c86c6bd42d7e9197|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L254:Xgap47|wrong|a6a3e49f2207065a|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L255:Xgap48|wrong|3b1c8817c0af63c4|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L256:Xgap49|wrong|1c2862dd4312857b|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L257:Xgap50|wrong|1fd56893535f7846|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L258:Xgap51|wrong|5593997b14c10d39|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L259:Xgap52|wrong|cc248bec7d498000|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L260:Xgap53|wrong|eedad5e73bc2e738|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L261:Xgap54|wrong|36791d29f5a0b736|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L262:Xgap55|wrong|b191adadaac10e36|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L263:Xgap56|wrong|4d8662a1934a5a30|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L264:Xgap57|wrong|d0d0936b958a99c8|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L265:Xgap58|wrong|fb1d88ee3c77e4ea|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L266:Xgap59|wrong|f72935b6b39adb8f|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L267:Xgap60|wrong|3adff3446966fe82|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L268:Xgap61|wrong|0fd85c6d7cb7a017|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L269:Xgap62|wrong|5217213a7ae1f962|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L270:Xgap63|wrong|6b077f4a5f4e6279|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L271:Xgap64|wrong|82e3ba1856bcfd60|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L272:Xgap65|wrong|8fadda21723b714c|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L273:Xgap66|wrong|ab144c67b4aed5ec|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L274:Xgap67|wrong|48d68e8791cb7768|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L275:Xgap68|wrong|d27570313f647512|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L276:Xgap69|wrong|7e9970022695b312|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L277:Xgap70|wrong|053c208f16376007|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L278:Xgap71|wrong|26b416bf0f949d67|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L279:Xgap72|wrong|6a52dfaad300f6b3|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L280:Xgap73|wrong|8f5171c8ee2c7d7d|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L281:Xgap74|wrong|851fecbab9b401b1|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L282:Xgap75|wrong|7052fb06e753f82b|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L283:Xgap76|wrong|e7d62d50210c0c79|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L284:Xgap77|wrong|0c954c20399a5bd9|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L285:Xgap78|wrong|e16169dbefb7642e|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L286:Xgap79|wrong|11cdeacf60f590ee|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L287:Xgap80|wrong|d569d48fe3d4a4d5|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L288:Xgap81|wrong|f889ec2054bfb7bd|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L289:Xgap82|wrong|d916471ac25740ab|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L290:Xgap83|wrong|3cde276a3c3b07bd|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L291:Xgap84|wrong|df9772173c6a6080|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L292:Xgap85|wrong|7c44c55dc6778fe8|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L293:Xgap86|wrong|e5e0228f1522e2e6|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L294:Xgap87|wrong|b9d78c4dc5551dde|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L295:Xgap88|wrong|c7829a1a72399fec|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L296:Xgap89|wrong|37157afe845925ea|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B14:L297:Xgap90|wrong|595fbdab04359966|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L25:Xgap0|wrong|d15a08950d8ee515|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L27:Xgap1|wrong|421f731f60ab3615|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L28:Xgap2|wrong|5312a3cc599e7905|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L29:Xgap3|wrong|6f4eacdfec6a1f0d|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L30:Xgap4|wrong|465b3566923ae62e|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L34:Xgap7|wrong|029e287fa3dc6e93|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L35:Xgap8|wrong|0a9bdb04e2a175b9|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L36:Xgap9|wrong|2aa258ace6dd6b33|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L37:Xgap10|wrong|50632dc3d337cd5e|#10|blank-row wrong @ inject
blank-row:inject:2024-05-east-coast-family-office:B6:L38:Xgap11|wrong|219b8d5921dff668|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B10:L222:Xgap0|wrong|350507b3276642dd|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B10:L223:Xgap1|wrong|0307a67a3eedeb14|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B10:L224:Xgap2|wrong|47a673d707342c41|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B10:L225:Xgap3|wrong|130f3bb54f6ecee2|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B10:L226:Xgap4|wrong|fa36b61ccc395669|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L151:Xgap0|wrong|41ab1d4c6fcbd652|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L153:Xgap1|wrong|a793fe244454bc07|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L154:Xgap2|wrong|b9579a12baa9aafe|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L155:Xgap3|wrong|3c13d88f8d573047|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L156:Xgap4|wrong|efbe366a89ae5ca6|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L157:Xgap5|wrong|1c44945c12ed14a8|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L158:Xgap6|wrong|a6735d2caa4e0817|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L159:Xgap7|wrong|014d4773c0414887|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L160:Xgap8|wrong|dc20c5adfe0e9241|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L161:Xgap9|wrong|dc20c5adfe0e9241|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B4:L162:Xgap10|wrong|6e201ab3ba198a2c|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L206:Xgap0|wrong|3e3ecbd984ff5675|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L208:Xgap1|wrong|ad57ab9d3dd6a756|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L209:Xgap2|wrong|435d253a37dbb4de|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L210:Xgap3|wrong|208b201228e7f43c|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L211:Xgap4|wrong|31f4a9f8ec76d82a|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L212:Xgap5|wrong|fbf1cdc7b8cc9583|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L213:Xgap6|wrong|20ea9ec530bba9cd|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L214:Xgap7|wrong|16d5133c4f93ba8f|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L215:Xgap8|wrong|3e6cee2484146b79|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L216:Xgap9|wrong|3e6cee2484146b79|#10|blank-row wrong @ inject
blank-row:inject:2025-03-dci-rpas-central:B9:L217:Xgap10|wrong|df111db9ab32d489|#10|blank-row wrong @ inject
blank-row:inject:2025-04-asset-mgmt-cfo-coo:B9:L111:Xgap0|wrong|c200bfd4133cc3e8|#10|blank-row wrong @ inject
blank-row:inject:2025-04-asset-mgmt-cfo-coo:B9:L112:Xgap1|wrong|204e591cfcb98dba|#10|blank-row wrong @ inject
blank-row:inject:2025-04-asset-mgmt-cfo-coo:B9:L113:Xgap2|wrong|9c24e74b862b52a2|#10|blank-row wrong @ inject
blank-row:inject:2025-04-asset-mgmt-cfo-coo:B9:L114:Xgap3|wrong|68fcb834826c2460|#10|blank-row wrong @ inject
blank-row:inject:2025-04-asset-mgmt-cfo-coo:B9:L115:Xgap4|wrong|ba994a2355ae2c78|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B33:L340:Xgap5|wrong|2fc88ac733c5a0f0|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B33:L342:Xgap7|wrong|9f4f8d4ec0606198|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B33:L343:Xgap8|wrong|9f4f8d4ec0606198|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B33:L344:Xgap9|wrong|530498cc03fa4762|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L361:Xgap1|wrong|b7fea7cd81b2b843|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L362:Xgap2|wrong|2cb52d1f35f274cd|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L363:Xgap3|wrong|9c18486febd29be9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L364:Xgap4|wrong|3f1ac775b79d7f45|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L365:Xgap5|wrong|a593d2b476551a74|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L366:Xgap6|wrong|856f77c1477732c2|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L367:Xgap7|wrong|1eecbe51af2efbd9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L368:Xgap8|wrong|c888dc71d3b884e8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L369:Xgap9|wrong|ad4f997577408866|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L370:Xgap10|wrong|91752027d810a68d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L371:Xgap11|wrong|3b565bed2e790cc9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L372:Xgap12|wrong|150762fac6c9a2db|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L373:Xgap13|wrong|62f5e3469d2cc8e3|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L374:Xgap14|wrong|ebba9876115bf080|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L375:Xgap15|wrong|8fbc3a4af1c50993|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L376:Xgap16|wrong|41eaadde206b66e6|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L377:Xgap17|wrong|c06bcaf04a000a0f|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L378:Xgap18|wrong|f7bff1ded87ebb0c|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L379:Xgap19|wrong|1a5f5731af277c28|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L380:Xgap20|wrong|3fd96d0003e69ea8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L381:Xgap21|wrong|03e54100a874c5e9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L382:Xgap22|wrong|1f16c2dbe0d3ebcf|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L383:Xgap23|wrong|65ac81105f936813|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L384:Xgap24|wrong|f0d3cc2c57cba268|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L385:Xgap25|wrong|c144df0d96372fe8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L386:Xgap26|wrong|541350581cc4fdb8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L387:Xgap27|wrong|942020b136ccc031|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L388:Xgap28|wrong|77b0c48c33e0a254|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L389:Xgap29|wrong|b20ec8c46ce192a3|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L390:Xgap30|wrong|fceb3edc6fa910c7|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L391:Xgap31|wrong|6aa31b878b1af576|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L392:Xgap32|wrong|c0b9ae93dba9eff6|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L393:Xgap33|wrong|55f716b87b23e8bb|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L394:Xgap34|wrong|1480d31cede646f0|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L395:Xgap35|wrong|a9c7dab16c667edc|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L396:Xgap36|wrong|2606eac75875f086|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L397:Xgap37|wrong|fc647d2739f7f80b|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L398:Xgap38|wrong|c34d217df77ddfd9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L399:Xgap39|wrong|aefa049d53c6b971|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L400:Xgap40|wrong|27223f2f2c788db8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L401:Xgap41|wrong|9cf7426057503a8a|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L402:Xgap42|wrong|25dc857352b4048f|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L403:Xgap43|wrong|76e5e7d9ce5ef9dd|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L404:Xgap44|wrong|ab5878bf62837017|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L405:Xgap45|wrong|9f23d9ffd7adb16d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L406:Xgap46|wrong|f27900e35ee04fb6|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L407:Xgap47|wrong|2d3e654a1a30bbd9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L408:Xgap48|wrong|2aa6bd618ce49ba5|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L409:Xgap49|wrong|3d27321417f77e3d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L410:Xgap50|wrong|e4284c36278712c8|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L411:Xgap51|wrong|e8e5f99583c36bad|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L412:Xgap52|wrong|af72d50d9a17c732|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L413:Xgap53|wrong|4e0af93b82c48412|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L414:Xgap54|wrong|e40548ab93950736|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L415:Xgap55|wrong|7bf5d3374e0fa9b2|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L416:Xgap56|wrong|8c54b82748c6664b|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L417:Xgap57|wrong|08de391bf142b8de|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L418:Xgap58|wrong|4453dbd80d054102|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L419:Xgap59|wrong|6275f067e36cd242|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L420:Xgap60|wrong|7547457bcd389ba6|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L421:Xgap61|wrong|9001c3f0fc4454b1|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L422:Xgap62|wrong|91e259a0372e0211|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L423:Xgap63|wrong|50bfb526b3504897|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L424:Xgap64|wrong|b5e9592f5d7fe76d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L425:Xgap65|wrong|fd5d3486dda39269|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L426:Xgap66|wrong|8a89fba06c6bc403|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L427:Xgap67|wrong|16d6fdddf955f789|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L428:Xgap68|wrong|a8f51158b7f20dfa|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L429:Xgap69|wrong|2deba62e1885f066|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L430:Xgap70|wrong|691882d52ce0e9a4|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L431:Xgap71|wrong|24b6a771210ed161|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L432:Xgap72|wrong|a20264ae40019f4e|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L433:Xgap73|wrong|0c7192e6164e366d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L434:Xgap74|wrong|fb197a9d0fe5eefe|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L435:Xgap75|wrong|21563e1c3bace123|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L436:Xgap76|wrong|90b9590b991f6c59|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L437:Xgap77|wrong|f73690e0e82e889f|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L438:Xgap78|wrong|b305ae61489b9aa1|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L439:Xgap79|wrong|c438ceb0dfb8ab41|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L440:Xgap80|wrong|207c7fd7d61cf3d4|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L441:Xgap81|wrong|ec01b53178089279|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L442:Xgap82|wrong|eab6f8f66f1f3b0f|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L443:Xgap83|wrong|81d21794d5af063d|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L444:Xgap84|wrong|749382433d4bf06c|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L445:Xgap85|wrong|65a5a59fe5ca59bc|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L446:Xgap86|wrong|e0a6b6c8fd5af1f6|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L447:Xgap87|wrong|f6ab23cde7b75ce9|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L448:Xgap88|wrong|cc0d76f479255139|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L449:Xgap89|wrong|92abc952d2b92b66|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B34:L450:Xgap90|wrong|5219a150ba63c030|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B6:L70:Xgap0|wrong|3683be7a0cf3cd92|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B6:L71:Xgap1|wrong|5324e2f678a5bc94|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B6:L72:Xgap2|wrong|ea44c6a1d642d986|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B6:L73:Xgap3|wrong|3ecba6f8025acd63|#10|blank-row wrong @ inject
blank-row:inject:2025-05-redefining-fixed-income-private-credit:B6:L74:Xgap4|wrong|c44a1896e34020cc|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B13:L82:Xgap0|wrong|5bc953cac29883ee|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B13:L83:Xgap1|wrong|0be31cf58235a49c|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B13:L84:Xgap2|wrong|fe15d0d947a02eda|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B13:L85:Xgap3|wrong|b6976f382cb01bf9|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B13:L86:Xgap4|wrong|bc2438b119f0f83f|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B41:L257:Xgap4|wrong|4cf6fd49c4ed037e|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B41:L258:Xgap5|wrong|0b58939d5e5d2908|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B41:L260:Xgap7|wrong|f85b8507a13292a4|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B41:L261:Xgap8|wrong|f85b8507a13292a4|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B41:L262:Xgap9|wrong|79800d46a5898a86|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B8:L56:Xgap0|wrong|8c032895af4104ae|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B8:L57:Xgap1|wrong|903a41ca1d9fa7b7|#10|blank-row wrong @ inject
blank-row:inject:2025-10-consultants-roundtable:B8:L58:Xgap2|wrong|ed075e74663cd2d1|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B10:L84:Xgap0|wrong|af0f9ab25a406ac5|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B10:L85:Xgap1|wrong|6b54ee5b33b2052c|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B10:L86:Xgap2|wrong|5052cec0ed4d2645|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L39:Xgap0|wrong|8c9b9ec8c4ca7947|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L40:Xgap1|wrong|24d9c7a057e42294|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L41:Xgap2|wrong|24d9c7a057e42294|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L42:Xgap3|wrong|f02f4fcf6e9d1570|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L43:Xgap4|wrong|db1455bed53ec59d|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L44:Xgap5|wrong|87719f8df9a4eb22|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L45:Xgap6|wrong|915437e83189ed18|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L46:Xgap7|wrong|a02829fb084227bb|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L47:Xgap8|wrong|004f4ce32abc1400|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B5:L48:Xgap9|wrong|3c9b109a6726aedb|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L59:Xgap0|wrong|ea2a75b67884c02e|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L60:Xgap1|wrong|d15bc16a15018013|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L61:Xgap2|wrong|5dc26fdaf6312594|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L62:Xgap3|wrong|413eb1533bf99a6f|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L63:Xgap4|wrong|98b49cd0bb1b9405|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L64:Xgap5|wrong|f42002dbd50ba5ee|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L65:Xgap6|wrong|4004d9b9592e91df|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L66:Xgap7|wrong|6c17b2a6f6e8c046|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L67:Xgap8|wrong|7ebf6660029f6a9c|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L68:Xgap9|wrong|e9d4c682d1b86db7|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L69:Xgap10|wrong|b48ade74502df016|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L70:Xgap11|wrong|05683da2df450ced|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L71:Xgap12|wrong|dc844f7030bbc424|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L72:Xgap13|wrong|ab6cfd2894a9e46e|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B8:L73:Xgap14|wrong|e643752770557607|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B9:L77:Xgap0|wrong|41f546aeb0dabd8f|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B9:L78:Xgap1|wrong|523d3681c7ccccdc|#10|blank-row wrong @ inject
blank-row:inject:2025-10-fixed-income-trading-summit:B9:L79:Xgap2|wrong|7095164bb4501dda|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B10:L97:Xgap0|wrong|4605957395e33a04|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B10:L98:Xgap1|wrong|d1b10203d34d02ac|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B10:L99:Xgap2|wrong|8159fedbef57a0d8|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B11:L104:Xgap0|wrong|95b3a130943d5dcb|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B11:L105:Xgap1|wrong|17d1067b99f8dc60|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B11:L106:Xgap2|wrong|a61866f9ff662e49|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B12:L111:Xgap0|wrong|f52a35323f03bd04|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B12:L112:Xgap1|wrong|9e7015b01c63ca61|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B12:L113:Xgap2|wrong|854e6b185da3e9fd|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L53:Xgap0|wrong|d01771c104b6a89e|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L54:Xgap1|wrong|5f31c40c53c61257|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L55:Xgap2|wrong|1b054797e678de60|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L56:Xgap3|wrong|241eab5608493bf3|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L57:Xgap4|wrong|241eab5608493bf3|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L58:Xgap5|wrong|1c2c7a87e13d74c6|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L59:Xgap6|wrong|d1f39bfda1f82f91|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L60:Xgap7|wrong|d56b8ce5caa662c6|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L61:Xgap8|wrong|a0b1a7c3ee649700|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L62:Xgap9|wrong|73d9f446cf661b84|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L63:Xgap10|wrong|35046f15d2629c82|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B6:L64:Xgap11|wrong|699b901cd2b43f2c|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L78:Xgap0|wrong|a87b1a52f4780189|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L79:Xgap1|wrong|5fb9370d93035381|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L80:Xgap2|wrong|298edf70769fe5be|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L81:Xgap3|wrong|4ad05092c5411ab6|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L82:Xgap4|wrong|90763c1b500d2ba7|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L83:Xgap5|wrong|148053d8279a92c5|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L84:Xgap6|wrong|168d3eecd4f68761|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L85:Xgap7|wrong|e25d04a9edf1561a|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L86:Xgap8|wrong|ff06ef05814a41dd|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L87:Xgap9|wrong|b8f5db9cbf1e676a|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L88:Xgap10|wrong|817f35546ff28400|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L89:Xgap11|wrong|a1bbc667f2f2de3e|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L90:Xgap12|wrong|e46bf86109332088|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L91:Xgap13|wrong|11f64cc91588bbc2|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L92:Xgap14|wrong|6018f3dfc563427c|#10|blank-row wrong @ inject
blank-row:inject:2026-03-rpas-central-four-seasons:B9:L93:Xgap15|wrong|e70c1d6cc9967c47|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L10:Xgap0|wrong|f336d4270120e774|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L11:Xgap1|wrong|0fe0371965ee6c04|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L12:Xgap2|wrong|592a1a258b20683e|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L13:Xgap3|wrong|a1c1b34d6483a555|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L14:Xgap4|wrong|a1c1b34d6483a555|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L15:Xgap5|wrong|f13568ddd36a6842|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L16:Xgap6|wrong|327552209de933a7|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L17:Xgap7|wrong|74d003344cdc7393|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L18:Xgap8|wrong|de0bd06229f203d5|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L19:Xgap9|wrong|4149fed88139c6c6|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L20:Xgap10|wrong|a3a2eac96cf5bf6c|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L21:Xgap11|wrong|2111111c897414fb|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L35:Xgap0|wrong|ec2bfe5d55ff823e|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L36:Xgap1|wrong|8e652605adcbf268|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L37:Xgap2|wrong|4d33ceefb829648a|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L38:Xgap3|wrong|ac513328bbccee54|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L39:Xgap4|wrong|6a5e6c807d72260c|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L40:Xgap5|wrong|4c4a168874924934|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L41:Xgap6|wrong|dfc82095e0613e50|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L42:Xgap7|wrong|ea38e84ac5d4a9fb|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L43:Xgap8|wrong|e6f673cb5325049b|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L44:Xgap9|wrong|edf0872181fcab1f|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L45:Xgap10|wrong|2a6317ebe2f99b4f|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L46:Xgap11|wrong|22bbc524956eb38a|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L47:Xgap12|wrong|854455a0f936cdc9|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L48:Xgap13|wrong|3e16c8320751d4d7|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L49:Xgap14|wrong|5170f4f0e84f4e9c|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B4:L50:Xgap15|wrong|e4d7f4ff534fd4df|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B5:L54:Xgap0|wrong|9ea1165e2340210b|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B5:L55:Xgap1|wrong|e4a77f69e5830821|#10|blank-row wrong @ inject
blank-row:inject:2026-04-asset-mgmt-cfo-coo-waldorf:B5:L56:Xgap2|wrong|fb3f9417a2ddf4d4|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L25:Xgap0|wrong|5dd9a1da041bf2fa|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L26:Xgap1|wrong|2a0676bd52f20612|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L27:Xgap2|wrong|41f8ef1fdb24475e|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L28:Xgap3|wrong|e653aff8f21277d9|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L29:Xgap4|wrong|a27b9a3a286fe59f|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L30:Xgap5|wrong|a27b9a3a286fe59f|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L31:Xgap6|wrong|7dea45a1a77b3d7c|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L32:Xgap7|wrong|5d77a4600fcb73c6|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L33:Xgap8|wrong|adc6db9569813807|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L34:Xgap9|wrong|3324679037263dc4|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L35:Xgap10|wrong|c82c48aa890135e2|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L36:Xgap11|wrong|ebab5a229c9e0f58|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B3:L37:Xgap12|wrong|d2d39cb771c79bf3|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L51:Xgap0|wrong|ca51d01fcf44ff53|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L52:Xgap1|wrong|a0efc01bba494ad6|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L53:Xgap2|wrong|b4bc32d5a5c5bb42|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L54:Xgap3|wrong|fd9734d9e35943fe|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L55:Xgap4|wrong|6d31b28adc0ee9cb|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L56:Xgap5|wrong|6e3af273d5a9da70|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L57:Xgap6|wrong|d8aa8068a909602f|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L58:Xgap7|wrong|cf12c24eb57a0348|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L59:Xgap8|wrong|6107e5fe5b26e4ea|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L60:Xgap9|wrong|364ca857882eb758|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L61:Xgap10|wrong|76670e09def4669d|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L62:Xgap11|wrong|00391a89578564cd|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L63:Xgap12|wrong|bf5c58fa6f3931b5|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L64:Xgap13|wrong|395ff488552cc171|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L65:Xgap14|wrong|395ff488552cc171|#10|blank-row wrong @ inject
blank-row:inject:2026-05-fintech-forum-cto-summit:B6:L66:Xgap15|wrong|60481ecc941116bb|#10|blank-row wrong @ inject
blank-row:inject:consultants:B16:L93:Xgap0|wrong|355b3aaf9460b0b3|#10|blank-row wrong @ inject
blank-row:inject:consultants:B16:L94:Xgap1|wrong|15ddf75ad7c2fbe0|#10|blank-row wrong @ inject
blank-row:inject:consultants:B16:L95:Xgap2|wrong|0551171c5f97b1f7|#10|blank-row wrong @ inject
blank-row:inject:consultants:B17:L100:Xgap0|wrong|8d6a0042490dbf54|#10|blank-row wrong @ inject
blank-row:inject:consultants:B17:L101:Xgap1|wrong|afdc7528451285a6|#10|blank-row wrong @ inject
blank-row:inject:consultants:B17:L102:Xgap2|wrong|8c9a3d41313f938b|#10|blank-row wrong @ inject
blank-row:inject:consultants:B18:L107:Xgap0|wrong|fe4d0a9cfbf395fb|#10|blank-row wrong @ inject
blank-row:inject:consultants:B18:L108:Xgap1|wrong|1850639e22bbd9a3|#10|blank-row wrong @ inject
blank-row:inject:consultants:B18:L109:Xgap2|wrong|662eddca548d87f3|#10|blank-row wrong @ inject
blank-row:inject:consultants:B19:L114:Xgap0|wrong|479c05e401714ac3|#10|blank-row wrong @ inject
blank-row:inject:consultants:B19:L115:Xgap1|wrong|873ee5c1c70d8538|#10|blank-row wrong @ inject
blank-row:inject:consultants:B19:L116:Xgap2|wrong|360cdc5eb6ee2f75|#10|blank-row wrong @ inject
blank-row:inject:consultants:B20:L121:Xgap0|wrong|3389d65500eb9a1c|#10|blank-row wrong @ inject
blank-row:inject:consultants:B20:L122:Xgap1|wrong|51e9e4a9d8325265|#10|blank-row wrong @ inject
blank-row:inject:consultants:B20:L123:Xgap2|wrong|044550cfd4c7fffd|#10|blank-row wrong @ inject
blank-row:inject:consultants:B9:L43:Xgap0|wrong|61f234fe47099f06|#10|blank-row wrong @ inject
blank-row:inject:consultants:B9:L44:Xgap1|wrong|85b416e51ffbf7bc|#10|blank-row wrong @ inject
blank-row:inject:consultants:B9:L45:Xgap2|wrong|721b642bd3d52778|#10|blank-row wrong @ inject
blank-row:inject:consultants:B9:L46:Xgap3|wrong|d940ecbe81774b8b|#10|blank-row wrong @ inject
blank-row:inject:consultants:B9:L47:Xgap4|wrong|f78a0fdcb16e0dc4|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B12:L57:Xgap12|wrong|e3f4dc8b3fde8d75|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B17:L80:Xgap0|wrong|a0d4b7cc48cb758b|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B17:L82:Xgap1|wrong|0aea2627f78d0f63|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B17:L83:Xgap2|wrong|8e659b43c0c7c7e6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B17:L84:Xgap3|wrong|4197bef666ef632b|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B17:L85:Xgap4|wrong|ea5f98e43fb54415|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B18:L89:Xgap0|wrong|07e2ad56918759d5|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B18:L91:Xgap1|wrong|1f7f4675ed53c3fd|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B18:L92:Xgap2|wrong|035885886c93862d|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B18:L93:Xgap3|wrong|920d5c0b8df80f86|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B18:L94:Xgap4|wrong|26b13eaed8b272d6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L141:Xgap2|wrong|b50283d0d2d714b0|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L142:Xgap3|wrong|011470f53a587683|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L143:Xgap4|wrong|aefb4ba097b2c60f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L144:Xgap5|wrong|45fb3a5792ebd709|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L145:Xgap6|wrong|564b1e677cc4b50a|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L146:Xgap7|wrong|b9f7e90d276cefe6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L147:Xgap8|wrong|b1fe093bc0eed58d|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L148:Xgap9|wrong|93c0aca9484b23fb|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L149:Xgap10|wrong|65f159d898508fe2|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L150:Xgap11|wrong|8902e7a6b0b98cd7|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L151:Xgap12|wrong|c0823bf7f5b20cae|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L152:Xgap13|wrong|db924eefbeaa222b|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L153:Xgap14|wrong|c18221f54e78bfa6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L154:Xgap15|wrong|144250b82974691e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L155:Xgap16|wrong|6e40e4bf42fca5a1|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L156:Xgap17|wrong|ca51ff2082fee142|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L157:Xgap18|wrong|27de87ee8ab01b80|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L158:Xgap19|wrong|db00eccd6a66e718|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L159:Xgap20|wrong|a31c3e83cb04e6da|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L160:Xgap21|wrong|029ade030931965d|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L161:Xgap22|wrong|9d01c498b9f3c467|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L162:Xgap23|wrong|8828e68cb6272084|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L163:Xgap24|wrong|e81f573809e8b203|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L164:Xgap25|wrong|524b724a1c15f94f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L165:Xgap26|wrong|61ecd68eed39e513|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L166:Xgap27|wrong|2ffbcc03aa0bf8bd|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L167:Xgap28|wrong|47f132cdd784d9b1|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L168:Xgap29|wrong|a38fba3260ad6318|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L169:Xgap30|wrong|6c0912d0ef383b11|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L170:Xgap31|wrong|9ccd1ec85708d0b0|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L171:Xgap32|wrong|1604efc2288e71e4|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L172:Xgap33|wrong|c949134fa87f842e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L173:Xgap34|wrong|59a0eee8601c8f02|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L174:Xgap35|wrong|8348437506c7efe7|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L175:Xgap36|wrong|2d0f8d9547cfc443|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L176:Xgap37|wrong|e4440e8a4f932b73|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L177:Xgap38|wrong|9f24946b4f84bc4c|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L178:Xgap39|wrong|1c107849a6d4443f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L179:Xgap40|wrong|de4667f56a8999ec|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L180:Xgap41|wrong|c2f0ad5f13907309|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L181:Xgap42|wrong|b4f1e684d1cf16b9|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L182:Xgap43|wrong|830dae37d6de6afd|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L183:Xgap44|wrong|4828b1620b2bdd51|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L184:Xgap45|wrong|c0fca11642fc6d25|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L185:Xgap46|wrong|9036c3746ab4660e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L186:Xgap47|wrong|b7e51e7c67119f5e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L187:Xgap48|wrong|8f0d80ae50bcf04e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L188:Xgap49|wrong|673ecf05cc02cc21|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L189:Xgap50|wrong|cf5eb4f931e449f6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L190:Xgap51|wrong|e195ae00c52adf42|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L191:Xgap52|wrong|e9bcc453f48b33f0|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L192:Xgap53|wrong|a3394f380e282fae|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L193:Xgap54|wrong|8e8d7e86a829dd3b|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L194:Xgap55|wrong|5e1658a4005bada0|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L195:Xgap56|wrong|c1c24de478e14918|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L196:Xgap57|wrong|2c863f47f04b04ec|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L197:Xgap58|wrong|8ee3335ffc4524c9|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L198:Xgap59|wrong|c291e0782d426e49|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L199:Xgap60|wrong|78ce027ba33c3f7c|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L200:Xgap61|wrong|ae7e38df8d9fc25e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L201:Xgap62|wrong|53c23e1a57516ff4|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L202:Xgap63|wrong|080d3ae57bcda977|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L203:Xgap64|wrong|33a2da0cec1ef90a|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L204:Xgap65|wrong|3f766a5c8ea276a9|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L205:Xgap66|wrong|b944c49132edf68f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L206:Xgap67|wrong|98bc2162b5aef453|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L207:Xgap68|wrong|c3ee6c6cb5ca5000|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L208:Xgap69|wrong|12512354de7ef97a|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L209:Xgap70|wrong|8dd92fd3f05980e1|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L210:Xgap71|wrong|0e7b099f765c5499|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L211:Xgap72|wrong|17fb56f822c9f8a1|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L212:Xgap73|wrong|6dfde2f8b7d26e37|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L213:Xgap74|wrong|f72a6357eaa2f63e|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L214:Xgap75|wrong|7a3488bc4cfb141a|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L215:Xgap76|wrong|d7fc08c11748bb93|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L216:Xgap77|wrong|81f262d06c235b90|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L217:Xgap78|wrong|a7017f48de588705|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L218:Xgap79|wrong|debd195814c1e18b|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L219:Xgap80|wrong|f498cacf6635a84f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L220:Xgap81|wrong|f70dfa4d00bcd0da|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L221:Xgap82|wrong|7c7c80deefd0940f|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L222:Xgap83|wrong|688e95693b5fe407|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L223:Xgap84|wrong|d29fa9654e2757be|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L224:Xgap85|wrong|505b221d6ecd0faa|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L225:Xgap86|wrong|b9f4bb136503aec8|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L226:Xgap87|wrong|5ef4fd6427b13af6|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L227:Xgap88|wrong|b10b9ccda40b0889|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L228:Xgap89|wrong|4698df4f52f4cdbc|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L229:Xgap90|wrong|c5f3b52e9d88c3df|#10|blank-row wrong @ inject
blank-row:inject:east-coast:B24:L230:Xgap91|wrong|55090f9b78057ef0|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L61:Xgap0|wrong|85da99635ec2934e|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L62:Xgap1|wrong|dc3b00f0d7ff40ac|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L63:Xgap2|wrong|1189bbe77d4a674b|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L64:Xgap3|wrong|1189bbe77d4a674b|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L65:Xgap4|wrong|1189bbe77d4a674b|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L66:Xgap5|wrong|cbaf6df7f6b46401|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L67:Xgap6|wrong|cbaf6df7f6b46401|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L68:Xgap7|wrong|b4c3a1a3e4f15dca|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L69:Xgap8|wrong|4a131b5db7b8d559|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L70:Xgap9|wrong|75f79a9be6953c93|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L71:Xgap10|wrong|85bcd89324cd838c|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L72:Xgap11|wrong|5d8128221dc00968|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L73:Xgap12|wrong|488be44801770dec|#10|blank-row wrong @ inject
blank-row:inject:fintech:B10:L74:Xgap13|wrong|8d8ac5821ce2d239|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L100:Xgap9|wrong|ea85871680e28ab8|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L101:Xgap10|wrong|75081395bdd28ab2|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L102:Xgap11|wrong|f7a3f1d6b4b20c07|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L103:Xgap12|wrong|f7a3f1d6b4b20c07|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L104:Xgap13|wrong|f7a3f1d6b4b20c07|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L105:Xgap14|wrong|f7a3f1d6b4b20c07|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L106:Xgap15|wrong|3ce3ead90c32addb|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L91:Xgap0|wrong|708a929cde66c22f|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L92:Xgap1|wrong|c2a20822e7ca4694|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L93:Xgap2|wrong|5d41c095d4a373a5|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L94:Xgap3|wrong|1d2cc927b6eaa7dc|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L95:Xgap4|wrong|4d79f67671a7165f|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L96:Xgap5|wrong|b42a9a94a9239e59|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L97:Xgap6|wrong|eca55de31b84e690|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L98:Xgap7|wrong|48071a0e4a3a441c|#10|blank-row wrong @ inject
blank-row:inject:fintech:B14:L99:Xgap8|wrong|802b436a2a18b28b|#10|blank-row wrong @ inject
blank-row:inject:fintech:B15:L111:Xgap0|wrong|3590284829dde4cc|#10|blank-row wrong @ inject
blank-row:inject:fintech:B15:L112:Xgap1|wrong|0dd2253438c46363|#10|blank-row wrong @ inject
blank-row:inject:fintech:B15:L113:Xgap2|wrong|797f81d4b22fd5dd|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L78:Xgap0|wrong|37b14f54a21b3fea|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L79:Xgap1|wrong|7183d011caa8715c|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L80:Xgap2|wrong|61d64c0c8052f690|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L81:Xgap3|wrong|1e14368464c9b4d0|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L82:Xgap4|wrong|1da4c38889438238|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L83:Xgap5|wrong|b1fa661430d20162|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L84:Xgap6|wrong|41d9f3739ad98538|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L85:Xgap7|wrong|1fd287155d479055|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L86:Xgap8|wrong|b82cccae607a57b7|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L87:Xgap9|wrong|547f6d20d3ccac89|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L88:Xgap10|wrong|b3f569433ded723a|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L89:Xgap11|wrong|0ff162b67a861174|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L90:Xgap12|wrong|04c08f7e87fee0ba|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L91:Xgap13|wrong|4362aebb8c2aae0d|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B13:L92:Xgap14|wrong|78cf32a919c99de0|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B14:L97:Xgap0|wrong|1a7778c3f088e1e8|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B14:L98:Xgap1|wrong|809c53a32d95a5ff|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B14:L99:Xgap2|wrong|2da233149512778d|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B15:L104:Xgap0|wrong|85160d96261d77c2|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B15:L105:Xgap1|wrong|f1d92526ecd522c6|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B15:L106:Xgap2|wrong|002fcc6451529921|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L54:Xgap0|wrong|050f91e896fbe185|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L55:Xgap1|wrong|f66c2f54a110b15b|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L56:Xgap2|wrong|88f08c59163d3d3c|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L57:Xgap3|wrong|88f08c59163d3d3c|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L58:Xgap4|wrong|38da7bd2aa7ec778|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L59:Xgap5|wrong|fa2e2e555f9049b8|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L60:Xgap6|wrong|3ad7807aff42087b|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L61:Xgap7|wrong|7afa7fd428d0bbcf|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L62:Xgap8|wrong|cc00489e80c26006|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L63:Xgap9|wrong|be9a675a7d88c0b7|#10|blank-row wrong @ inject
blank-row:inject:fixed-income:B9:L64:Xgap10|wrong|5ba69c37fc6f4a55|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L66:Xgap1|wrong|1b6fb577c30e42d1|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L67:Xgap2|wrong|8c899cc125f6dc50|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L68:Xgap3|wrong|c32235fc56243691|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L69:Xgap4|wrong|cbd2073845de39e4|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L70:Xgap5|wrong|c62e675afdeb955f|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L71:Xgap6|wrong|20196ec7807ec161|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L72:Xgap7|wrong|79f6297fa55c583b|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L73:Xgap8|wrong|724a3780956c5dd0|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L74:Xgap9|wrong|1fcdda574f8023fe|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L75:Xgap10|wrong|355ad224cb710a42|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L76:Xgap11|wrong|ebc2cdcee6c8fa26|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L77:Xgap12|wrong|43316a325fd2251e|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L78:Xgap13|wrong|d5041d2c2bae0b5f|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L79:Xgap14|wrong|c689e676963f4452|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L80:Xgap15|wrong|d49bb3bef48b915f|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B14:L81:Xgap16|wrong|014e78e9c6401deb|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L103:Xgap0|wrong|27861f5dd0a0a529|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L104:Xgap1|wrong|1eb43c6430719478|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L105:Xgap2|wrong|700bbb6fb98d1dc8|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L106:Xgap3|wrong|1b31bccd651a32b6|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L107:Xgap4|wrong|d68a99b09216a6dd|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L108:Xgap5|wrong|44c46e0e90d8b8a7|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L109:Xgap6|wrong|1e3567ef670a15ea|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L110:Xgap7|wrong|43dee9731b3307e4|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L111:Xgap8|wrong|43dee9731b3307e4|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B17:L112:Xgap9|wrong|b66e7aaec22de127|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L117:Xgap0|wrong|fa20c1ab12398c80|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L118:Xgap1|wrong|778119a79880242a|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L119:Xgap2|wrong|fab96b0c4a718fba|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L120:Xgap3|wrong|eb5a141dd41078b1|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L121:Xgap4|wrong|83ec9bf1f291f26f|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L122:Xgap5|wrong|6bd47c309dbf4452|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L123:Xgap6|wrong|d85d5e26f1cf1cc9|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L124:Xgap7|wrong|309c8eefca7c1c38|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L125:Xgap8|wrong|309c8eefca7c1c38|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B18:L126:Xgap9|wrong|80b153877a27d111|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B9:L44:Xgap0|wrong|e50a3659460f3289|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B9:L45:Xgap1|wrong|36628470c5391379|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B9:L46:Xgap2|wrong|47540a2ca38ff4ae|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B9:L47:Xgap3|wrong|e7d214c29e9db4a8|#10|blank-row wrong @ inject
blank-row:inject:redefining-fi:B9:L48:Xgap4|wrong|fc46314f0a3d77bc|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L70:Xgap1|wrong|c7da7e4d4cc25880|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L71:Xgap2|wrong|2876efc523176979|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L72:Xgap3|wrong|dd2833c83dd14313|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L73:Xgap4|wrong|eacc64cb215e8f9e|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L74:Xgap5|wrong|1268bf9dba2054d2|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L75:Xgap6|wrong|400e85c0fd4201b7|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L76:Xgap7|wrong|6736c492459ffcf1|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L77:Xgap8|wrong|8f76e464150d91dd|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L78:Xgap9|wrong|66dceb32c19d25fc|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L79:Xgap10|wrong|15772fb68742bea3|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L80:Xgap11|wrong|bec24388a344a1e7|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L81:Xgap12|wrong|4078afd0c819fe12|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L82:Xgap13|wrong|12c5b28b85adb99e|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L83:Xgap14|wrong|f9e353bb9e902741|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L84:Xgap15|wrong|89a1712744a8af04|#10|blank-row wrong @ inject
blank-row:inject:ria:B15:L85:Xgap16|wrong|23fc3b3559d34e76|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L106:Xgap0|wrong|87354353d087c7c7|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L107:Xgap1|wrong|bf7418a170100e7c|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L108:Xgap2|wrong|596ba294f3913b29|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L109:Xgap3|wrong|4cd67a14c1d29d3d|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L110:Xgap4|wrong|b359f1ee64790a19|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L111:Xgap5|wrong|3be810cf07590ce4|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L112:Xgap6|wrong|3c425f856fd62172|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L113:Xgap7|wrong|51a7d2b4da643057|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L114:Xgap8|wrong|51a7d2b4da643057|#10|blank-row wrong @ inject
blank-row:inject:ria:B18:L115:Xgap9|wrong|a493660217578274|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L120:Xgap0|wrong|9c5c7bf6c2d8e36c|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L121:Xgap1|wrong|6cb1c2a089c48d26|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L122:Xgap2|wrong|0a712502ae89af17|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L123:Xgap3|wrong|161b48427103493b|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L124:Xgap4|wrong|832b63f7332b22d9|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L125:Xgap5|wrong|fe09ef09ffbbbd44|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L126:Xgap6|wrong|967350f1e7a09e38|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L127:Xgap7|wrong|3ca917f45f82ccae|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L128:Xgap8|wrong|3ca917f45f82ccae|#10|blank-row wrong @ inject
blank-row:inject:ria:B19:L129:Xgap9|wrong|10ce265f86b2acbd|#10|blank-row wrong @ inject
blank-row:inject:ria:B9:L42:Xgap0|wrong|ec29511d4f251734|#10|blank-row wrong @ inject
blank-row:inject:ria:B9:L43:Xgap1|wrong|c703865f12ac050a|#10|blank-row wrong @ inject
blank-row:inject:ria:B9:L44:Xgap2|wrong|7212e2d05bce61b7|#10|blank-row wrong @ inject
blank-row:inject:ria:B9:L45:Xgap3|wrong|498f8532f2b75168|#10|blank-row wrong @ inject
blank-row:inject:ria:B9:L46:Xgap4|wrong|b51dc72a87a9c29a|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L66:Xgap0|wrong|5a8c4e2bcd78276c|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L67:Xgap1|wrong|1739c2f490bc3fea|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L68:Xgap2|wrong|1739c2f490bc3fea|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L69:Xgap3|wrong|1739c2f490bc3fea|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L70:Xgap4|wrong|1739c2f490bc3fea|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L71:Xgap5|wrong|1739c2f490bc3fea|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L72:Xgap6|wrong|a0c0298e15fe0eef|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L73:Xgap7|wrong|96abd03766bf1e01|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L74:Xgap8|wrong|5ec1487b59e631d6|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L75:Xgap9|wrong|3c7bf96e0b12776f|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L76:Xgap10|wrong|3656e3ce0e1bb079|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L77:Xgap11|wrong|46838ebd3f2f258a|#10|blank-row wrong @ inject
blank-row:inject:rpas:B10:L78:Xgap12|wrong|1bd5cbd30b2bc3dc|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L100:Xgap5|wrong|1ebf1b75ecb197b7|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L101:Xgap6|wrong|7e463f25e3f93108|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L102:Xgap7|wrong|41437dc2a7f38fcd|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L103:Xgap8|wrong|e74f267978de9e59|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L104:Xgap9|wrong|0432360689c76eae|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L105:Xgap10|wrong|f70195916c1f4719|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L106:Xgap11|wrong|7646afee075cce32|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L107:Xgap12|wrong|9539132cb33a93e5|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L108:Xgap13|wrong|70a8d33559d5b542|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L109:Xgap14|wrong|f0029e3427fbac63|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L110:Xgap15|wrong|88300d933c45eefa|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L95:Xgap0|wrong|060033ffdd84a3c0|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L96:Xgap1|wrong|3daaaec511b83eb6|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L97:Xgap2|wrong|7ecd57e766fde542|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L98:Xgap3|wrong|a8137ab9543d9e54|#10|blank-row wrong @ inject
blank-row:inject:rpas:B14:L99:Xgap4|wrong|70ff2f0a13c75ba8|#10|blank-row wrong @ inject
blank-row:inject:rpas:B15:L115:Xgap0|wrong|21fa616535061c3b|#10|blank-row wrong @ inject
blank-row:inject:rpas:B15:L116:Xgap1|wrong|ab5b0f6679c85657|#10|blank-row wrong @ inject
blank-row:inject:rpas:B15:L117:Xgap2|wrong|9273cd37baf8d75a|#10|blank-row wrong @ inject
blank-row:inject:rpas:B16:L122:Xgap0|wrong|ce3ec888939e627b|#10|blank-row wrong @ inject
blank-row:inject:rpas:B16:L123:Xgap1|wrong|4e48cfe292fc81b2|#10|blank-row wrong @ inject
blank-row:inject:rpas:B16:L124:Xgap2|wrong|2c6e6fcd3f3ddefc|#10|blank-row wrong @ inject
blank-row:inject:rpas:B17:L129:Xgap0|wrong|5f7fd0ab5747dd3f|#10|blank-row wrong @ inject
blank-row:inject:rpas:B17:L130:Xgap1|wrong|15cf0885a8ba6701|#10|blank-row wrong @ inject
blank-row:inject:rpas:B17:L131:Xgap2|wrong|adeff21e279b6499|#10|blank-row wrong @ inject
blank-row:remove:2024-05-east-coast-family-office:B2:L24:Xgap|wrong|d15a08950d8ee515|#10|blank-row wrong @ remove
blank-row:remove:2024-05-east-coast-family-office:B7:L82:Xgap|wrong|0eda984e390dec86|#10|blank-row wrong @ remove
blank-row:remove:2025-03-dci-rpas-central:B0:L5:Xgap|wrong|be51e010fd572957|#10|blank-row wrong @ remove
blank-row:remove:2025-03-dci-rpas-central:B14:L314:Xgap|wrong|3b2fd5f5ac43f9ce|#10|blank-row wrong @ remove
blank-row:remove:2025-03-dci-rpas-central:B17:L338:Xgap|wrong|96ae11a36f145768|#10|blank-row wrong @ remove
blank-row:remove:2025-04-asset-mgmt-cfo-coo:B2:L36:Xgap|wrong|a8fbc04b8d613c00|#10|blank-row wrong @ remove
blank-row:remove:2025-05-redefining-fixed-income-private-credit:B1:L26:Xgap|wrong|60c08a8756a327a9|#10|blank-row wrong @ remove
blank-row:remove:2025-06-ria-investment-forum:B9:L235:Xgap|wrong|ab2c19f343cfcc20|#10|blank-row wrong @ remove
blank-row:remove:2025-10-consultants-roundtable:B21:L208:Xgap|text_drift|59b15d065bbfd152|#10|section fused: warning anchor moved
blank-row:remove:2025-10-consultants-roundtable:B3:L37:Xgap|wrong|18709fa986498391|#10|blank-row wrong @ remove
blank-row:remove:2026-03-rpas-central-four-seasons:B3:L38:Xgap|wrong|a32e8d6f45a75cbe|#10|blank-row wrong @ remove
blank-row:remove:east-coast:B14:L88:Xgap|wrong|07e2ad56918759d5|#10|blank-row wrong @ remove
blank-row:remove:east-coast:B21:L265:Xgap|wrong|19791cf4d346c2a4|#10|blank-row wrong @ remove
blank-row:remove:east-coast:B9:L59:Xgap|wrong|776d3a2a0ffe20d9|#10|blank-row wrong @ remove
blank-row:remove:fintech:B24:L276:Xgap|text_drift|c1cbb4508975b515|#10|section fused: warning anchor moved
blank-row:remove:fixed-income:B22:L245:Xgap|text_drift|9e18294de16354ac|#10|section fused: warning anchor moved
blank-row:remove:rpas:B25:L229:Xgap|text_drift|46b2f7aafa622c89|#10|section fused: warning anchor moved
column-shift:2024-05-east-coast-family-office:B4:L18:X0|wrong|db4e75aacd75a844|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2024-05-east-coast-family-office
column-shift:2025-03-dci-rpas-central:B11:L229:X0|wrong|36c914258b55ab59|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2025-03-dci-rpas-central
column-shift:2025-03-dci-rpas-central:B12:L231:X0|wrong|fe1c222bf686931d|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2025-03-dci-rpas-central
column-shift:2025-04-asset-mgmt-cfo-coo:B11:L120:X0|wrong|865db476f660c3f3|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2025-04-asset-mgmt-cfo-coo
column-shift:2025-05-redefining-fixed-income-private-credit:B8:L79:X0|wrong|c578c312578b22d4|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2025-05-redefining-fixed-income-private-credit
column-shift:2025-10-fixed-income-trading-summit:B6:L51:X0|wrong|fe04ab3268cfa8e1|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2025-10-fixed-income-trading-summit
column-shift:2026-03-rpas-central-four-seasons:B7:L67:X0|wrong|3c126e8133e0b0de|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-03-rpas-central-four-seasons
column-shift:2026-03-rpas-central-four-seasons:B8:L74:X0|wrong|f75e7b0728258384|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-03-rpas-central-four-seasons
column-shift:2026-04-asset-mgmt-cfo-coo-waldorf:B2:L24:X0|wrong|aaa430307d12b3c6|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
column-shift:2026-04-asset-mgmt-cfo-coo-waldorf:B3:L31:X0|wrong|92db7532997b6e02|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
column-shift:2026-05-fintech-forum-cto-summit:B4:L40:X0|wrong|1821a9d4783a9dc1|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-05-fintech-forum-cto-summit
column-shift:2026-05-fintech-forum-cto-summit:B5:L47:X0|wrong|7eb16883a519bf22|BL-MUTATION-COLUMN-SHIFT|column-shift wrong @ 2026-05-fintech-forum-cto-summit
header-typo:2024-05-east-coast-family-office:B1:L7:X0|wrong|017ba43fc7391544|#5|header-typo wrong @ 2024-05-east-coast-family-office
header-typo:2024-05-east-coast-family-office:B2:L12:X0|wrong|4ccddafeb160f56e|#5|header-typo wrong @ 2024-05-east-coast-family-office
header-typo:2024-05-east-coast-family-office:B3:L16:X0|wrong|e72ad0cf622b5530|#5|header-typo wrong @ 2024-05-east-coast-family-office
header-typo:2024-05-east-coast-family-office:B4:L18:X0|wrong|5d1bbd666801f704|#5|header-typo wrong @ 2024-05-east-coast-family-office
header-typo:2025-03-dci-rpas-central:B0:L0:X0|wrong|b742afa92f2fa5e0|#5|header-typo wrong @ 2025-03-dci-rpas-central
header-typo:2025-03-dci-rpas-central:B10:L220:X0|wrong|2d8ad7578cdff8fd|#5|header-typo wrong @ 2025-03-dci-rpas-central
header-typo:2025-03-dci-rpas-central:B12:L231:X0|wrong|b58ffa5f3ed5693a|#5|header-typo wrong @ 2025-03-dci-rpas-central
header-typo:2025-03-dci-rpas-central:B17:L258:X0|wrong|04d828f2cdf4d40c|#5|header-typo wrong @ 2025-03-dci-rpas-central
header-typo:2025-03-dci-rpas-central:B20:L315:X0|wrong|83fe9620bc73bb45|#5|header-typo wrong @ 2025-03-dci-rpas-central
header-typo:2025-04-asset-mgmt-cfo-coo:B11:L120:X0|wrong|eac92abcf78b30bb|#5|header-typo wrong @ 2025-04-asset-mgmt-cfo-coo
header-typo:2025-04-asset-mgmt-cfo-coo:B18:L228:X0|wrong|a9184229ce3dda6c|#5|header-typo wrong @ 2025-04-asset-mgmt-cfo-coo
header-typo:2025-04-asset-mgmt-cfo-coo:B20:L310:X0|wrong|10c2d61cace06744|#5|header-typo wrong @ 2025-04-asset-mgmt-cfo-coo
header-typo:2025-04-asset-mgmt-cfo-coo:B9:L110:X0|wrong|24e523275b739689|#5|header-typo wrong @ 2025-04-asset-mgmt-cfo-coo
header-typo:2025-05-redefining-fixed-income-private-credit:B0:L0:X0|wrong|78e61f5ca67aeb8b|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B15:L197:X0|wrong|51536398d9246fd8|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B18:L217:X0|wrong|937c7dfb3ce42a61|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B30:L331:X0|wrong|97c81980b1dc9ed3|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B31:L332:X0|wrong|885b7a444380837b|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B6:L69:X0|wrong|0af6532add66923d|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-05-redefining-fixed-income-private-credit:B8:L79:X0|wrong|d23cd88ce0de325c|#5|header-typo wrong @ 2025-05-redefining-fixed-income-private-credit
header-typo:2025-06-ria-investment-forum:B1:L4:X0|wrong|6f11c1ff53e66158|#5|header-typo wrong @ 2025-06-ria-investment-forum
header-typo:2025-06-ria-investment-forum:B3:L13:X0|wrong|26b674ea05f08dab|#5|header-typo wrong @ 2025-06-ria-investment-forum
header-typo:2025-06-ria-investment-forum:B7:L33:X0|wrong|cbb4590ac92f3f1f|#5|header-typo wrong @ 2025-06-ria-investment-forum
header-typo:2025-10-consultants-roundtable:B0:L0:X0|wrong|b15c9d5b13b9bc5d|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B11:L76:X0|wrong|51d19773e49659ce|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B13:L81:X0|wrong|f75fe9e6dbbfa2f0|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B15:L95:X0|wrong|2ae2d821b1f15bbd|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B27:L173:X0|wrong|48fef14414adb315|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B38:L249:X0|wrong|c0a0721b3c49385b|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B39:L250:X0|wrong|3fa95731a1372d49|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B6:L44:X0|wrong|a9f48f56cd00f514|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-consultants-roundtable:B8:L55:X0|wrong|b246b40b2dda52ee|#5|header-typo wrong @ 2025-10-consultants-roundtable
header-typo:2025-10-fixed-income-trading-summit:B0:L0:X0|wrong|640b6949cd6fa340|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B1:L8:X0|wrong|c6da67673c8c5dfe|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B10:L83:X0|wrong|264798d1c60d5115|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B4:L32:X0|wrong|9fb72eb92de18d65|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B5:L37:X0|wrong|e1d7dc7b87ca0dbd|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B6:L51:X0|wrong|5fe8dad2b3ecb1ca|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2025-10-fixed-income-trading-summit:B9:L76:X0|wrong|5d0246ed919642c7|#5|header-typo wrong @ 2025-10-fixed-income-trading-summit
header-typo:2026-03-rpas-central-four-seasons:B0:L0:X0|wrong|bb8f3a4e62a40bf9|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B10:L96:X0|wrong|f7ac22204b5bb375|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B11:L103:X0|wrong|d023984348e19bb9|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B12:L110:X0|wrong|64c3adb79c916a13|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B2:L16:X0|wrong|57cb96252efaf1e0|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B42:L724:X0|wrong|62cda96f5de4faa4|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B43:L725:X0|wrong|d5e926ed5806b217|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B6:L51:X0|wrong|06f31ffcd67f1b26|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-03-rpas-central-four-seasons:B7:L67:X0|wrong|4d428627c72f55d5|#5|header-typo wrong @ 2026-03-rpas-central-four-seasons
header-typo:2026-04-asset-mgmt-cfo-coo-waldorf:B0:L0:X0|wrong|8368b76c5a72bf58|#5|header-typo wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
header-typo:2026-04-asset-mgmt-cfo-coo-waldorf:B1:L8:X0|wrong|03efb95c34651fbd|#5|header-typo wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
header-typo:2026-04-asset-mgmt-cfo-coo-waldorf:B2:L24:X0|wrong|f3fbdf5028f8632c|#5|header-typo wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
header-typo:2026-04-asset-mgmt-cfo-coo-waldorf:B7:L65:X0|wrong|e7f04826a2924a74|#5|header-typo wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
header-typo:2026-05-fintech-forum-cto-summit:B0:L0:X0|wrong|3fabf890eeada7c1|#5|header-typo wrong @ 2026-05-fintech-forum-cto-summit
header-typo:2026-05-fintech-forum-cto-summit:B1:L8:X0|wrong|1fa0646e85016a62|#5|header-typo wrong @ 2026-05-fintech-forum-cto-summit
header-typo:2026-05-fintech-forum-cto-summit:B3:L23:X0|wrong|aec3cfdbeb7c82c5|#5|header-typo wrong @ 2026-05-fintech-forum-cto-summit
header-typo:2026-05-fintech-forum-cto-summit:B4:L40:X0|wrong|bd4115f680ff65f3|#5|header-typo wrong @ 2026-05-fintech-forum-cto-summit
header-typo:2026-05-fintech-forum-cto-summit:B9:L81:X0|wrong|9a5cbea49175a307|#5|header-typo wrong @ 2026-05-fintech-forum-cto-summit
header-typo:consultants:B1:L3:X0|wrong|525c3ef22ea568f5|#5|header-typo wrong @ consultants
header-typo:consultants:B11:L53:X0|wrong|f0d4bbaa71656970|#5|header-typo wrong @ consultants
header-typo:consultants:B15:L84:X0|wrong|4f4822296d3142b2|#5|header-typo wrong @ consultants
header-typo:consultants:B16:L91:X0|wrong|cb091652334d9ecf|#5|header-typo wrong @ consultants
header-typo:consultants:B17:L98:X0|wrong|2bc8f019a50dbcb3|#5|header-typo wrong @ consultants
header-typo:consultants:B18:L105:X0|wrong|3843463c5eb90920|#5|header-typo wrong @ consultants
header-typo:consultants:B19:L112:X0|wrong|8732df930f7ed37f|#5|header-typo wrong @ consultants
header-typo:consultants:B2:L9:X0|wrong|91c58a4cb0d3bb73|#5|header-typo wrong @ consultants
header-typo:consultants:B20:L119:X0|wrong|67d8707a70454270|#5|header-typo wrong @ consultants
header-typo:consultants:B23:L143:X0|wrong|0b792c7ac6020ffe|#5|header-typo wrong @ consultants
header-typo:consultants:B25:L181:X0|wrong|ab0efe50db7c1b40|#5|header-typo wrong @ consultants
header-typo:consultants:B27:L187:X0|wrong|152b3440a25312cd|#5|header-typo wrong @ consultants
header-typo:consultants:B29:L196:X0|wrong|4fa34c9b9e4ce1a3|#5|header-typo wrong @ consultants
header-typo:consultants:B31:L205:X0|wrong|20569c50ba4541c4|#5|header-typo wrong @ consultants
header-typo:consultants:B33:L214:X0|wrong|b527d8be5bd6c26d|#5|header-typo wrong @ consultants
header-typo:consultants:B35:L222:X0|wrong|67eb3eafadfbcefd|#5|header-typo wrong @ consultants
header-typo:consultants:B48:L280:X0|wrong|3a6f29e3ea75ff72|#5|header-typo wrong @ consultants
header-typo:consultants:B49:L281:X0|wrong|b57d0fef8a51cd28|#5|header-typo wrong @ consultants
header-typo:consultants:B7:L37:X0|wrong|094e7f63c5c2b9ec|#5|header-typo wrong @ consultants
header-typo:consultants:B9:L42:X0|wrong|416fffcc1fff1b97|#5|header-typo wrong @ consultants
header-typo:east-coast:B13:L60:X0|wrong|fe49c7cbac821a01|#5|header-typo wrong @ east-coast
header-typo:east-coast:B2:L5:X0|wrong|ae64668631275092|#5|header-typo wrong @ east-coast
header-typo:east-coast:B3:L8:X0|wrong|42974d72c8018709|#5|header-typo wrong @ east-coast
header-typo:east-coast:B6:L26:X0|wrong|8e875d73ccb5921c|#5|header-typo wrong @ east-coast
header-typo:east-coast:B7:L28:X0|wrong|8165af460664f363|#5|header-typo wrong @ east-coast
header-typo:east-coast:B8:L31:X0|wrong|3fe29d1c3e0bcacc|#5|header-typo wrong @ east-coast
header-typo:east-coast:B9:L34:X0|wrong|9a623af49ce96ba2|#5|header-typo wrong @ east-coast
header-typo:fintech:B11:L77:X0|wrong|ae13d0dd0c49b982|#5|header-typo wrong @ fintech
header-typo:fintech:B14:L89:X0|wrong|4d82ed54547d3ba9|#5|header-typo wrong @ fintech
header-typo:fintech:B2:L5:X0|wrong|c816456e067ee62e|#5|header-typo wrong @ fintech
header-typo:fintech:B21:L159:X0|wrong|82c595497e6026be|#5|header-typo wrong @ fintech
header-typo:fintech:B3:L12:X0|wrong|3747ac47af9e40db|#5|header-typo wrong @ fintech
header-typo:fintech:B8:L40:X0|wrong|aec1cd4cfd066ec2|#5|header-typo wrong @ fintech
header-typo:fintech:B9:L43:X0|wrong|c93b117f51c64193|#5|header-typo wrong @ fintech
header-typo:fixed-income:B1:L3:X0|wrong|f9d09b3fe092c1ea|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B10:L67:X0|wrong|784d80bcb1083da1|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B13:L76:X0|wrong|f5912d81688ba418|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B14:L95:X0|wrong|d8ba880216f3ad6c|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B15:L102:X0|wrong|67f08e517d770882|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B17:L124:X0|wrong|398a2ad94eea62a5|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B19:L162:X0|wrong|bdccce940f6713ec|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B2:L11:X0|wrong|d4bf10d5862e3b8c|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B7:L40:X0|wrong|a89eb4738e3190b7|#5|header-typo wrong @ fixed-income
header-typo:fixed-income:B8:L43:X0|wrong|632a855a4e7cb3aa|#5|header-typo wrong @ fixed-income
header-typo:redefining-fi:B1:L3:X0|wrong|a555dd112fae0d3b|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B11:L54:X0|wrong|f876fe5ce1d9d74d|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B15:L84:X0|wrong|2ff5ef9ae2190844|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B17:L101:X0|wrong|c27cf1cececa6337|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B18:L115:X0|wrong|fa20c1ab12398c80|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B2:L9:X0|wrong|88883c87b2ce69d7|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B36:L354:X0|wrong|5aea2a588bb5640a|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B37:L355:X0|wrong|75ff3e71417d0b65|#5|header-typo wrong @ redefining-fi
header-typo:redefining-fi:B9:L43:X0|wrong|140a8b3d6e1e2446|#5|header-typo wrong @ redefining-fi
header-typo:ria:B1:L4:X0|wrong|df12c86f6c0ee05d|#5|header-typo wrong @ ria
header-typo:ria:B12:L58:X0|wrong|932b628672225141|#5|header-typo wrong @ ria
header-typo:ria:B16:L88:X0|wrong|6167f708dbddd193|#5|header-typo wrong @ ria
header-typo:ria:B18:L104:X0|wrong|167b005197aa02af|#5|header-typo wrong @ ria
header-typo:ria:B19:L118:X0|wrong|e8aea6b239e6a31c|#5|header-typo wrong @ ria
header-typo:ria:B2:L10:X0|wrong|fe66bca84b038c3c|#5|header-typo wrong @ ria
header-typo:ria:B7:L36:X0|wrong|e93a58be06612bf4|#5|header-typo wrong @ ria
header-typo:ria:B9:L41:X0|wrong|75294b8965af58e2|#5|header-typo wrong @ ria
header-typo:rpas:B1:L3:X0|wrong|a18bad499326ba5b|#5|header-typo wrong @ rpas
header-typo:rpas:B11:L81:X0|wrong|f53e89fe2e39fb28|#5|header-typo wrong @ rpas
header-typo:rpas:B14:L93:X0|wrong|f657ed68661b7975|#5|header-typo wrong @ rpas
header-typo:rpas:B15:L113:X0|wrong|d8ccc2566f791c8c|#5|header-typo wrong @ rpas
header-typo:rpas:B16:L120:X0|wrong|d2fc2d7920ade03c|#5|header-typo wrong @ rpas
header-typo:rpas:B17:L127:X0|wrong|1b8c7c3be1be076d|#5|header-typo wrong @ rpas
header-typo:rpas:B19:L149:X0|wrong|f92b02e53627b7d3|#5|header-typo wrong @ rpas
header-typo:rpas:B2:L11:X0|wrong|b208cd37760d5cf6|#5|header-typo wrong @ rpas
header-typo:rpas:B21:L189:X0|wrong|22b3e4f57c87eeaf|#5|header-typo wrong @ rpas
header-typo:rpas:B23:L198:X0|wrong|2fc01fcdd526131f|#5|header-typo wrong @ rpas
header-typo:rpas:B54:L339:X0|wrong|b304742c8e92f26e|#5|header-typo wrong @ rpas
header-typo:rpas:B55:L340:X0|wrong|52255b1366b648a9|#5|header-typo wrong @ rpas
header-typo:rpas:B7:L39:X0|wrong|47ae461330937d22|#5|header-typo wrong @ rpas
header-typo:rpas:B8:L42:X0|wrong|f46251985025acab|#5|header-typo wrong @ rpas
merged-cell:2025-03-dci-rpas-central:B20:L317:X0|wrong|0adf033ce35ffd8e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-03-dci-rpas-central
merged-cell:2025-03-dci-rpas-central:B20:L318:X1|wrong|0adf033ce35ffd8e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-03-dci-rpas-central
merged-cell:2025-04-asset-mgmt-cfo-coo:B20:L312:X0|wrong|8970f5df7ddcb5f1|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-04-asset-mgmt-cfo-coo
merged-cell:2025-04-asset-mgmt-cfo-coo:B20:L313:X1|wrong|8970f5df7ddcb5f1|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-04-asset-mgmt-cfo-coo
merged-cell:2025-05-redefining-fixed-income-private-credit:B15:L199:X0|wrong|2011467be7fc2fc1|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-05-redefining-fixed-income-private-credit
merged-cell:2025-05-redefining-fixed-income-private-credit:B15:L200:X1|wrong|2011467be7fc2fc1|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-05-redefining-fixed-income-private-credit
merged-cell:2025-06-ria-investment-forum:B0:L0:X0|wrong|ff12b76922801904|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-06-ria-investment-forum
merged-cell:2025-06-ria-investment-forum:B7:L35:X0|wrong|930e2c45a22bf8cf|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-06-ria-investment-forum
merged-cell:2025-06-ria-investment-forum:B7:L36:X1|wrong|930e2c45a22bf8cf|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-06-ria-investment-forum
merged-cell:2025-10-consultants-roundtable:B15:L97:X0|wrong|98c558ca27ff3acf|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B15:L98:X1|wrong|98c558ca27ff3acf|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X10|wrong|3dd202fde705e809|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X11|text_drift|1fb4a91c4e2d7201|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable [triaged 2026-08-10: blockRef.index moved, kind unchanged]
merged-cell:2025-10-consultants-roundtable:B28:L209:X12|text_drift|1fb4a91c4e2d7201|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable [triaged 2026-08-10: blockRef.index moved, kind unchanged]
merged-cell:2025-10-consultants-roundtable:B28:L209:X13|text_drift|1fb4a91c4e2d7201|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable [triaged 2026-08-10: blockRef.index moved, kind unchanged]
merged-cell:2025-10-consultants-roundtable:B28:L209:X14|text_drift|1fb4a91c4e2d7201|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable [triaged 2026-08-10: blockRef.index moved, kind unchanged]
merged-cell:2025-10-consultants-roundtable:B28:L209:X17|signal_loss|9df19215529e729c|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X18|signal_loss|9df19215529e729c|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X19|signal_loss|9df19215529e729c|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X2|wrong|b337b557f93541ce|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X20|signal_loss|9df19215529e729c|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X3|wrong|4020188b6d49b35c|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X4|wrong|4020188b6d49b35c|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X5|wrong|8b49e3de211040fb|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X6|wrong|8b49e3de211040fb|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X7|wrong|8b49e3de211040fb|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X8|wrong|8b49e3de211040fb|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-consultants-roundtable:B28:L209:X9|wrong|3dd202fde705e809|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-consultants-roundtable
merged-cell:2025-10-fixed-income-trading-summit:B32:L251:X0|text_drift|3cd87210268fb7ff|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2025-10-fixed-income-trading-summit [triaged 2026-08-10: snippet moved]
merged-cell:2025-10-fixed-income-trading-summit:B4:L34:X0|wrong|03b354ca4a6df468|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-fixed-income-trading-summit
merged-cell:2025-10-fixed-income-trading-summit:B4:L34:X1|wrong|6dda2b7985764cb5|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-fixed-income-trading-summit
merged-cell:2025-10-fixed-income-trading-summit:B4:L35:X1|wrong|03b354ca4a6df468|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2025-10-fixed-income-trading-summit
merged-cell:2026-03-rpas-central-four-seasons:B22:L237:X0|text_drift|faf860bf2fe2d923|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2026-03-rpas-central-four-seasons [triaged 2026-08-10: snippet moved]
merged-cell:2026-04-asset-mgmt-cfo-coo-waldorf:B29:L339:X0|text_drift|c410bd345b901dca|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2026-04-asset-mgmt-cfo-coo-waldorf [triaged 2026-08-10: snippet moved]
merged-cell:2026-04-asset-mgmt-cfo-coo-waldorf:B36:L744:X0|wrong|74f6df6a2d959f06|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
merged-cell:2026-04-asset-mgmt-cfo-coo-waldorf:B36:L744:X6|wrong|74f6df6a2d959f06|BL-MUTATION-MERGED-CELL|merged-cell wrong @ 2026-04-asset-mgmt-cfo-coo-waldorf
merged-cell:2026-05-fintech-forum-cto-summit:B30:L311:X0|text_drift|3cd87210268fb7ff|BL-MUTATION-MERGED-CELL|merged-cell signal_loss @ 2026-05-fintech-forum-cto-summit [triaged 2026-08-10: snippet moved]
merged-cell:consultants:B0:L0:X0|wrong|d1e411fcd98f05d9|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B0:L0:X1|wrong|d1e411fcd98f05d9|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B0:L0:X2|wrong|d1e411fcd98f05d9|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B0:L0:X3|wrong|d1e411fcd98f05d9|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B2:L11:X0|wrong|0a6301cead1a44a5|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B2:L12:X1|wrong|0a6301cead1a44a5|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B22:L141:X0|wrong|07d262de77a52a27|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B22:L141:X1|wrong|07d262de77a52a27|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B24:L146:X0|wrong|fa45597af471c656|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B26:L184:X0|wrong|1df0a929429da796|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B26:L184:X6|wrong|71ae6a57da42cc8d|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B28:L190:X0|wrong|a43cd861c7cdb167|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B28:L190:X6|wrong|c20aa61e11b663b7|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B30:L199:X0|wrong|03cce9e99ddf5211|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B30:L199:X6|wrong|e9594e4d031b0822|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B32:L208:X0|wrong|d86e59d48445629e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B32:L208:X6|wrong|91cab3bf467df40e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L217:X0|wrong|8190e4057c4ef81b|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L217:X6|wrong|05cda92cc233df41|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L219:X0|wrong|6715e5cf5af1165d|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L219:X6|wrong|5e8474cd11f48612|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L220:X0|wrong|9bb536331841552c|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B34:L220:X6|wrong|6f86464c79768bd8|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:consultants:B36:L225:X0|wrong|df266a7836fc14b3|BL-MUTATION-MERGED-CELL|merged-cell wrong @ consultants
merged-cell:east-coast:B0:L0:X0|wrong|83c1b857b7e1f63e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ east-coast
merged-cell:east-coast:B2:L6:X0|wrong|acbdffced56558e3|BL-MUTATION-MERGED-CELL|merged-cell wrong @ east-coast
merged-cell:east-coast:B7:L29:X0|wrong|30b49dd2cad347d1|BL-MUTATION-MERGED-CELL|merged-cell wrong @ east-coast
merged-cell:fintech:B0:L0:X0|wrong|a690c39881c3d175|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B0:L0:X1|wrong|a690c39881c3d175|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B0:L0:X2|wrong|a690c39881c3d175|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B0:L0:X3|wrong|a690c39881c3d175|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B22:L162:X0|wrong|6e933bbd18839196|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X0|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X1|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X2|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X3|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X4|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X5|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B46:L299:X7|wrong|20054eed74398d33|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B6:L35:X0|wrong|674766c251dd296a|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fintech:B6:L35:X1|wrong|6aa1707795971e3b|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fintech
merged-cell:fixed-income:B0:L0:X0|wrong|e1c1a31761119407|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B0:L0:X1|wrong|e1c1a31761119407|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B0:L0:X2|wrong|e1c1a31761119407|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B0:L0:X3|wrong|e1c1a31761119407|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B18:L127:X0|wrong|47464d4487c91e30|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B20:L165:X0|wrong|2149a2d773248171|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B5:L35:X0|wrong|75786a824c6b778a|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:fixed-income:B5:L35:X1|wrong|ce007b09fb41df92|BL-MUTATION-MERGED-CELL|merged-cell wrong @ fixed-income
merged-cell:redefining-fi:B2:L11:X0|wrong|6a7df1ffa371a1c3|BL-MUTATION-MERGED-CELL|merged-cell wrong @ redefining-fi
merged-cell:redefining-fi:B2:L12:X1|wrong|6a7df1ffa371a1c3|BL-MUTATION-MERGED-CELL|merged-cell wrong @ redefining-fi
merged-cell:ria:B0:L0:X0|wrong|5bc091126917a469|BL-MUTATION-MERGED-CELL|merged-cell wrong @ ria
merged-cell:ria:B2:L12:X0|wrong|f1d99d6f163cfd6a|BL-MUTATION-MERGED-CELL|merged-cell wrong @ ria
merged-cell:ria:B2:L13:X1|wrong|f1d99d6f163cfd6a|BL-MUTATION-MERGED-CELL|merged-cell wrong @ ria
merged-cell:ria:B5:L31:X0|wrong|d081edfc1b3f01a9|BL-MUTATION-MERGED-CELL|merged-cell wrong @ ria
merged-cell:ria:B5:L31:X1|wrong|0e0437a0a8f36e04|BL-MUTATION-MERGED-CELL|merged-cell wrong @ ria
merged-cell:rpas:B0:L0:X0|wrong|aaa8c03eed1f041e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B0:L0:X1|wrong|aaa8c03eed1f041e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B0:L0:X2|wrong|aaa8c03eed1f041e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B0:L0:X3|wrong|aaa8c03eed1f041e|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B20:L152:X0|wrong|6af0f0cbc876b432|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B22:L192:X0|wrong|419978ba00ca1bb3|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B24:L201:X0|wrong|7207ddf71191c452|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X0|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X1|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X2|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X3|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X4|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X5|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X6|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B36:L263:X8|wrong|aa85327809316484|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B5:L34:X0|wrong|e83173f863e06a4a|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
merged-cell:rpas:B5:L34:X1|wrong|243d55a1abb97c96|BL-MUTATION-MERGED-CELL|merged-cell wrong @ rpas
section-reorder:2024-05-east-coast-family-office:B0:L0:Xpair0|wrong|66b8ac0a63c31873|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2024-05-east-coast-family-office
section-reorder:2025-03-dci-rpas-central:B0:L0:Xpair0|wrong|be51e010fd572957|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2025-03-dci-rpas-central
section-reorder:2025-03-dci-rpas-central:B7:L0:Xpair7|wrong|c828fb41662f336f|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2025-03-dci-rpas-central
section-reorder:2025-04-asset-mgmt-cfo-coo:B0:L0:Xpair0|wrong|039b26584e9a431d|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2025-04-asset-mgmt-cfo-coo
section-reorder:2025-04-asset-mgmt-cfo-coo:B3:L0:Xpair3|wrong|2baa011816897c0a|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2025-04-asset-mgmt-cfo-coo
section-reorder:2025-06-ria-investment-forum:B0:L0:Xpair0|wrong|ff12b76922801904|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ 2025-06-ria-investment-forum
section-reorder:consultants:B0:L0:Xpair0|wrong|d1e411fcd98f05d9|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B14:L0:Xpair14|wrong|b580accef0915e76|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B15:L0:Xpair15|wrong|1b9d86a9d0008e33|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B16:L0:Xpair16|wrong|bc882578ffc8b00c|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B20:L0:Xpair20|wrong|49a91c23044ae3cc|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B21:L0:Xpair21|wrong|49a91c23044ae3cc|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B22:L0:Xpair22|wrong|2e1c90fe9529102a|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B23:L0:Xpair23|wrong|39a0e648bb9081dd|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B24:L0:Xpair24|wrong|85ae10a45aa89e72|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B25:L0:Xpair25|wrong|76ff0df470523170|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B26:L0:Xpair26|wrong|2215476afc2be95c|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B27:L0:Xpair27|wrong|a7e9cd231de90663|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B28:L0:Xpair28|wrong|335532ac394ba066|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B29:L0:Xpair29|wrong|0a8130f010cc132a|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B30:L0:Xpair30|wrong|60ce312e8bcdda69|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B31:L0:Xpair31|wrong|120399d960940357|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B32:L0:Xpair32|wrong|acb2a4bb7ced12cf|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B33:L0:Xpair33|wrong|b3908f3d63a08da9|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B34:L0:Xpair34|wrong|7e59a70a1e54c0ca|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:consultants:B35:L0:Xpair35|wrong|e33888d5479b50db|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ consultants
section-reorder:east-coast:B0:L0:Xpair0|wrong|3670bb413ffebddb|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ east-coast
section-reorder:east-coast:B12:L0:Xpair12|wrong|251be562f511a40a|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ east-coast
section-reorder:east-coast:B13:L0:Xpair13|wrong|251be562f511a40a|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ east-coast
section-reorder:east-coast:B14:L0:Xpair14|wrong|5f5a522065eeb697|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ east-coast
section-reorder:fintech:B0:L0:Xpair0|wrong|a690c39881c3d175|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fintech
section-reorder:fintech:B18:L0:Xpair18|wrong|50b93445ac0d09ac|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fintech
section-reorder:fintech:B19:L0:Xpair19|wrong|50b93445ac0d09ac|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fintech
section-reorder:fintech:B20:L0:Xpair20|wrong|50b93445ac0d09ac|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fintech
section-reorder:fintech:B21:L0:Xpair21|wrong|b147ebf9d1953525|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fintech
section-reorder:fixed-income:B0:L0:Xpair0|wrong|e1c1a31761119407|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B13:L0:Xpair13|wrong|434ca7f9005e70e5|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B15:L0:Xpair15|wrong|f9278c8f53afd92b|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B16:L0:Xpair16|wrong|f9278c8f53afd92b|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B17:L0:Xpair17|wrong|dc1ae4ec6e965108|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B18:L0:Xpair18|wrong|8f967ddf5f7ce25d|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B19:L0:Xpair19|wrong|c43e036f06aa3b19|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:fixed-income:B20:L0:Xpair20|wrong|ca68b678c2bf06e5|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ fixed-income
section-reorder:redefining-fi:B14:L0:Xpair14|wrong|5ad8aeedf716bb29|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ redefining-fi
section-reorder:redefining-fi:B15:L0:Xpair15|wrong|c82b6795db9f2091|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ redefining-fi
section-reorder:ria:B0:L0:Xpair0|wrong|d51d0dd076c16877|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ ria
section-reorder:ria:B15:L0:Xpair15|wrong|1d69b554af416891|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ ria
section-reorder:ria:B16:L0:Xpair16|wrong|415ed0c92a26370c|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ ria
section-reorder:rpas:B0:L0:Xpair0|wrong|aaa8c03eed1f041e|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B14:L0:Xpair14|wrong|bc3190155a747958|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B15:L0:Xpair15|wrong|8e091fe472591535|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B17:L0:Xpair17|wrong|f2a47c4ed3159b79|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B18:L0:Xpair18|wrong|f2a47c4ed3159b79|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B19:L0:Xpair19|wrong|4b265551b9de6959|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B20:L0:Xpair20|wrong|ee9d32b5f1f9e8c5|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B21:L0:Xpair21|wrong|47e858827b67c3be|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B22:L0:Xpair22|wrong|509bb5ee348d929f|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B23:L0:Xpair23|wrong|85c3a094f1e23e8b|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
section-reorder:rpas:B24:L0:Xpair24|wrong|7c7741ef71276546|BL-MUTATION-SECTION-ORDER|section-reorder wrong @ rpas
`;

export const KNOWN_SILENT_HOLES: readonly KnownHole[] = RAW_HOLES.trim()
  .split("\n")
  .map((line) => {
    const [siteId, kind, fingerprint, finding, ...noteParts] = line.split("|");
    return {
      siteId: siteId!,
      kind: kind as Alarm["kind"],
      fingerprint: fingerprint!,
      finding: finding!,
      note: noteParts.join("|"),
    };
  });
