# Live Rounded Corners Implementation Plan

## Governing source

- Governing spec: [spec.md](spec.md)
- Orientation: [overview.md](overview.md)
- Verification preference: keep new automated tests focused on geometry and core regressions; the user is available for hands-on acceptance.

This plan is an execution contract. Routine execution changes only task checkboxes; scope, step IDs, dependencies, expected files, gates, and acceptance mappings change only with explicit user agreement. A checked task does not imply acceptance, approval, or release. In supervised execution, keep manual approvals in extension state.

## Execution constraints

- Paths and commands are relative to the `icon-editor-web` repository root. Preserve unrelated working-tree changes. Keep path evaluation in `src/core`, independent of React and the DOM.
- Type, lint, and format checks passed when the spec was moved. No test or browser baseline was established during planning; Step 1.1 records the focused test baseline. If an existing failure prevents a required check from proving behavior, stop and record it rather than calling the gate passed.
- Reuse Node-only Vitest, existing fixtures, and normal browser workflows. No new browser test framework or exhaustive geometry matrix. User acceptance requires a browser and disposable local drawings/site data. Use an approved running app or `pnpm preview` after `pnpm build`; ask before running `pnpm dev`. If the user or browser is unavailable, leave the relevant manual gate open.
- Keep a short note at each predetermined evidence location when there is a result or blocker. Record the check, outcome, and material caveat, not a transcript. Check verification tasks only after their gates pass and evidence is recorded. Failed, skipped, blocked, and waived checks stay unchecked.
- Escalate contract conflicts before the affected work. Record any explicitly agreed plan changes and rationale in [evidence/changes.md](evidence/changes.md); don't rewrite the contract to match implementation. This plan doesn't authorize publishing or merging.

## Phase overview and delivery boundary

| Phase | Outcome | Dependencies | Exit gate |
| ----- | ------- | ------------ | --------- |
| 1 | Live line–line rounding via Shape defaults and Node overrides in the sidebar, including new rectangles | None | Regression suite, build and source checks, and recorded sidebar feedback; drag is not required |
| 2 | Live line–curve and curve–curve rounding through the same sidebar controls | Phase 1 exit, PR 1 as the base, and separate approval to start curved rounding | Regression and build checks, plus user browser acceptance of curved joins and straight-corner parity |

Delivery boundary: Phase 1 is PR 1; Phase 2 is PR 2. Step 1.5 is deferred outside both PRs. Steps are reviewable increments, not separate PRs. Keep the model/parser/transform changes in Step 1.1 together and the drawing, hit, and edit consumer switch in Step 1.3 together. Don't introduce user-authored radii before the consumer switch is complete.

## Phase 1 — Straight-sided live corners

Outcome: Users can round and re-edit eligible corners, including newly drawn rectangles; drawing, editing, and export agree on the evaluated outline.

Depends on: None.

Review boundary: Two straight segments per join. Curved joins stay unsupported and rectangle creation gets no new toolbar field.

### Step 1.1 — Preserve radius requests in the document and transforms

Requirements / acceptance: R2, R6, R7; AC3 (storage and validation; user edit/reopen in 1.4), AC7 (legacy documents load; rendering in 1.3 and rectangles in 1.4), AC8 (stored radius; outline check at Phase 1 exit).

Depends on: None.

Review boundary: Model and data preservation only; nothing authors or renders a radius yet.

Expected files: `src/core/model.ts`, `src/core/geometry/transform.ts`, `src/core/commands/nodes.ts` (source-node copies), `src/core/model.test.ts`, `src/core/persistence.test.ts`, `src/core/geometry/transform.test.ts`. Storage already persists committed documents; keep that route unless a change is necessary to preserve the field.

Tasks:

- [x] Run the focused command below before changes; note baseline failures separately if any.
- [x] Add optional `cornerRadius` to the node and validate finite, nonnegative values at the document boundary. Keep radius-less documents compatible without inferring radii or rewriting old curves.
- [x] Preserve requests in point mapping and source-node copies used by topology edits. Keep requests fixed under shape resize (canvas handles and sidebar sizes); scale requests only for artboard “Scale on resize”. Newly inserted nodes don't inherit a nearby corner's radius.
- [x] Add compact coverage for a valid saved request, malformed radius data, and uniform, one-axis, and flipped shape scaling plus artboard keep/scale. Reuse legacy fixtures rather than adding a second document harness.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification: Run `pnpm test src/core/model.test.ts src/core/persistence.test.ts src/core/geometry/transform.test.ts src/core/commands/nodes.test.ts`. Expect radius-less documents to load, valid requests to survive round-trip, invalid values not to enter the model, and transforms to preserve or scale the request as specified. No browser check: nothing is exposed yet.

