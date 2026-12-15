---
name: l2-visual-fidelity
description: "Use for a reference-driven visual change or responsive regression. Skip nonvisual work. Requires a comparable reference and real browser for a pass."
---

# L2 Visual Fidelity

1. Pick the closest production page or approved image. Record the reference, browser, viewport, scale, font readiness, theme and data state. Match them on the candidate. Use synthetic records for sensitive screens.
2. Capture the same interaction at a representative desktop and narrow width. Include one boundary near a wrap, focus, or empty state. Freeze known animation and clocks only when appropriate. Preserve original evidence and name any masks.
3. Compare landmark rectangles, spacing, active indicators and text wraps. Inspect aligned captures side by side and overlay them where scale matches. Quantify the largest displacement, unexpected overflow and affected regions. Use the project's agreed tolerances. Inspect differences even when the pixel count passes.
4. Replay keyboard and pointer behavior. Verify that important content remains reachable at narrow widths and zoom. Fix the owning component, repeat both captures and retain the before and after evidence. Never approve by silently replacing the baseline. Report any unmatched states, device limits and intentional differences.
