# Agent Bridge Specification

## Status

- Readiness: Ready for planning
- Blocking decisions: None
- Overview: [overview.md](overview.md)
- Source: App MCP design conversation and interview wrap-up. The user agreed to read access across the workspace, automatic edit access for agent-created boards, a per-artboard toggle, and the shader REPL's basic connection UI without a board picker or extra access message.

## Problem and intended outcome

A person should be able to ask a coding agent to draw, compare, and revise vector icons in the open editor, then review and export the results. The agent should be able to work from an existing icon without changing the original unless the person explicitly grants access to that board.

## Scope

Included:

- Local agent pairing through `app-mcp`; inspect, preview, and export any board in the current workspace.
- Create blank artboards at an explicit size, duplicate existing artboards, and draw or revise artwork on editable boards.
- Live per-board edit permissions, with normal editor history and saving for artwork and board changes.

Non-goals:

- An initial board picker, extra access disclosure, per-edit approval, or settings for saved agent permissions.
- Arbitrary SVG import, SVG-only artwork that the editor cannot represent, pointer automation, or a screenshot of the whole workspace.
- Agent-driven board deletion, workspace replacement, workspace-wide style changes, or automatic resizing or linking of variants.

## Current behavior and evidence

Static source inspection only; no pairing session or runtime trial was performed.

- The [document model](../../src/core/model.ts) stores board-local paths on named square artboards and shares stroke defaults across the workspace. The [Artboard Properties section](../../src/components/properties-panel/document-section/index.tsx) already follows the active board.
- Existing [artboard commands](../../src/core/commands/artboards.ts) place new boards beside existing ones and make them active. Add starts at 24 px; Duplicate preserves dimensions and geometry and assigns fresh IDs. Agent creation must accept the requested size up front and must not activate the new board. Human commands keep their behavior.
- The [command layer](../../src/core/commands.ts) provides undoable commits, which the [persistence layer](../../src/platform/persistence.ts) saves. Live document state can include transaction previews, and the [tool input hook](../../src/hooks/use-tool-input.ts) also tracks interactions, including a live Pen draft. Guarding writes requires more than a transaction check.
- [SVG serialization](../../src/core/serialize/index.ts) already renders one board's content. Reuse that serializer, not the [active-board clipboard action](../../src/components/copy-svg-button/index.tsx).
- Reference: `shader-dsl/packages/agent-bridge/README.md` and `shader-dsl/apps/repl-web/src/components/agent-connection-dialog/index.tsx` document or implement pairing-link entry, status, and disconnect; `apps/repl-web/src/agent/tools.ts` shows revision-aware tools and image results. Reuse the connection approach, not the REPL's separate Apply step or its live-canvas capture.

## Requirements and invariants

- **R1 — Connect without setup.** Use the basic REPL pairing flow: open a pairing link or paste it in the Agent UI, show connection status and errors, and offer Disconnect. Pairing does not require selecting boards or showing an additional access message.
- **R2 — Read any board; write only with a grant.** The connected agent can read and export all boards, but cannot change an existing board without permission. A successful agent-created or agent-duplicated board starts editable. No board write may change any other board or shared workspace settings.
- **R3 — Control edit access live.** The active artboard's Properties shows **Agent can edit** while connected. Its value is per board and switching boards does not change it. Toggling it takes effect immediately, including on boards the agent created. Grants are transient, not saved with the document or included in undo.
- **R4 — Create independent variants.** The agent can create a blank board at a requested size or duplicate any board, including a read-only source. The new board has its own identity and editable artwork; the original is untouched. Creation and duplication do not take focus or change the user's active board or selection.
- **R5 — Inspect, preview, and export the artwork.** Reads use a committed snapshot and explicit targets for board content. SVG uses the editor's existing export semantics. PNG preview shows only the exported artwork and supports actual-size and magnified review.
- **R6 — Commit safely and undo normally.** Agent writes are atomic and use normal editor history and persistence. Reject unauthorized, stale, malformed, canceled-before-commit, or busy writes without changing artwork or adding history. The agent does not interrupt or finish the user's gesture.