Completion gate: Source data round-trips, transforms don't lose it, and legacy behavior remains covered by the existing suites. Evidence: [evidence/step-1.1.md](evidence/step-1.1.md).

### Step 1.2 — Evaluate line–line corners without changing source topology

Requirements / acceptance: R1–R4; AC1 (geometry portion; inspector in 1.4), AC2 (PR 1 curve detection; UI in 1.4, curved fitting in Phase 2), AC5, AC9 (retained request after ineligibility; editor at Phase 1 exit, curved fallback in 2.2).

Depends on: Step 1.1.

Review boundary: Pure geometry API and tests; no drawing or hit consumers switch yet.

Expected files: new `src/core/geometry/rounded-path.ts` and `src/core/geometry/rounded-path.test.ts`; `src/core/geometry/segments.ts` only for reusable source-segment helpers.

Tasks:

- [x] Classify joins from the selected node and the two facing segment handles. Return enough information to distinguish an unsupported curve from a usable join or a node with no corner. For AC1, a real line–line corner displays Straight: the inspector derives Free from a nonzero handle, which would make at least one side curved. Don't introduce a separate stored Free mode or an impossible Free line–line fixture; exercise Free with handles in Phase 2.
- [x] Evaluate retained pieces and tangent circular arcs in path order. Keep each retained piece's source segment and parameter interval, each arc's source corner ID, and enough fit information to position a radius handle. Preserve subpath closure and unrounded/isolated behavior.
- [x] Fit competing trims deterministically, including the closing edge, without changing stored requests. Preserve source geometry outside the trim intervals; unusable joins stay unrounded.
- [x] Add a compact geometry suite covering eligibility and fallback, and a shared-edge case with acute/concave turns and a closed seam. Assert tangent joins, non-overlapping trims, unchanged requests, and restored rounding when the join qualifies again or the shared edge gains room.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification: After adding the suite, run `pnpm test src/core/geometry/rounded-path.test.ts`. Expect source topology to stay unchanged, capped requests to remain editable, and evaluated pieces to be finite and ordered with stable source references. No browser check before the consumer switch.

Completion gate: One tested evaluator produces pieces the next step can draw and hit without treating generated arcs as source segments. Evidence: [evidence/step-1.2.md](evidence/step-1.2.md).

### Step 1.3 — Switch the visible contour and editing targets together

Requirements / acceptance: R4, R5; AC6, AC7 (legacy-rendering portion; new rectangles in 1.4).

Depends on: Step 1.2.

Review boundary: One atomic consumer switch; verify using a pre-seeded live radius before introducing UI authoring.

Expected files: `src/core/serialize/index.ts`, `src/core/geometry/bounds.ts`, `src/core/geometry/hit.ts`, `src/core/tools/nodeTool.ts`, `src/core/tools/penTarget.ts`, `src/core/tools/penTool.ts` where target handling requires it; existing `src/core/serialize/index.test.ts`, `src/core/geometry/bounds.test.ts`, `src/core/geometry/hit.test.ts`, `src/core/tools/nodeTool.test.ts`, `src/core/tools/penTarget.test.ts` for focused regressions.

Tasks:

- [x] Use evaluated pieces for serialization (canvas, previews, and SVG copy), visible bounds, shape hits, and Node segment outlines. Don't put clipped anchors back into visible bounds. Keep legacy path output and isolated-node behavior.
- [x] Preserve original anchor/handle picking. A visible arc hit resolves to its owning corner in Node mode, never an adjacent edge; don't expose the arc as a target for segment Cut or Node/Pen insertion. Keep unrelated node-level actions unchanged.
- [x] Route retained-piece edits to the original source segment and source position. For Pen, classify the visible hit before deciding whether it can be inserted into; don't fall through to a neighboring edge or treat an arc as empty space.
- [x] Reuse a small rounded-path fixture across focused checks for clipped bounds/hits and SVG, arc target ownership/rejection, and retained-source insertion mapping. Reuse the existing legacy SVG fixture.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification: Run `pnpm test src/core/serialize/index.test.ts src/core/geometry/bounds.test.ts src/core/geometry/hit.test.ts src/core/tools/nodeTool.test.ts src/core/tools/penTarget.test.ts src/core/tools/penTool.test.ts`. Expect the visible contour and SVG to agree, hit/edit targets to resolve as above, and existing unrounded and baked fixtures to retain behavior. The browser check using actual user-authored radii is at Phase 1 exit.

