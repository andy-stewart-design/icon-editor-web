# Live Rounded Corners Overview

## Purpose and intended change

Corner rounding should be available after drawing, not just when a rectangle is created. Select a corner with the Node tool, set its **Corner radius** in the sidebar or adjust it on the canvas, and come back later to change it. Set the radius to zero to restore the original corner.

## Mental model

The original node and its Bézier handles stay editable. The rounded arc is what the app draws and exports, not a new set of editable nodes. When a corner runs out of room, the visible arc gets smaller without losing the requested radius. Stretching a shape in just one direction keeps live corners circular and editable.

## Scope and non-goals

- The first PR covers corners where two straight segments meet and gives new rectangles the same controls.
- The second PR extends those controls to corners that touch curves. In both PRs, Straight and Free nodes can qualify; Smooth and Symmetric nodes do not.
- Existing curves aren't converted into live corners, and generated arcs aren't independently editable.

## Related documents

- Specification: [spec.md](spec.md)