## Behavior and contracts

### Connection and access

| Condition                                                                      | Read, preview, export, or use as a duplicate source | Edit existing artwork |
| ------------------------------------------------------------------------------ | --------------------------------------------------- | --------------------- |
| No connected agent                                                             | Not available through the bridge                    | No                    |
| Board has no grant for this connection                                         | Yes                                                 | No                    |
| Board was created by the agent or granted via Properties, and the toggle is on | Yes                                                 | Yes                   |
| Toggle was turned off, regardless of who created the board                     | Yes                                                 | No                    |

The bridge is available when the editor is ready. A disconnected or superseded connection cannot commit edits. The Properties toggle is not an offline setting. A fresh connection does not inherit grants from a previous one; neither a reload nor replacing the workspace may restore old grants. Undo and redo do not toggle permissions. A missing board is never an eligible target, and grants must not transfer to a different board or workspace.

### Tools

Names below are the proposed public tool names. IDs are opaque editor identities; names and the active board are never write targets.

| Tool                 | Input and result                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inspect_workspace`  | Without a board ID, return board IDs, names, sizes, active board ID, editability, and a committed revision. With a board ID, also return its editable path geometry and effective stroke settings.                                                                                                                                         |
| `create_artboard`    | Supply a name and square size (integer 8–256 px). Create a blank board in free space near the current boards. Return the new board ID and resulting revision.                                                                                                                                                                              |
| `duplicate_artboard` | Supply source board ID and expected revision, optionally a new name. Copy at the source size with the same appearance, independent IDs, and free-space placement near the source. Return the new board ID and resulting revision.                                                                                                          |
| `apply_edits`        | Supply board ID, expected revision, and a bounded ordered batch. Support adding lines, rectangles, ellipses, and paths with curves; replacing geometry or stroke styling on a path; and removing paths by ID. Use board-local coordinates and the editor's supported stroke options. Return the resulting revision and IDs for new shapes. |
| `capture_preview`    | Supply board ID and choose actual size or magnified. Return a PNG MCP image with board ID, revision, and pixel dimensions. Actual size is one output pixel per board unit; magnified is the default.                                                                                                                                       |
| `export_svg`         | Supply board ID. Return standalone SVG text with the board ID and revision. Export does not activate the board or touch the clipboard.                                                                                                                                                                                                     |

A preview or export uses the same source snapshot for both artwork and revision metadata. PNG is rasterized from the board SVG, not the editor UI. Workspace position, neighboring artwork, the grid, handles, and draft geometry are not visible. SVG retains the editor's existing handling of paths that extend past the board bounds.

### Commit and recovery

- Resolve explicit IDs strictly. An unknown board ID must not fall back to the active board; a path ID from another board is never valid as an edit target. Reject unsupported operations and invalid geometry or style before any part of a batch lands.
- Check edit grants, target existence, freshness, editor readiness, and cancellation at commit. Use an opaque committed revision that cannot become valid again just because Undo restores earlier artwork. Freshness must catch changes that affect the requested board's geometry or export, including inherited stroke settings. Reads and permission toggles do not create artwork revisions.
- Reject writes while a user gesture is in progress, including an unfinished Pen draft. Return a distinguishable reason for missing targets, lack of permission, stale revisions, invalid input, or a busy editor. Do not queue a write that could unexpectedly land after the user finishes. For stale revisions, reread before retrying; for a busy editor, let the person finish or cancel the gesture.
- Each successful creation, duplication, or batch that changes artwork is one undo entry. Grant a new board only if creation commits. Failed or no-op edits create no entry. If cancellation or disconnect occurs after commit, the edit remains committed and can be undone normally; if the result is lost, inspect before retrying.

## Ownership and boundaries

`app-mcp` owns pairing, transport, discovery, and tool result delivery. The icon editor owns the permission check, committed revision, gesture status, history, and output. The Properties toggle and tool calls must use the same session permission state. Do not expose the raw editor store, DOM actions, generic document mutations, or global undo as agent tools.

## Acceptance criteria

| ID  | Requirements   | Starting condition / action                                                                                                                                                                       | Expected outcome                                                                                                                                                                                                                                                                                        | Verification approach                    |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| AC1 | R1, R2         | Connect to a workspace with two existing boards, without choosing either board. Try reads and edits on both. Disconnect.                                                                          | The REPL-style flow exposes connection status and Disconnect without an access prompt. Both boards are readable and neither is writable. After disconnect, the session cannot mutate the workspace.                                                                                                     | Browser and MCP smoke test               |
| AC2 | R2, R3, R6     | Turn on the toggle for A, switch to B, and make an authorized edit to A. Turn A off before another write can commit. Undo the successful edit, then reconnect or reload.                          | B remains read-only. The pending write cannot commit after revocation. Undo changes artwork but not the toggle. The new connection starts with no grants.                                                                                                                                               | Adapter tests and browser                |
| AC3 | R2, R3, R4, R6 | With A active and a path selected, duplicate read-only B and create a blank 16 px board. Edit the two new boards and try editing B. Then revoke access on one new board and try editing it again. | The new boards are editable, have independent content, do not overlap at placement, and leave A's focus and selection alone. B is unchanged. Creation or duplication and later draw batches can each be undone separately. Turning off the toggle on an agent-created board blocks further edits to it. | Command/adapter tests and browser        |
| AC4 | R5             | Preview and export an inactive read-only board. Also preview the active board during an in-progress drag and request an actual-size preview.                                                      | SVG matches the board's normal export of committed artwork. PNG contains only that artwork and has the requested native dimensions. Result metadata identifies the board and committed revision. Selection, focus, and clipboard are unchanged.                                                         | Serializer/adapter tests and browser     |
| AC5 | R2, R6         | On an editable board, submit a valid batch, then a batch with a valid first action and invalid second action. Also try unknown board and cross-board path IDs.                                    | One Undo reverses the valid batch. Rejected batches perform no partial writes, add no history entry, and never affect another board or shared defaults. The successful committed artwork is saved through normal persistence.                                                                           | Adapter and persistence tests            |
| AC6 | R3, R6         | Read a revision, then change or undo artwork, or change an inherited stroke default, and submit with the old revision. Try fresh writes during a drag and an unfinished Pen draft.                | Stale and busy writes fail without changing committed artwork, adding history, or disturbing the gesture. A fresh authorized request succeeds once the editor is idle.                                                                                                                                  | Adapter tests and browser gesture checks |
| AC7 | R2, R6         | Cancel a creation or edit before commit. Separately, lose the connection immediately after a successful commit.                                                                                   | Cancellation before commit creates no board, grant, artwork change, or history entry. A committed edit survives connection loss and remains inspectable after reconnect and undoable in the editor.                                                                                                     | Adapter tests                            |

## Assumptions

- A same-size duplicate and explicit-size blank creation are enough for the first set of size variants. The agent can redraw or adjust geometry for other sizes. Validate with a representative 16/24/32 px exercise.
- The exact revision mechanism may conservatively invalidate reads after unrelated committed edits. Exact batch and preview bounds are implementation defaults; keep them compatible with the bridge's message limits and exercise a representative icon.
- Session grants intentionally reset on reload even if the transport resumes. No document migration is needed.

## Risks and open decisions

- Blocking: None.
- Non-blocking: Confirm that gesture detection covers both store transactions and tool-local drafts. Check permission revocation and disconnect at the final commit boundary, not just when a call starts.
- Non-blocking: Verify pairing in a real browser and agent client using the intended app origin. Loopback connectivity and image delivery cannot be established by adapter tests alone.

## Deferred work

SVG import, resize-on-duplicate, linked size variants, agent board-management actions beyond create and duplicate, and whole-workspace screenshots. Revisit when the draw–review–revise loop shows a concrete need.