Completion gate: No review boundary with a rounded render but sharp bounds or stale edit targets; legacy SVG and untouched Pen/Node paths still work. Evidence: [evidence/step-1.3.md](evidence/step-1.3.md).

### Step 1.4 — Author live radii through the inspector and Rectangle tool

Requirements / acceptance: R1, R2, R5, R7; AC1 (inspector), AC2 (PR 1 limitation), AC3, AC7 (new rectangles).

Depends on: Step 1.3.

Review boundary: Numeric editing and Rectangle creation; no canvas radius drag.

Expected files: `src/core/commands/nodes.ts`, `src/components/properties-panel/node-section/index.tsx`, `src/core/geometry/shapes.ts`, `src/core/tools/rectTool.ts` if factory wiring needs adjustment, and `src/core/geometry/shapes.test.ts`, and `src/core/commands/nodes.test.ts`.

Tasks:

- [x] Add an eligible-only radius edit through the document command path. Reject invalid values, track one commit as one undo change, and keep requests on ineligible nodes unchanged.
- [x] Reuse the Node inspector's number field and mixed-value pattern; show the requested radius, disable or omit editing if none qualify, and distinguish unsupported curved joins from a zero-radius eligible join.
- [x] Switch `makeRect` to four source corner nodes carrying any configured request, with clamping left to the evaluator. Check `makeRect` consumers before removing the baked construction; use the established evaluated contour for all new Rectangle previews and commits.
- [x] Replace the baked-rectangle factory assertions with four source nodes, the preserved request, and the fitted outline. Add one command-level case for mixed eligibility and invalid input; leave inspector behavior and reload to the browser.
- [ ] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm test src/core/geometry/shapes.test.ts src/core/commands/nodes.test.ts`; expect four source anchors and the correct evaluated fit, ineligible nodes unchanged, and an invalid command to leave the document unchanged.
- Manual: In a disposable drawing, round a new rectangle and a straight-edged open corner; compare an endpoint and an angled node beside a curved segment. Select eligible corners with different requests plus an ineligible node, enter a radius, and undo/redo. Confirm only eligible corners change, a single undo restores the old requests, and unsupported curved joins aren't presented as zero. Try an invalid value, reload to confirm the last valid request, then set it to zero and confirm a sharp corner.

Completion gate: Numeric entry and the Rectangle creation path use the same live contract; the browser check shows edits persist and respect eligibility. Evidence: [evidence/step-1.4.md](evidence/step-1.4.md).

### Step 1.4a — Set a Shape default and reset Node overrides

Requirements / acceptance: R1, R2, R4–R8; AC10–AC11, with AC3, AC6–AC8 regression coverage.

Depends on: Step 1.4 implementation and focused automated checks. Its pending user browser gate can be checked in the same session as 1.4a, but must be recorded separately; this step does not waive or replace it.

Review boundary: Shape default and Node overrides in the sidebar. No rectangle factory change, no migration, and no new outline pipeline.

Expected files: `src/core/model.ts`, `src/core/geometry/rounded-path.ts`, `src/core/geometry/transform.ts`, `src/core/commands/nodes.ts`, shape selection commands (following existing command conventions), relevant copy/break paths if they reconstruct shapes, and the Shape and Node sections under `src/components/properties-panel/`. Keep tests in existing core suites. Adjust evaluator callers only where needed to carry the owning shape default.

Tasks:

- [x] Store and validate the optional shape default; preserve it through persistence, source edits, copies, breaks, and transforms. Treat absent and zero defaults alike in the Shape inspector without migrating saved zeros and leave existing node data and rectangle construction unchanged.
- [x] Resolve node override (including zero), then shape default, then zero in shared evaluation. Check drawing, previews, export, bounds, and hit/edit targets use that result without changing source ownership or eligibility.
- [x] Add Shape entry and mixed-selection display, showing 0 for an absent default. Enter 0 to clear a nonzero default; no Shape Reset. Update Node display to show resolved requests and add eligible-only Reset; entering an inherited value still creates an explicit override. Use ordinary document history.
- [x] Add compact core cases for precedence and eligibility, reset/history and invalid input, persistence, resize, and preservation through copying and breaking. Reuse an inherited-radius fixture to check shared consumer wiring rather than duplicating the existing outline suite.
- [ ] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm test src/core/model.test.ts src/core/persistence.test.ts src/core/geometry/rounded-path.test.ts src/core/geometry/transform.test.ts src/core/commands/commands.test.ts src/core/commands/nodes.test.ts src/core/serialize/index.test.ts src/core/geometry/bounds.test.ts src/core/geometry/hit.test.ts src/core/tools/nodeTool.test.ts src/core/tools/penTarget.test.ts`. Expect precedence, history, preservation and contour parity, with existing legacy regressions passing.
- Manual (user, normal browser): On a new rectangle and another path with eligible and ineligible nodes, set a Shape radius, then set a different Node radius and an explicit zero. Change the Shape default and verify both overrides persist. Reset a node and verify it inherits; enter 0 to clear the Shape default and verify the remaining overrides stay put. Check mixed Shape defaults (absent and explicit zero must show 0 together without an undo step when re-entering 0), mixed Node requests and eligible-only edits, invalid entry, undo/redo, and reload. Spot-check fixed Shape and Node requests under uniform and one-axis resize via handles and sidebar sizes, copy/paste and break, visible bounds and hits, arc ownership and retained-edge editing, and copied SVG. No new browser automation.

