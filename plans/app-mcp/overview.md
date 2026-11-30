# Agent Bridge Overview

## Purpose and intended change

Connect a coding agent to the icon editor so it can draw icons, compare alternatives, review them at their intended size, and export SVG. The editor remains the place where you see changes and undo them.

## How it is used

Connect through the same basic Agent UI as the shader REPL, then ask: “Use this icon as a reference and make two alternatives on new boards. Show both at actual size.” The agent can work on the copies without touching the original. When you pick an option, switch **Agent can edit** off in that board's Properties if you want to stop further agent edits.

## Mental model

The agent can see every artboard but can edit only boards you allow. Existing boards start read-only; boards the agent creates start editable. The toggle controls that board for the current connection, independently of which board you have open.

## Scope and non-goals

- In scope: Pairing, artboard review and export, creating and duplicating boards, and undoable vector edits.
- Out of scope: SVG import, workspace-wide edits, and automatic or linked size variants.

## Related documents

- Specification: [spec.md](spec.md)
