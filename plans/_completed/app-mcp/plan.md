# Agent Bridge Implementation Plan

## Governing source

- [Agent Bridge specification](spec.md)
- Testing direction: keep new automated coverage focused on data integrity and permissions; use owner-assisted browser testing for pairing, UI, gestures, and image review.

This plan is an execution contract. Task checkboxes record work performed, not approval, acceptance, or release.

## Execution constraints

- Work from the `icon-editor-web` root. `../shader-dsl` is a reference, not a runtime dependency or a repository to modify. Preserve unrelated work.
- Keep step IDs, scope, expected files, verification, gates, and acceptance mappings fixed during routine execution; only check task boxes in this file. Escalate material conflicts before proceeding. Record explicitly approved changes and their rationale in `evidence/changes.md`.
- Record each step's concise result or blocker in its linked evidence note, and phase exits in the designated notes. Only check a verification task after its checks and gate pass. Skipped, blocked, failed, or waived checks stay unchecked; keep approvals in supervised workflow state when applicable.
- Use the existing Node Vitest setup. Add focused tests to one agent adapter suite and extend the existing Pen suite only for the new busy signal. No browser automation framework, fake MCP server, or visual snapshots.
- `pnpm format`, `pnpm check`, and `pnpm lint` passed during spec authoring, not on an implementation. No test-suite or runtime baseline was established then. Record results at execution time and distinguish pre-existing failures from regressions.
- Local live acceptance requires an approved running editor URL, a supported browser, an MCP-capable client with Node 24+ for the helper, and the user's participation. Ask before starting `pnpm dev` or changing local client config. No deploy, publish, or hosted configuration change is part of this plan.

## Phase overview and delivery boundary

| Phase | Outcome                                                                           | Dependencies                            | Exit gate                                                                  |
| ----- | --------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------- |
| 1     | The editor can apply authorized, revision-checked writes through normal commands. | Existing editor store and command layer | Focused safety/command tests and typecheck                                 |
| 2     | A real agent can connect, draw, review, and export through the browser UI.        | Phase 1 exit                            | Build and existing regression suite; owner-assisted browser/MCP acceptance |

Delivery boundary: one feature-complete PR. Steps are review increments, not separate releases. There is no saved-data migration. Ship the live tool catalog, connection teardown, and permission UI together.

## Phase 1 — Editor-side permissions and writes

Outcome: The agent adapter can inspect a committed snapshot and safely create boards or modify one authorized board at a time.

Depends on: Existing editor store, history, and drawing tools.

Review boundary: Store and command adapters only; no live bridge or rendered connection UI.

### Step 1.1 — Track committed state, grants, and editor readiness

Requirements / acceptance: R2, R3, R5, R6; AC2/AC6/AC7 (guard primitives; real writes in 1.2, rendered controls and gestures in 2.3), AC4 (snapshot primitive; read tools in 2.1).

Depends on: None.

Review boundary: Add a session controller and reliable busy signals without changing human editing behavior.

Expected files:

- `src/agent/controller.ts`, `src/agent/controller.test.ts` — new controller and focused adapter suite.
- `src/core/store.ts`, `src/core/commands.ts` — identify workspace replacement separately from ordinary commits; expose editor readiness signals without changing autosave.
- `src/hooks/use-tool-input.ts`, `src/core/tools/penTool.ts`, `src/components/canvas/artboard-labels.tsx` — expose in-progress input and Pen draft state, including pre-transaction gestures. `src/core/tools/penTool.test.ts` — pin down the draft signal.

Tasks:

