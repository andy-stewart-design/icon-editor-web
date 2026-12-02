# Live Rounded Corners Specification

## Status

- Readiness: Ready for planning
- Blocking decisions: None
- Overview: [overview.md](overview.md)
- Source: Rounded-corners discussion and resize decision, with Figma screenshots supplied as an interaction reference.

## Problem and intended outcome

Rectangle rounding currently produces ordinary path curves. The original corner and its radius aren't available to edit later, and other paths have no equivalent rounding control. A user should be able to select a corner in the Node tool and set an individual radius, or set a default for all eligible corners from the Shape sidebar.

## Scope

- **PR 1:** Live rounding where two straight segments meet, via the Shape sidebar default and Node sidebar override. New rectangles use the same corner model as other paths.
- **PR 2:** Extend those same sidebar controls to corners that join a line and a curve or two curves.

Non-goals: rounding open endpoints or Smooth and Symmetric nodes, recovering live corner data from existing curves, adding a drawing-time toolbar control, matching Figma's exact geometry, or providing a command to turn generated arcs into editable nodes.

## Current behavior and evidence

Static source inspection only:

- The [rectangle tool](../../src/core/tools/rectTool.ts) passes a radius to [`makeRect`](../../src/core/geometry/shapes.ts), which limits it to half the shorter side and bakes nonzero rounding into cubic curves. The [toolbar](../../src/components/toolbar/index.tsx) doesn't currently expose its radius input.
- The [Node inspector](../../src/components/properties-panel/node-section/index.tsx) distinguishes Straight from Free by handle presence; both use the `corner` mode in the [document model](../../src/core/model.ts). The model reserves a place for a radius but doesn't implement live rounding. [Segment geometry](../../src/core/geometry/segments.ts) treats a segment as a line only when both facing handles are absent.
- [Canvas drawing](../../src/components/canvas/content-layer/index.tsx) and [SVG copy](../../src/components/copy-svg-button/index.tsx) share the [serializer](../../src/core/serialize/index.ts). [Bounds](../../src/core/geometry/bounds.ts), [hit testing](../../src/core/geometry/hit.ts), and [Node tool editing](../../src/core/tools/nodeTool.ts) use segment geometry separately.
- [Selection resize](../../src/core/commands/transform.ts) can scale axes independently. The current [transforms](../../src/core/geometry/transform.ts) scale anchors and handles, so an existing baked arc stretches with the path. Live corners refit to the transformed segments rather than stretching with the path.

## Requirements and invariants

- **R1 — Eligibility.** Offer rounding only at a Straight or Free node where two usable segments meet at a corner. PR 1 requires two line segments; PR 2 adds line–curve and curve–curve joins. Check each segment's geometry independently of the selected node's mode.
- **R2 — Live controls.** Set or clear a radius in the Node inspector. Keep the source node, any original Bézier handles, and the requested radius editable; rounding must not add stored path nodes. A completed field edit is one undoable change.
- **R3 — Fitting.** Round a corner with a circular arc that meets both retained segments smoothly. If the requested radius doesn't fit, reduce what is drawn without reducing the stored request. Neighboring rounds must not consume overlapping portions of a shared segment.
- **R4 — One visible path.** Drawing, shape bounds, hit testing, and SVG export must agree on the rounded outline. In Node mode, clicking a generated arc selects its source corner. The arc isn't an independently editable segment.
- **R5 — Rectangles and compatibility.** New rectangles use four original corner nodes and the same live radius as other paths. An existing path with no radius data renders as before; no attempt is made to infer a radius from its curves.
- **R6 — Resize.** Shape resize via canvas handles or sidebar sizes keeps the requested Shape default and Node overrides fixed in document units, whether the resize is uniform, non-uniform, or flips the shape. Circular corners refit and may clamp or recover without changing the requests or baking the corner. For example, a 4×4 shape with radius 2 still requests 2 at 8×8 or eight times its original size. Artboard “Scale on resize” is distinct: it scales coordinates and both kinds of requests together by the artboard size ratio. With it off, only the artboard size changes.
- **R7 — Document contract.** A node radius is an optional override in document units. A stored radius must be finite and nonnegative; invalid values must not enter the rounding calculation. Committed radii survive save and reload.
- **R8 — Shape default and inheritance.** Store an optional finite, nonnegative default radius on each shape, in document units. Resolve an eligible corner’s request as explicit node override (including zero), then shape default, then zero. Shape edits never rewrite node overrides; entering zero clears a nonzero default. Saved explicit shape zeros are not migrated. Node reset removes the override and restores inheritance. Existing rectangles, baked paths, and stored node radii (including explicit zero) are not migrated.

