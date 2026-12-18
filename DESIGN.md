---
version: alpha
name: LiftOff Industrial Grid
description: Precision technical design system by TNT Growth inspired by architectural blueprints and continuous hairline grids.
colors:
  primary: "#EC5327"
  on-primary: "#0A0A0A"
  secondary: "#45433E"
  on-secondary: "#FFFFFF"
  tertiary: "#B82B08"
  on-tertiary: "#FFFFFF"
  error: "#B91C1C"
  on-error: "#FFFFFF"
  light:
    surface: "#F7F6F3"
    surface-container: "#FFFFFF"
    surface-container-low: "#EFECE6"
    on-surface: "#101010"
    on-surface-muted: "#45433E"
    outline: "#DFDCD4"
    outline-strong: "#75716A"
    accent-text: "#B82B08"
  dark:
    surface: "#101010"
    surface-container: "#191919"
    surface-container-low: "#232323"
    on-surface: "#F4F3F0"
    on-surface-muted: "#B8B4AC"
    outline: "#2C2C2C"
    outline-strong: "#8C877E"
    accent-text: "#FF7A52"
typography:
  display-lg:
    fontFamily: IBM Plex Sans
    fontSize: 56px
    fontWeight: 300
    lineHeight: 1.06
    letterSpacing: -0.025em
  headline-lg:
    fontFamily: IBM Plex Sans
    fontSize: 32px
    fontWeight: 400
    lineHeight: 1.16
    letterSpacing: -0.02em
  headline-md:
    fontFamily: IBM Plex Sans
    fontSize: 20px
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: -0.01em
  body-lg:
    fontFamily: IBM Plex Sans
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.6
  body-md:
    fontFamily: IBM Plex Sans
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.55
  body-sm:
    fontFamily: IBM Plex Sans
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  code-md:
    fontFamily: Commit Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.55
  label-md:
    fontFamily: Commit Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.2
rounded:
  none: 0px
  sm: 2px
  md: 4px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 56px
  xxl: 96px
  gutter: 1px
  safe: 24px
  content-max: 1240px
motion:
  state-change:
    duration: 90ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 120ms
    delay: 0ms
    timingFunction: cubic-bezier(0.4, 0, 1, 1)
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    height: 44px
    padding: 12px
  button-secondary:
    backgroundColor: "{colors.light.surface-container}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    height: 44px
    padding: 12px
  input-field:
    backgroundColor: "{colors.light.surface-container}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    height: 44px
    padding: 12px
---

# LiftOff Design System

## Overview

LiftOff is open-source cloud agent infrastructure by TNT Growth. Its visual language pairs TNT Growth's warm stone-and-vermilion palette with E2B-inspired architectural grid restraint: light-weight display typography (`300`), crisp `1px` continuous structural hairlines instead of nested cards, and `Commit Mono` for commands, paths, and SQLite primitives.

Dial setting for `antislop`: `ENERGY 2 / RHYTHM 3 / MOTION 1`.

## Colors

The system uses warm stone neutrals for surfaces, deep carbon ink for text (exceeding 9:1 AAA contrast in both themes), and TNT Vermilion (`#EC5327`) strictly for primary actions and active states.

- **Primary (`#EC5327`):** TNT Vermilion paired with carbon ink (`#0A0A0A`, `5.50:1` AA) on primary action buttons.
- **Secondary (`#45433E`):** Warm graphite (`9.14:1` AAA on `#F7F6F3`) for secondary text.
- **Tertiary (`#B82B08`):** Darkened vermilion (`5.74:1` AA on `#F7F6F3`, `6.20:1` on `#FFFFFF`) when accent text sits on light backgrounds; `#FF7A52` (`7.39:1` AAA) on dark backgrounds.
- **Light Surface (`#F7F6F3` & `#FFFFFF`):** Default canvas and flush grid cells divided by `1px` `#DFDCD4` hairlines.
- **Dark Surface (`#101010` & `#191919`):** Optional user-toggled dark mode divided by `1px` `#2C2C2C` hairlines.

## Typography

**IBM Plex Sans** carries headlines and interface copy with engineered proportions; **Commit Mono** marks terminal commands, environment keys, file paths, and pricing figures.

- **Display & Section Headings:** Sentence-case IBM Plex Sans in Light (`300`) and Regular (`400`) weights with tight negative tracking (`-0.025em`), letting scale carry hierarchy instead of heavy all-caps shouting.
- **Body Copy:** IBM Plex Sans Regular (`400`) at `15px` to `17px` for dense operational tables and documentation.
- **Technical Monospace:** Commit Mono Regular (`400`) at `12px` to `13px` for CLI snippets, SQLite table names, and runtime paths.

## Layout

Pages use a full-bleed `1px` hairline structural grid capped at `1240px` (`spacing.content-max`). Instead of placing bordered cards inside bordered containers, adjacent cells share a single `1px` border (`gap: 1px` over an `outline`-colored frame). Let the grid geometry do the explaining without filler intro paragraphs or eyebrow badges.

## Elevation & Depth

Surfaces are flat and architectural. Hierarchy comes from tonal steps (`#F7F6F3` canvas vs. `#FFFFFF` active cell in light mode; `#101010` vs. `#191919` in dark mode) and `1px` hairlines. Drop shadows, frosted glass (`backdrop-filter`), and colored glows are not used.

## Shapes

Corners stay crisp (`0px` on structural grid cells, `2px` on buttons and inputs, `4px` on standalone code blocks). Pill-shaped capsules (`9999px`) and colored top/left card stripes are not used.

## Motion & Micro-interaction

Motion is restricted to immediate `90ms` hover/focus state shifts (`MOTION 1`). Nothing pulses, floats, or loops continuously, and `@media (prefers-reduced-motion: reduce)` disables transitions.

## Voice & Content Strategy

- **Tone of voice:** Direct, factual, and terse. Avoid unnecessary secondary labels, eyebrow badges, and explanatory fluff when a table, command, or diagram already communicates the point.
- **Capitalization:** Sentence case across all headings, navigation links, buttons, and form labels.
- **Punctuation:** Never use em-dashes; use periods, commas, colons, or parentheses.
- **Honesty:** Never invent testimonials, company logos, user counts, or performance claims. Every metric must come from real code behavior or published cloud provider pricing.
- **Button and action labels:** Concrete verb phrases (`Copy prompt`, `Save settings`, `Run practice test`, `Read docs`).
- **Empty, loading, and error states:** State what is empty or failed in one plain sentence and give the immediate action that resolves it.

## Components

- **Grid Cell:** Flush container (`0px` radius) separated from neighbors by a shared `1px` hairline (`outline`), with `24px` to `32px` internal padding.
- **Buttons:** `44px` minimum height, `2px` radius, `cursor: pointer`. Primary uses `{colors.primary}` with `{colors.on-primary}` text; secondary uses `{colors.light.surface-container}` with `1px solid {colors.light.outline-strong}`.
- **Inputs & Selects:** `44px` minimum height, `2px` radius, `1px solid {colors.light.outline-strong}` (`>= 4.3:1` boundary contrast), paired with an explicit visible `<label for>`.

## Do's and Don'ts

- Do let layout structure, tables, and live controls speak for themselves without redundant eyebrow labels or multi-sentence preambles.
- Don't add colored top or left accent stripes to cards (`border-top` / `border-left` stripes).
- Do keep hero headlines left-aligned in a single typeface, weight, and color.
- Don't invent customer logos, testimonials, or unverified statistics.
- Do verify that every SVG text node clears box edges and sibling elements with zero overlap across system fallback fonts.