Completion gate: Focused tests pass and user browser results confirm AC10–AC11. Leave unconfirmed manual checks open. Neither this nor the Step 1.4 browser checklist blocks opening PR 1. Evidence: `evidence/step-1.4a.md` (create when there is a result or blocker).

### Step 1.5 — Drag a radius without touching Bézier handles (archived / deferred)

The user tried the handle, disliked the UI, reverted it, and explicitly approved opening PR 1 with sidebar-only rounding. The implementation checklist and evidence below are historical, not active work or release gates. Neither PR includes drag. Reopening this work requires a separate user-approved interaction design and delivery decision, followed by gesture acceptance before any future drag release.

Requirements / acceptance: R2, R4; AC4.

Depends on: Step 1.4a completion, including Step 1.4 browser acceptance.

Review boundary: Canvas handle, gesture and history. Use the inspector's radius recipe; don't add a second mutation path.

Expected files: `src/core/tools/nodeTool.ts`, `src/core/tools/types.ts`, `src/components/canvas/tool-overlay/index.tsx` and adjacent styles if needed. Reuse `src/core/commands/nodes.ts` for radius edits.

Tasks:

- [ ] Draw and hit a distinct radius control for an eligible selected corner, including when its request is zero. Keep original node and Bézier handle picking available.
- [ ] Use the existing begin/update/commit/cancel flow. Drag writes an explicit node override for the resolved request and previews the fit; a completed gesture is one undo entry and cancel restores the prior state (including inheritance if there was no override). Respect clamping without replacing the request with the fitted value.
- [ ] Verify handle placement, path and inspector updates, and cancellation in the browser; reuse the existing Node tool transaction tests instead of adding browser automation.
- [ ] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated regression: `pnpm test src/core/tools/nodeTool.test.ts`; existing Node edit/drag history and cancel behavior remain intact.
- Manual: In the Node tool, drag from a zero-radius corner and from an inherited corner through several values at normal and zoomed views. Check that the sidebar and curve follow and source nodes don't multiply. Release, undo once, redo once, then begin another drag and cancel. The final value is restored, and undo history still steps back past only the completed drag. Verify adjacent Bézier handles still work separately.

Completion gate: One gesture, one undo; cancellation adds none; live rounding remains usable via either control. Evidence: [evidence/step-1.5.md](evidence/step-1.5.md).

Phase 1 exit gate: Run `pnpm test`, `pnpm check`, `pnpm lint`, `pnpm format:check`, and `pnpm build` for the sidebar-only PR. The user confirmed that explicit Node zero stays sharp when the Shape default changes, Reset restores inheritance, and radius edits survive undo and reload. They also preferred fixed-radius resize. This is the reported sidebar feedback, not a full browser pass. Other browser checks remain open and do not block opening PR 1; keep the Step 1.4 and 1.4a verification checkboxes open unless their full gates pass.

Retained sidebar integration checklist (not reported as passed): With the built app or an approved running app, round a new rectangle and a non-rectangle path and confirm that the request survives reload. Click the arc, try segment cut/insert on it, then insert on a retained edge and confirm the correct edge was edited. Copy SVG and compare the outline with the canvas. Compare uniform, width-only, and flipped shape resizes (use handles and sidebar sizes where applicable) on live and pre-feature baked paths: both live requests stay fixed, live arcs remain circular and can clamp and recover, and baked curves still stretch. Check that only artboard resize with “Scale on resize” enabled scales both requests. Toggle a live rectangle node to an ineligible mode and then restore Straight; verify its original request takes effect again. Record any results in [evidence/phase-1-exit.md](evidence/phase-1-exit.md), not in the archived drag evidence.