## Behavior and contracts

### Eligibility and editing

An open path's interior nodes and a closed path's seam follow the same rules. An endpoint has no join to round. Exclude joins with a zero-length side, straight-through joins, and reversals. A Free node can be ineligible if its segments already meet smoothly. A Straight node can touch a curve when a neighboring node has a Bézier handle facing it; that join is unsupported in PR 1 even though the selected node has no handles.

The Node inspector displays the **resolved requested** radius, not the fitted radius. Entry writes an explicit override, even when equal to the inherited value; zero keeps the corner sharp and Reset removes the override. For a multi-node selection, show mixed when resolved requests differ and apply entry or Reset only to eligible nodes; Reset must remain available when any eligible selected node has an override, even if all displayed values match. When no selected node is eligible, don't allow a radius edit. Distinguish a corner that touches an unsupported curve in PR 1 from an eligible corner with a radius of zero. A temporarily ineligible node draws its source geometry without applying any retained radius.

The Shape sidebar edits the stored default for the selected shapes, not the resolved values of their nodes. Display 0 for either an absent default or an explicit zero; show mixed only when the displayed defaults differ. Entry applies the same default to the selected shapes; entering 0 clears nonzero defaults. There is no Shape Reset. Defaults can be set or retained even when no corner currently qualifies. Invalid entries do not change the document; each edit that changes the default is one undo step. Re-entering 0 for absent or explicit-zero defaults does not change history.

### Fitting and path editing

Support both inward and outward turns. Fitting must be deterministic for a given path and set of requests, including where a closed path wraps around to its first node. If a corner cannot be joined safely with a nonzero radius, draw that join unrounded rather than introducing a gap, overlap on the shared segment, or non-finite geometry. PR 2 must match the direction of the retained curves at the trim points, not just the directions at the original node.

Keep original nodes and handles available for editing even when they do not lie on the visible rounded outline. A retained part of a segment still targets its corresponding source segment and position for existing editing actions. A generated arc is not a target for segment insertion or cutting; don't route an arc hit to a neighboring segment as a fallback. SVG contains the evaluated outline, not editor-only radius controls or the untrimmed source outline.

## Ownership and boundaries

The document owns source nodes, handles, shape defaults, and node overrides; the fitted outline is derived, not saved as a second path. Geometry shared by drawing, export, bounds, and hit testing must retain enough information to resolve hits to the source corner or segment. The inspectors and Node tool edit the document through normal history rather than changing the derived outline. Resolve inheritance in the shared evaluation path used by all outline consumers, not separately in drawing, export, bounds, or hit testing. Apply R6 independently to the stored default and each stored override, preserving absence and explicit zero. Persist both fields; ordinary source edits and document copies (including duplicate and internal copy/paste) preserve them. When breaking a path, preserve the default on the remaining shape and on any resulting shapes from that source; surviving nodes keep their overrides, even if they become ineligible. New nodes do not copy neighboring overrides; they can inherit the owning shape’s default when eligible.

## Acceptance criteria

