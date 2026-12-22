---
title: Design system
description: LiftOff Design System specification (Google Labs DESIGN.md format) with IBM Plex Sans, Commit Mono, and WCAG AAA/AA tokens.
---

LiftOff follows the [Google Labs `DESIGN.md`](https://github.com/google-labs-code/design.md) specification (`DESIGN.md` at the repository root). It pairs neutral drafting-paper surfaces and Interface Orange (`#E32A01` with `#FFFFFF` text) with continuous `1px` hairline structural grids and GPU-composited transitions.

## Core tokens

| Token | Light mode | Dark mode | Contrast & role |
|---|---|---|---|
| `surface` | `#F8F8F6` | `#0E0E0E` | Primary page ground |
| `surface-container` | `#FFFFFF` | `#161616` | Active grid cells and panels |
| `surface-container-low` | `#EFEFEC` | `#202020` | Inline code, table headers, subtle strips |
| `on-surface` | `#111110` | `#F5F5F3` | Primary text (`17.77:1` light / `17.68:1` dark, AAA) |
| `on-surface-muted` | `#444440` | `#B8B8B2` | Secondary text (`9.20:1` light / `9.69:1` dark, AAA) |
| `primary` / `on-primary` | `#E32A01` / `#FFFFFF` | `#E32A01` / `#FFFFFF` | Primary action fill (`4.57:1` AA; hover `#BF2400` at `6.02:1`) |
| `accent-text` | `#C22500` | `#FF784F` | Inline accent links & technical tags (`>= 5.55:1` AA/AAA) |
| `outline` | `#E2E1DC` | `#282828` | Continuous `1px` structural grid hairlines |
| `outline-strong` | `#73726D` | `#8A8A84` | Input and secondary button borders (`>= 4.4:1`) |

## Typography

**IBM Plex Sans** sets headings and body copy, using light (`300`) sentence-case headings with tight negative tracking (`-0.028em` to `-0.022em`) so scale and hairline structure establish hierarchy without secondary eyebrow labels or all-caps emphasis. **Commit Mono** sets commands, file paths, SQLite tables, environment keys, and published host pricing.

## Structural rules

1. Cells share a continuous `1px` border (`gap: 1px` on an `outline` frame) with `0px` cell radius and `2px` interactive control radius.
2. Surfaces omit CSS background gradients, frosted glass (`backdrop-filter`), colored glows, and colored top or left card stripes.
3. Pages omit redundant secondary labels, numbered step badges, and multi-sentence preambles when a table, diagram, or control already communicates the point.
4. Copy and examples never fabricate testimonials, logos, user counts, or statistics.
