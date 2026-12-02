**In general:**

- Speak in plain language. Avoid jargon and unnecessarily technical or loaded descriptors.
- When asking questions, ask them one at a time.
- Always run `pnpm check`/`pnpm lint`/`pnpm format` before completing your work.

**When working in typescript:**

- Never manually edit lockfiles. Generate dependency and resolution changes with package-manager commands.
- When adding a package to a project, add it with an install command instead of manually editing `package.json` directly.
- Run check/format/lint commands when you’re done making a change. If they don't exist, suggest making them for the project you're in.
- Avoid explicit return types unless absolutely needed.
- Casting with `as any` should be a last resort. Always use real type safety. Lean on type inference instead of manually writing new types.
- Avoid running the `dev` command. If you really need to, ask first.

**When drawing icons:**

- Use the connected editor by default when asked to draw, show, or compare icons.
- If you can’t access the editor from this session, say so. Don’t silently fall back to local files.
- Create new artboards for variants unless the user asks to edit an existing one.
- When working with the pixel grid:
  - Use the pixel grid as a layout guide, not a snap constraint. Align the icon’s key landmarks first: centerlines, prominent horizontal and vertical runs, and the top, bottom, left, and right of simple shapes like circles.
  - Keep mirrored features aligned as a pair. Leave diagonal points and Bézier handles off-grid when rounding them would distort the shape.
  - Account for stroke width: for example, a 1 px horizontal stroke may need a half-pixel centerline so its visible edges land on whole pixels.