- [x] Seed the controller from the loaded store, subscribe to committed changes, and expose a committed snapshot with a monotonic opaque revision. Undo, redo, and replacement invalidate the revision; selection, board switching, draft previews, and grant changes do not. A workspace-wide revision is sufficient.
- [x] Track board grants against the active bridge session and workspace lifetime. Explicit replacement clears grants even if the document ID is unchanged. Disconnect, superseding, and reload reset grants. History never stores or rewrites grants; absent boards are ineligible, and a different board must never inherit a grant.
- [x] Wire the busy query to open transactions and live input lifecycles, not overlay visibility. Include artwork pointer gestures before transaction start (including artboard labels) and unfinished Pen drafts between presses. Pure viewport pan/zoom is out of scope. Release the busy signal through the existing completion, cancel, and tool-switch paths without changing what those paths do.
- [x] Add focused guard and snapshot cases, including stale session or canceled request, same-ID replacement with grants, and a Pen draft that remains busy without an open transaction.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm exec vitest run src/agent/controller.test.ts src/core/history.test.ts src/core/tools/penTool.test.ts` (the controller suite is added here). The tests show committed reads exclude transient geometry, grants reset at the correct boundaries, and the Pen draft signal survives the end of a press until the draft finishes or is canceled. `pnpm check` must pass.
- Manual: Rendered gesture checks are owned by 2.3; the implementation must not depend on them for the controller's deterministic guard tests.

Completion gate: The new controller denies a revoked, stale-session, canceled, or busy write at its final guard, and existing history and Pen tests still pass.

Evidence location: [evidence/step-1.1.md](evidence/step-1.1.md).

### Step 1.2 — Apply validated edits and create independent boards

Requirements / acceptance: R2, R4, R6; AC2 (revocation before commit), AC3 (core creation/duplication and undo), AC5 (atomicity and target isolation), AC6 (stale/busy writes), AC7 (cancellation and connection loss). Browser and persisted reload portions are owned by 2.3.

Depends on: 1.1.

Review boundary: One committed operation per call; no changes to human board commands or persistence format.

Expected files:

- `src/agent/edits.ts`, `src/agent/controller.ts`, `src/agent/controller.test.ts` — bounded edit inputs, board operations, final guard, and write cases.
- `src/core/commands/artboards.ts` — share placement and cloning without forcing activation; keep the existing human wrappers and defaults.
- `package.json`, `pnpm-lock.yaml` — add `zod` via pnpm for strict boundary schemas, aligned with the bridge's Zod 4 requirement.

Tasks:

- [x] Define bounded schemas for new board names and 8–256 integer dimensions, and for board-local line, rectangle, ellipse, and curved-path commands. Include path replacement, stroke edits, and removal. Reject non-finite geometry, unsupported options, oversized batches, and path IDs outside the target board.
- [x] Reuse single-board insertion and cloning, supplying the final size before placement. Keep the human commands' focus behavior, but agent creation and duplication preserve the current active board and selection. Allow any board as a duplicate source and grant only the successfully created ID.
- [x] Validate the entire ordered batch, resolve IDs strictly, and recheck session, grant, revision, cancellation, and busy status at the final synchronous dispatch boundary. Commit through one ordinary editor command, with no history entry for a rejection or no-op.
- [x] Extend the adapter suite with a small set of write cases: independent variants and undo, a rejected partial batch and cross-board/unknown IDs, stale after undo or a shared stroke change, revoked/canceled before commit, and disconnect after a successful commit. Reuse a real editor store; no IPC test harness.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm exec vitest run src/agent/controller.test.ts src/core/commands/artboards.test.ts src/core/persistence.test.ts` must show one undo entry per changed operation; no other board, default style, or history changes on rejection; and that only committed creations receive grants. After a successful commit, clear the session, inspect from a fresh session, and verify the change is still present and undoable. Existing human Add/Duplicate and persistence behavior still passes. `pnpm check` must pass.
- Manual: Live toggle behavior, placement, focus, and saved reload are covered by 2.3.

Completion gate: A valid write and its undo both use the real command layer; malformed, stale, unauthorized, busy, and canceled requests cannot partially commit.

Evidence location: [evidence/step-1.2.md](evidence/step-1.2.md).

Phase exit gate: After 1.2, run `pnpm exec vitest run src/agent/controller.test.ts src/core/history.test.ts src/core/commands/artboards.test.ts src/core/tools/penTool.test.ts` and `pnpm check`. All must pass with the controller using the real store and the existing human command behavior intact. Record in [evidence/step-1.2.md](evidence/step-1.2.md) before enabling the live tools.

## Phase 2 — Tools, connection, and live acceptance

Outcome: Connect an agent without a board picker, review any artboard, create or edit allowed boards, and verify the full workflow with the user.

Depends on: Phase 1 exit.

Review boundary: Tool catalog, board output, and connection/permission UI. No additional artifact, automation, or deployment service.

### Step 2.1 — Define the tool catalog and committed board output

Requirements / acceptance: R2, R4, R5, R6; AC4 (committed export and metadata; actual image delivery and UI parity in 2.3), AC1/AC3 (catalog surface; actual calls in 2.3).

Depends on: Phase 1 exit.

Review boundary: Bind six named tools to the controller; add browser image rendering without touching the editor canvas or UI.

Expected files:

- `package.json`, `pnpm-lock.yaml` — add the published `app-mcp` version via pnpm.
- `src/agent/tools.ts`, `src/agent/preview.ts`, `src/agent/controller.test.ts` — new catalog and PNG helper; focused committed-output assertion.

Tasks:

- [x] Confirm the published `app-mcp` release exposes the browser/Zustand/Zod and image-result APIs needed here. The local reference is `0.0.2-beta.7`, not proof of what is published. Install the chosen version through pnpm and use its matching CLI for acceptance; if no suitable published version exists, stop for a dependency decision rather than add a sibling-repo dependency.
- [x] Register `inspect_workspace`, `create_artboard`, `duplicate_artboard`, `apply_edits`, `export_svg`, and `capture_preview` with the app bridge schemas. Return useful IDs, revisions, and distinct failure reasons without exposing generic mutations or undo.
- [x] Use strict board lookup and committed snapshots for reads. Pass the selected board's committed content to `serializeSvg`; use the resulting SVG to render a bounded native or magnified PNG with bridge image output and matching snapshot metadata. Respect cancellation and release temporary browser resources.
- [x] Add one adapter-level read check for explicit targeting, snapshot metadata, and parity with the serializer during a draft; use the existing serializer suite rather than duplicate its own coverage.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm exec vitest run src/agent/controller.test.ts src/core/serialize/index.test.ts` and `pnpm check`. The read result must match the requested board's committed SVG and revision; an invalid ID cannot fall through to the active board. The Node test does not claim to render or deliver a PNG.
- Manual: PNG rendering and the real catalog are verified in 2.3.

Completion gate: The catalog compiles from published package entry points and the focused adapter/serializer checks pass; the editor UI is not yet required for these checks.

Evidence location: [evidence/step-2.1.md](evidence/step-2.1.md).

### Step 2.2 — Wire REPL-style pairing and the per-board toggle

Requirements / acceptance: R1, R2, R3; AC1/AC2 (browser wiring; live acceptance in 2.3).

Depends on: 2.1.

Review boundary: Add only the Agent entry/status/dialog and the connected-only board toggle. No board picker or additional access message.

Expected files:

- `src/agent/connection.ts`, `src/main.tsx`, `src/components/app/index.tsx` — early link intake, bridge lifecycle, and editor-ready controller/catalog registration.
- `src/components/agent-connection-dialog/index.tsx`, `src/components/agent-connection-dialog/styles.module.css`, `src/components/toolbar/index.tsx`, `src/components/toolbar/styles.module.css` — REPL-style entry, statuses, pairing-link entry, errors, and disconnect.
- `src/components/properties-panel/document-section/index.tsx` and its `styles.module.css` — **Agent can edit** in the active artboard section.
- `README.md` — local pairing setup and tool discovery, including matching CLI build and exact origin.

Tasks:

- [x] Consume and scrub the launch fragment before normal UI exposure; register the catalog only when ready. Handle React StrictMode activation/cleanup, refresh or resume without resurrecting grants, and teardown without stale handlers that can still commit writes.
- [x] Add the basic REPL Agent UI to the toolbar and wire the active board's toggle directly to the controller's grant state. Changing active boards only changes the displayed value. Keep the normal New Document and artboard actions unchanged.
- [x] Document local setup using the chosen package's helper. Neither setup nor the browser UI should require changing hosted config.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: `pnpm build` must typecheck and bundle the actual browser integration. No React test harness is added.
- Manual: Use the built app on an approved local URL (`pnpm preview` after `pnpm build` is sufficient). Open the Agent dialog without a helper, check the idle state, submit a missing or invalid pairing link and see its error, then close it and confirm the ordinary editor works and no offline toggle is offered. The paired path is checked in 2.3.

Completion gate: The packaged browser app loads and shows the intended disconnected UI; no change to the document is required to open or close the connection dialog.

Evidence location: [evidence/step-2.2.md](evidence/step-2.2.md).

### Step 2.3 — Walk through the MVP with the owner

Requirements / acceptance: R1–R6; AC1–AC6 (live portions), AC7 (deterministic proof from 1.2; no timing-dependent manual cancellation exercise).

Depends on: 2.2, approved local browser/client setup, and owner availability.

Review boundary: Acceptance only. If there is a defect, record the failure and fix it within its owning step's existing scope or escalate a contract conflict; do not narrow the acceptance gate.

Expected files:

- `plans/app-mcp/evidence/step-2.3.md` — concise local acceptance and phase gate evidence; no application file changes expected.

Tasks:

- [x] Run the pairing and read/write permission walk-through below with the owner, including fresh pairing and disconnect/reconnect.
- [x] Run the draw–review–revise walk-through on a disposable workspace; check undo, persistence, and drag/Pen interference without automating clicks or captures.
- [x] Satisfy the verification and completion gate below, and record concise evidence.

Verification:

- Automated: Run the phase exit gate once for broad regression coverage; no new suite.
- Manual setup: Use a local served build and a disposable browser profile or workspace; create two existing boards with visible artwork. Run the matching helper over MCP stdio with `--allowed-origin <actual-origin>` and `--site-url <actual-editor-url>`, using Node 24+. Request a fresh pairing link via `bridge_get_connection_info`. A client registration change requires approval; if CSP is enforced, verify effective `connect-src` permits the helper's loopback WebSocket before diagnosing app behavior.
- Pair and grant: Open a fresh link, then in a fresh pairing attempt use the dialog's paste flow. Discover the tool catalog and read both boards. Both must reject writes with no board picker; grant A in Properties, switch to B, and confirm A stays editable while B stays read-only. Revoke A and confirm a fresh write is denied; undo A's prior edit and verify the toggle stays off. Grant a board anew before checking that disconnect/reconnect, reload, and New workspace replacement each clear grants.
- Draw and review: With A active and a path selected, duplicate B and make a blank 16 px board plus another target size as needed to review a 16/24/32 px example. Confirm the new boards are editable, separate, and don't steal selection or focus; draw and revise them and revoke one copy's access. Preview an inactive read-only board at native and magnified sizes, compare its SVG with the normal copy after selecting it, and confirm the original did not change. Check one-step Undo and reload persistence for committed edits.
- Interleave: Preview the active board during a drag and verify the committed artwork is returned. Try a write with a fresh revision during a drag and during an unfinished Pen draft between presses; each must reject without interrupting the gesture, with a later fresh request succeeding once idle. Try an old revision after a manual edit and confirm it is rejected. Disconnect and verify the former session cannot write.

Completion gate: The owner-assisted local walk-through shows an actual paired agent creating, reviewing, and revising variants while the original and ungranted boards remain protected. A missing live prerequisite is a blocker for acceptance, not a substitute pass from mocks or the build.

Evidence location: [evidence/step-2.3.md](evidence/step-2.3.md).

Phase exit gate: After the walk-through, run `pnpm format`, `pnpm check`, `pnpm lint`, `pnpm test`, and `pnpm build` from the root. Expect all to pass; any formatting change must stay within the feature scope. Both the local live acceptance and the regression/build gate are required. Record in [evidence/step-2.3.md](evidence/step-2.3.md) before requesting signoff.

## Final acceptance

| Spec acceptance ID | Owning step / gate | Verification and expected result                                                                                                | Evidence location                                                                     |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| AC1                | 2.3                | Real pairing, tool discovery, read-only start, disconnect.                                                                      | [2.3](evidence/step-2.3.md)                                                           |
| AC2                | 1.2 + 2.3          | Final guard rejects revoked access; the live toggle is per-board and reset across sessions, independent of history.             | [1.2](evidence/step-1.2.md), [2.3](evidence/step-2.3.md)                              |
| AC3                | 1.2 + 2.3          | Independent editable variants, no focus theft, original unchanged, and revocable access on the copies.                          | [1.2](evidence/step-1.2.md), [2.3](evidence/step-2.3.md)                              |
| AC4                | 2.1 + 2.3          | Committed, target-specific SVG and revision; real PNG at native and magnified sizes without editor overlays or UI side effects. | [2.1](evidence/step-2.1.md), [2.3](evidence/step-2.3.md)                              |
| AC5                | 1.2 + 2.3          | Atomic target-safe edits and one undo entry; committed edits survive normal reload.                                             | [1.2](evidence/step-1.2.md), [2.3](evidence/step-2.3.md)                              |
| AC6                | 1.1 + 1.2 + 2.3    | Draft-aware busy signal and revision invalidation; actual drag and Pen interactions remain undisturbed.                         | [1.1](evidence/step-1.1.md), [1.2](evidence/step-1.2.md), [2.3](evidence/step-2.3.md) |
| AC7                | 1.2                | Canceled-before-commit operations leave nothing behind; a committed edit remains after session loss and is undoable.            | [1.2](evidence/step-1.2.md)                                                           |

## Rollback and recovery

Disconnect to stop new tool calls. If a result is lost after a possible commit, inspect again before retrying; use normal Undo for a committed change. To remove the feature, revert the feature PR as a unit, including dependency and entry-point changes. Previously saved boards and artwork remain valid native documents; transient grants do not need cleanup in saved data.

## Planned deferred checks

- Hosted-origin pairing and managed-browser permissions are outside this local acceptance gate. Verify the actual served origin and applicable headers if hosted rollout is authorized separately.
- No automated UI or visual regression suite in this scope. Its absence does not waive the owner-assisted local acceptance.
