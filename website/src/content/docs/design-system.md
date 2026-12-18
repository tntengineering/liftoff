---
title: Design system
description: LiftOff Industrial Grid design system specification (Google Labs DESIGN.md format) with IBM Plex Sans, Commit Mono, and WCAG AAA/AA tokens.
---

LiftOff follows the [Google Labs `DESIGN.md`](https://github.com/google-labs-code/design.md) specification (`DESIGN.md` at the repository root), pairing TNT Growth's warm stone and vermilion palette with E2B-inspired continuous `1px` hairline structural grids.

## Core tokens

| Token | Light mode | Dark mode | Contrast & role |
|---|---|---|---|
| `surface` | `#F7F6F3` | `#101010` | Primary page ground |
| `surface-container` | `#FFFFFF` | `#191919` | Active grid cells and panels |
| `surface-container-low` | `#EFECE6` | `#232323` | Inline code, table headers, subtle strips |
| `on-surface` | `#101010` | `#F4F3F0` | Primary text (`17.61:1` light / `17.15:1` dark, AAA) |
| `on-surface-muted` | `#45433E` | `#B8B4AC` | Secondary text (`9.14:1` light / `9.21:1` dark, AAA) |
| `primary` / `on-primary` | `#EC5327` / `#0A0A0A` | `#EC5327` / `#0A0A0A` | Primary action fill (`5.50:1` AA) |
| `accent-text` | `#B82B08` | `#FF7A52` | Inline accent links & technical tags (`>= 5.74:1` AA/AAA) |
| `outline` | `#DFDCD4` | `#2C2C2C` | Continuous `1px` structural grid hairlines |
| `outline-strong` | `#75716A` | `#8C877E` | Input and secondary button borders (`>= 4.3:1`) |

## Typography

- **Headings & body (`IBM Plex Sans`):** Light (`300`) and Regular (`400`) sentence-case headings with tight negative tracking (`-0.025em`), letting scale and hairline structure explain hierarchy without secondary eyebrow labels or all-caps shouting.
- **Technical primitives (`Commit Mono`):** Commands, file paths, SQLite tables, environment keys, and published host pricing.

## Structural rules

1. **Continuous `1px` hairlines:** Cells share a single `1px` border (`gap: 1px` on an `outline` frame) with `0px` cell radius and `2px` interactive control radius.
2. **Zero ornamental chrome:** No CSS background gradients, no frosted glass (`backdrop-filter`), no colored glows, and no thicker colored top/left card stripes.
3. **Layout restraint:** Omit redundant secondary labels, numbered step badges, and multi-sentence preambles when a table, diagram, or control already communicates the point.
4. **Strict factual integrity:** Never fabricate testimonials, logos, user counts, or statistics.
