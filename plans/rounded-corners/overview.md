# Live Rounded Corners Overview

## Purpose and intended change

Corner rounding should be available after drawing, not just when a rectangle is created. Set a **Default corner radius** in the Shape sidebar to round all eligible corners. Use the Node sidebar to override an individual corner. A node radius of zero keeps that corner sharp; Reset in the Node sidebar restores inheritance. Entering zero in the Shape sidebar clears the default without changing node overrides.

## Mental model

The original node and its Bézier handles stay editable. The rounded arc is what the app draws and exports, not a new set of editable nodes. When a corner runs out of room, the visible arc gets smaller without losing the requested radius. Stretching a shape in just one direction keeps live corners circular and editable.

## Scope and non-goals

- The first PR covers corners where two straight segments meet and gives new rectangles the same controls.
- The second PR extends those controls to corners that touch curves. In both PRs, Straight and Free nodes can qualify; Smooth and Symmetric nodes do not.
- On-canvas radius dragging was tried and reverted. The user approved opening the sidebar-only first PR; a drag handle is outside both PRs and needs a separate design decision.
- Existing curves aren't converted into live corners, and generated arcs aren't independently editable.

## Related documents

- Specification: [spec.md](spec.md)