## Phase 2 — Corners adjoining curves

Outcome: The same sidebar controls round eligible line–curve and curve–curve corners without a second document shape, edit path, or export path.

Depends on: Phase 1 exit gate, PR 1 as the base, and separate user approval to start. Do not start curved rounding as part of PR 1.

Review boundary: Curved-side eligibility and fitting. No Figma geometry parity, general curve conversion, or additional control.

### Step 2.1 — Fit a line–curve join behind the existing controls

Requirements / acceptance: R1–R4; AC2 (PR 2 line–curve portion; curve–curve in 2.2), AC5 and AC6 (curved-side shared fitting and retained source mapping).

Depends on: Phase 2 entry conditions above.

Review boundary: One curved side, in either order. Two curved sides remain unsupported until Step 2.2.

Expected files: `src/core/geometry/rounded-path.ts`, new `src/core/geometry/curve-fillet.ts`, `src/core/geometry/rounded-path.test.ts`; the Node inspector only if its eligibility message needs to consume updated evaluator results.

Tasks:

- [x] Detect the actual endpoint directions of the adjoining segments, including cubics whose first or last control coincides with an anchor. Keep already-smooth joins and disallowed modes ineligible.
- [x] Find safe, local trim points so the arc is tangent to the retained line and curve at those points. Split without changing the remaining curve, preserve source parameter mapping, and share the existing trim budget and smaller/unrounded fallback.
- [x] Extend the shared eligibility result so the inspector and evaluator agree. Add one representative fit case with a Straight node whose neighbor makes a side curved, including reversed path order and retained tangent/source mapping assertions.
- [ ] Satisfy the verification and completion gate below, and record concise evidence.

Verification: `pnpm test src/core/geometry/rounded-path.test.ts`; expect a tangent fit with ordered source intervals and unchanged line–line fixtures. In the browser, edit the radius of a Straight node next to a neighbor's facing handle and copy SVG. Expect the new join to round via the sidebar without losing the original node or changing the remainder of the curve.

Completion gate: Valid line–curve paths round through Phase 1's consumers and invalid/smooth joins remain unrounded; no new persistence format. Evidence: [evidence/step-2.1.md](evidence/step-2.1.md).

### Step 2.2 — Fit two curved sides and handle unsafe joins

Requirements / acceptance: R1–R4; AC2 (curve–curve and smooth Free portion), AC5 (shared curved segment), AC9 (curved fallback).

Depends on: Step 2.1.

Review boundary: Two curved sides and safe fitting for neighboring live corners on curves; no change to line–line semantics.

Expected files: `src/core/geometry/curve-fillet.ts`, `src/core/geometry/rounded-path.ts`, `src/core/geometry/rounded-path.test.ts`; Node inspector copy only if needed to remove the PR 1 limitation text for newly supported joins.

Tasks:

- [ ] Extend local fitting to two curved sides. Choose fits deterministically and verify the retained directions at both trim points, not just the direction change at the original anchor.
- [ ] Reject non-finite or unsafe candidates and resolve conflicting trim intervals together before emitting pieces. Fall back to a smaller valid fit or the source join without dropping the request; keep evaluation work bounded.
- [ ] Add a representative curve–curve tangent/shared-interval check and an unsafe or degenerate fit case; confirm a smooth Free join stays unrounded. Reuse existing tests for provenance and export rather than duplicating the renderer suite.
- [ ] Satisfy the verification and completion gate below, and record concise evidence.

Verification: `pnpm test src/core/geometry/rounded-path.test.ts src/core/serialize/index.test.ts`; expect valid fits to join smoothly, shared trims not to overlap, unusable fits to keep a finite source join and retain the request, and straight and legacy fixtures to remain unchanged. In the browser, adjust a curved corner with independent handles and compare with a Free join that already meets smoothly. Edit the original handles and check that the rounding refits and can be cleared without replacing the source nodes.

Completion gate: Both curved join types use the existing path contract with stable, safe behavior as the source geometry changes. Evidence: [evidence/step-2.2.md](evidence/step-2.2.md).