| ID  | Requirement(s) | Starting condition / action                                                                                                                                                                                                                           | Expected outcome                                                                                                                                                                                                                                            | Verification approach                           |
| --- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| AC1 | R1             | In PR 1, select Straight and Free nodes with two line segments, including an interior node on an open path and a closed-path seam. Compare with an endpoint, a Smooth or Symmetric node, a straight-through join, a reversal, and a zero-length side. | Only actual corners with two usable line segments on Straight or Free nodes offer rounding.                                                                                                                                                                 | Automated eligibility cases and inspector check |
| AC2 | R1, R3         | Select an angled Straight node where a neighbor's facing handle makes one segment curved, and a Free node at an angled join of two curves. Try both releases.                                                                                         | PR 1 doesn't offer rounding and identifies the curved-side limitation. PR 2 can round both joins and meets each retained side smoothly at its trim point; an already-smooth Free join stays ineligible.                                                     | Geometry tests and inspector check              |
| AC3 | R2, R7         | Set a radius in the inspector on a mixed selection of eligible and ineligible nodes. Save, reopen, and clear the radius on a rounded node. Try an invalid value.                                                                                      | Only eligible nodes are changed. Reopened nodes show their committed requests. Zero restores the source geometry without removing the override. An invalid value doesn't produce an invalid stored radius or outline.                                                                     | Command and persistence tests; inspector check  |
| AC4 (deferred; neither PR) | R2             | Drag a radius handle through several positions and release; undo and redo. Start another drag, then cancel.                                                                                                                                           | The path previews the radius without changing the source topology. Undo and redo restore the before and after radii in one step. Cancel restores the prior radius without adding a step.                                                                    | Interaction test or manual gesture check        |
| AC5 | R3             | Round acute and concave corners. Give adjacent corners, including at a closed-path seam, radii too large for their shared segment, then make more room.                                                                                               | Arcs meet the retained sides, trims don't overlap, and identical input produces the same outline. The requested radii stay unchanged and can fit more fully when room becomes available.                                                                    | Geometry tests                                  |
| AC6 | R4             | Inspect, select, and copy a shape with a visibly rounded corner. Click its arc, try inserting or cutting on the arc, and insert on a retained straight portion.                                                                                       | Bounds and shape hits use the visible outline, and exported SVG matches it. Arc clicks select the original corner; segment insertion and cutting don't act on the arc. Insertion on the retained portion targets the corresponding source segment position. | Geometry, hit, and export tests; editing check  |
| AC7 | R5, R7         | Draw a new rectangle and apply rounding; open a pre-feature path with baked curves and no radius data.                                                                                                                                                | The new rectangle has four source nodes and an editable radius. The old path retains its original rendering with no inferred radii.                                                                                                                         | Shape and document fixtures                     |
| AC8 | R3, R6 | Resize a live-rounded shape uniformly and on one axis using canvas handles and sidebar sizes. Flip it through a handle, shrink and grow it, compare a baked path, and check artboard resize with scaling on and off. | Shape and Node requests stay fixed; fitted arcs stay circular and can clamp and recover. Baked curves transform as before. Only artboard resize with scaling on multiplies the requests by the size ratio. | Focused core regressions; user browser spot-check |
| AC9 | R1, R2, R3     | Change a live-rounded corner to an ineligible mode, then restore the original eligible join. In PR 2, also try a curved join for which no safe positive radius fits.                                                                                  | An ineligible or unfit join renders unrounded without losing its requested radius. Restoring the original join restores its rounding.                                                                                                                       | Mode-change and geometry tests                  |
| AC10 | R1, R2, R7, R8 | Set a Shape default on a mixed shape selection and clear it by entering 0; set a positive override and an explicit zero on inherited corners, then Reset the nodes. Undo/redo and reload. | Only eligible corners round. Overrides win, Reset restores inheritance, and Shape edits never touch node data. Absent and explicit-zero Shape defaults display as 0, not Mixed, and re-entering 0 is a no-op, and committed values survive history and reload. | Focused command and persistence tests; user browser check |
| AC11 | R4–R8 | Resize, copy, and break a path with inherited and overridden corners. Inspect the outline and copy SVG. | Requests follow R6, stored data survives copies and breaks, and all evaluated consumers agree without changing legacy rendering or rectangle creation. | Focused core regressions; user browser spot-check |

## Assumptions

- Multi-selection edits only eligible nodes, following the inspector's existing mixed-value convention. Validate that the distinction is clear with a selection that contains both supported and unsupported corners.
- A radius request stays attached if a node temporarily becomes ineligible (for example, after a mode change); it can take effect again when the join qualifies. This follows the non-destructive model, but the mode-change behavior should be checked in the editor.
- New rectangles can start sharp and be rounded after drawing. Any existing configured drawing radius uses the same live representation; restoring the hidden toolbar control is not needed for this feature.

## Risks and open decisions

- **Blocking:** None.
- **Non-blocking:** Fitting neighboring corners, especially along Bézier curves in PR 2, can produce ambiguous or unusable trim points. Prefer a valid smaller round, or no round, over distorting the rest of the path. The exact fit policy and numerical tolerance are planning details subject to R3.
- **Non-blocking:** Editing a retained segment can change how much room a corner has. Check segment insertion and cutting against rounded paths so an edit never targets generated topology or silently acts at the wrong source position.

## Deferred work

- On-canvas radius dragging was tried and reverted after user feedback. The user approved sidebar-only PR 1. Drag is outside both PRs and requires a separate approved interaction design and delivery decision; AC4 is retained for that future work.

- Line–curve and curve–curve rounding ship in PR 2, not PR 1.
- Conversion of a live corner into ordinary editable curve segments, and inference of live radii from existing paths, are outside both PRs.
