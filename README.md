# Icon Editor

A browser-based editor for stroke-style SVG icons on a small artboard (typically 24×24). Designers draw with Line, Rectangle, Ellipse and Pen tools, refine with Node edit, and copy clean SVG out.

The project is in early development. For the purpose, scope and plan, see [`.plans/mvp/overview.md`](.plans/mvp/overview.md). The `.plans/` directory is local and gitignored.

## Stack

React 19, TypeScript, Vite, Vitest and oxlint, managed with pnpm.

## Layout

- `src/core/`: framework-agnostic editor logic (document model, commands, geometry, serializer). Type-checked without the DOM library (`tsconfig.core.json`).
- `src/platform/`: browser adapters (IDs, dev tools; storage and clipboard later).
- `src/hooks/`: shared React hooks (store access, viewport input).
- `src/components/`: React components, one folder per component.
- `src/main.tsx`: app entry point. `src/index.css`: global reset only.

## Code conventions

- **Layout:** logic lives in `src/core`; React code lives in `src/components` and `src/hooks`; browser adapters live in `src/platform`.
- **Components:** each component is a folder `src/components/<kebab-name>/` containing `index.tsx` (a default-exported function component) and `styles.module.css` (CSS Modules, imported as `s`). Do not use inline style objects.
- **Structure:** component folders are flat by default. A sub-component used only by one parent lives in a subfolder of that parent, e.g. `src/components/toolbar/tool-button/`.
- **Core boundary:** `src/core` never imports React, the DOM, `components`, `hooks` or `platform`. `pnpm lint` enforces this.
- **Tests:** Vitest runs only in `node` and only covers pure core logic (`src/**/*.test.ts`). UI is verified manually in the browser.

## Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the Vite dev server |
| `pnpm build` | Typecheck, then build the production bundle |
| `pnpm preview` | Serve the production build locally |
| `pnpm typecheck` | Run `tsc -b` across the app, core and node configs |
| `pnpm lint` | Run oxlint, including the core import boundary |
| `pnpm format` | Format source files and root project files with Oxfmt |
| `pnpm format:check` | Check the same files without rewriting them |
| `pnpm test` | Run the Vitest suite once |

Install dependencies with `pnpm install`.

## Development

In dev builds, `window.iconEditor` exposes `doc()`, `svg()`, `loadFixture()` and `store` for the browser console. It is not installed in production builds.
Select an artboard by its label to copy, cut, or duplicate the whole board with `Cmd/Ctrl+C`, `Cmd/Ctrl+X`, or `Cmd/Ctrl+D`. `Delete` or `Backspace` (with or without Shift) removes the selected board without changing the clipboard. The last board cannot be removed. Merely activating a board does not select it. `Cmd/Ctrl+V` follows the editor clipboard: a board pastes beside the active board and becomes selected, while artwork pastes into the active board using the usual shape or point rules. Copying or cutting with no selection leaves the clipboard unchanged, as does trying to cut the last board. These shortcuts do not change SVG export to the system clipboard.

In shape selection mode, `Cmd/Ctrl+E` combines selected paths with matching stroke styles into one editable shape. The original contours stay separate; this does not weld endpoints or merge outlines.

Zoom shortcuts: `0` fits the active artboard, `1` shows 100%, `-` zooms out, and `=` or `+` zooms in. These keys work on their own or with Command or Ctrl. Pinch or Ctrl/Cmd+wheel zooms around the pointer on the canvas, or around the canvas center over editor panels and dropdowns. Plain wheel scroll pans only over the canvas; Space-drag and middle-drag also pan. `G` toggles the grid.

## Pair a local agent

Build and serve the editor with `pnpm build` and
`pnpm preview --host 127.0.0.1 --port 4173 --strictPort`. Open
`http://127.0.0.1:4173/` in your browser.

Configure your MCP client to run this stdio helper using Node 24 or newer.
It uses the installed `app-mcp` **0.0.2** CLI, matching the browser build:

```sh
node /absolute/path/to/icon-editor-web/node_modules/app-mcp/dist/bin.mjs \
  --allowed-origin http://127.0.0.1:4173 \
  --site-url http://127.0.0.1:4173/
```

Use the exact browser origin (scheme, host and port; no trailing slash) for
`--allowed-origin` and the full editor URL for `--site-url`. No hosted settings
need to change. In the MCP client, call `bridge_get_connection_info` for a fresh
pairing link. Open it in the browser or paste it into **Agent → Pairing link**.
Allow loopback access if the browser prompts for it.

Once connected, refresh tool discovery in the client if needed. The catalog
includes `inspect_workspace`, `create_artboard`, `duplicate_artboard`,
`apply_edits`, `export_svg`, and `capture_preview`. Existing boards start
read-only. To allow edits to the active board, check **Agent can edit** in
Properties. Agent-created boards start editable. Grants reset on disconnect,
reconnect, reload, or workspace replacement. Use **Agent → Disconnect** to
end the connection.

### Document library storage

The document library uses local browser storage. Keep one editor tab open when
managing documents: tabs do not coordinate their workspaces or autosaves. A
second tab can change the startup document or save a document after another tab
deletes it. Deleting the active workspace updates the stored document and startup
pointer together, and checks the proposed destination again before committing.