Phase 2 exit gate: After Step 2.2, run `pnpm test`, `pnpm check`, `pnpm lint`, `pnpm format:check`, and `pnpm build`; all must succeed. Have the user try both newly supported joins, including neighboring rounded corners sharing a curve. Confirm visual continuity after sidebar edits, editable source handles, expected undo and SVG output, and correct arc/retained-edge targets. Confirm Shape defaults apply to newly eligible curved joins with Node overrides, including zero, still taking precedence. Spot-check that an already-smooth Free join, a Smooth or Symmetric node, and an endpoint remain ineligible, and that a straight-sided rounded rectangle still behaves as in PR 1. Record the composed result in [evidence/step-2.2.md](evidence/step-2.2.md) before requesting acceptance.

## Final acceptance

| Spec acceptance ID | Owning step / gate                      | Verification and expected result                                                                                           | Evidence location                                                                     |
| ------------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| AC1                | 1.2, 1.4                                | Geometry eligibility plus inspector checks agree on which straight-sided joins qualify.                                    | [1.2](evidence/step-1.2.md), [1.4](evidence/step-1.4.md)                              |
| AC2                | 1.4, 2.1, 2.2 / Phase 2 exit            | PR 1 explains the curve limitation; PR 2 rounds both curved join types smoothly but excludes already-smooth Free joins.    | [1.4](evidence/step-1.4.md), [2.1](evidence/step-2.1.md), [2.2](evidence/step-2.2.md) |
| AC3                | 1.1, 1.4                                | Storage boundary and browser checks cover mixed selection, invalid input, reload, and clearing to zero.                    | [1.1](evidence/step-1.1.md), [1.4](evidence/step-1.4.md)                              |
| AC4                | 1.5 (deferred; neither PR)                      | If separately approved, browser drag previews the fit, commits one undo step, and cancels without adding one.                                      | [1.5](evidence/step-1.5.md) (historical)                                                           |
| AC5                | 1.2, 2.2                                | Fit tests cover deterministic shared-edge limits, inward/outward turns, released room, and no overlapping trims.           | [1.2](evidence/step-1.2.md), [2.2](evidence/step-2.2.md)                              |
| AC6                | 1.3 / Phase 1 exit; Phase 2 exit parity | Core composition and browser checks confirm visible/exported outline and correct arc and retained-edge targets.            | [1.3](evidence/step-1.3.md), [Phase 1 exit](evidence/phase-1-exit.md), [2.2](evidence/step-2.2.md) |
| AC7                | 1.3, 1.4                                | Legacy fixture output stays unchanged; new rounded rectangles have four source corners and live requests.                  | [1.3](evidence/step-1.3.md), [1.4](evidence/step-1.4.md)                              |
| AC8                | 1.1 / Phase 1 exit                      | Canvas and sidebar resize regressions and visual comparison check fixed requests, refitting, and baked behavior; artboard keep/scale remains distinct.                         | [1.1](evidence/step-1.1.md), [Phase 1 exit](evidence/phase-1-exit.md)                              |
| AC9                | 1.2 / Phase 1 exit, 2.2                 | Test and browser checks confirm a temporarily inactive or unfit radius is retained, and restored geometry can round again. | [1.2](evidence/step-1.2.md), [Phase 1 exit](evidence/phase-1-exit.md), [2.2](evidence/step-2.2.md) |
| AC10 | 1.4a | Default and override precedence, mixed state, zero entry, Node Reset, history, and reload. | `evidence/step-1.4a.md` |
| AC11 | 1.4a / Phase 1 exit; Phase 2 exit parity | Resize, copy, and break preserve requests; shared consumers agree. | `evidence/step-1.4a.md`, [Phase 1 exit](evidence/phase-1-exit.md), [2.2](evidence/step-2.2.md) |

## Rollback and recovery

Revert PR 2 independently to return to straight-sided rounding; saved requests on curved joins stay attached but inactive. Revert PR 1 as a unit only, including the document field, transform behavior, and consumers. Pre-feature shapes need no rollback migration. If reverting after users have saved live radii, preserve copies of affected documents and export the visible SVG with the newer build before rollback where appearance matters: a build without evaluation may display those corners sharp. Don't promise that re-saving through an older build preserves live requests. Avoid destructive repair or conversion in either PR.

## Planned deferred checks

- Exact Figma comparison and a broad automated browser matrix are out of scope. Browser acceptance covers the actual editor interactions, while the compact core suites cover geometry and source contracts.
- No PR 1 curved-fit acceptance: the curved cases in AC2, AC5, and AC9 are verified at their Phase 2 owners.
