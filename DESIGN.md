---
version: alpha
name: LiftOff Design System
description: Architectural hairline-grid design system for LiftOff autonomous cloud agent infrastructure.
colors:
  primary: "#E32A01"
  on-primary: "#FFFFFF"
  secondary: "#444440"
  on-secondary: "#FFFFFF"
  tertiary: "#C22500"
  on-tertiary: "#FFFFFF"
  error: "#B91C1C"
  on-error: "#FFFFFF"
  light:
    surface: "#F8F8F6"
    surface-container: "#FFFFFF"
    surface-container-low: "#EFEFEC"
    on-surface: "#111110"
    on-surface-muted: "#444440"
    outline: "#E2E1DC"
    outline-strong: "#73726D"
    accent-text: "#C22500"
  dark:
    surface: "#0E0E0E"
    surface-container: "#161616"
    surface-container-low: "#202020"
    on-surface: "#F5F5F3"
    on-surface-muted: "#B8B8B2"
    outline: "#282828"
    outline-strong: "#8A8A84"
    accent-text: "#FF784F"
typography:
  display-lg:
    fontFamily: IBM Plex Sans
    fontSize: 56px
    fontWeight: 700
    lineHeight: 1.03
    letterSpacing: -0.024em
  headline-lg:
    fontFamily: IBM Plex Sans
    fontSize: 32px
    fontWeight: 300
    lineHeight: 1.14
    letterSpacing: -0.022em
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
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  surface-exit:
    duration: 160ms
    delay: 0ms
    timingFunction: cubic-bezier(0.4, 0, 0, 1)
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

LiftOff is open-source infrastructure for running autonomous AI agents in the cloud. Its standalone visual identity combines technical blueprint drafting with E2B-inspired structural grid restraint: light-weight (`300`) `IBM Plex Sans` display typography, continuous `1px` hairline frames instead of nested cards, `Commit Mono` for runtime primitives, and Interface Orange (`#E32A01`) with crisp `#FFFFFF` text reserved strictly for primary actions and active states.

Dial setting for `antislop`: `ENERGY 2 / RHYTHM 3 / MOTION 2`.

## Colors

The palette uses neutral drafting paper surfaces, carbon ink exceeding 9:1 AAA contrast in both themes, and LiftOff Interface Orange (`#E32A01`) at key decision points.

- **Primary (`#E32A01`):** LiftOff Interface Orange paired with pure white (`#FFFFFF`, `4.57:1` AA; hover `#BF2400` at `6.02:1` AA) on primary action controls.
- **Secondary (`#444440`):** Graphite (`9.20:1` AAA on `#F8F8F6`, `9.78:1` on `#FFFFFF`) for supporting copy.
- **Tertiary (`#C22500`):** Deep signal orange (`5.55:1` AA on `#F8F8F6`, `5.90:1` on `#FFFFFF`) for inline accent links in light mode; `#FF784F` (`7.40:1` AAA) in dark mode.
- **Chisel Marker Highlight (`--marker-wash` / `--marker-edge`):** Translucent angled chisel-nib highlighter wash (`rgba(250, 224, 92, 0.56)` compositing to `#FAE796` at `15.24:1` AAA in light mode; `rgba(245, 206, 66, 0.24)` compositing to `#463B16` at `10.14:1` AAA in dark mode) strictly capped at two conversion anchors (`zero API token bills` in the hero summary and `$0/mo` in `#deploy-heading`) so primary CTA buttons remain the sole solid vermilion surface in the hero.
- **Light Surface (`#F8F8F6` & `#FFFFFF`):** Default paper ground and flush grid cells divided by `1px` `#E2E1DC` hairlines.
- **Dark Surface (`#0E0E0E` & `#161616`):** Opt-in dark theme divided by `1px` `#282828` hairlines.

## Typography

**IBM Plex Sans** carries headlines and body prose; **Commit Mono** marks CLI commands, environment variables, SQLite tables, file paths, and host pricing.

- **Display & Section Headings:** Bold uppercase IBM Plex Sans (`700`, `-0.024em` tracking) on the primary hero `h1` statement; sentence-case IBM Plex Sans Light (`300`, `-0.022em` tracking) across section `h2` headings, letting scale and hairline structure establish hierarchy without eyebrow labels.
- **Body Copy:** IBM Plex Sans Regular (`400`) at `15px` to `17px`.
- **Technical Monospace:** Commit Mono Regular (`400`) at `12px` to `13px`.

## Layout

Pages sit inside a continuous `1px` hairline structural grid capped at `1240px` (`spacing.content-max`). Adjacent cells share a single `1px` hairline (`gap: 1px` over an `outline` frame) with three responsive states (single-column phone, two-column tablet, multi-column desktop). Let layout geometry and tables do the explaining without filler intro paragraphs.

## Elevation & Depth

Surfaces are flat and architectural. Hierarchy comes from tonal contrast (`#F8F8F6` ground vs. `#FFFFFF` cell in light mode; `#0E0E0E` vs. `#161616` in dark mode) and `1px` hairlines. Drop shadows, frosted glass (`backdrop-filter`), and colored glows are not used.

## Shapes

Corners stay sharp (`0px` on structural grid cells, `2px` on buttons and inputs, `4px` on standalone code blocks). Pill-shaped capsules (`9999px`) and colored top or left card stripes are not used.

## Motion & Micro-interaction

Motion uses GPU-composited properties only (`transform`, `opacity`, and SVG `stroke-dashoffset`) with E2B quintic ease-out curves (`cubic-bezier(0.23, 1, 0.32, 1)` and `cubic-bezier(0.4, 0, 0, 1)`, `MOTION 2`): tactile `scale(0.97)` button presses, smooth tab panel transitions, and live telemetry flow lines in the architecture diagram with an explicit pause toggle (`R-39`) and full `@media (prefers-reduced-motion: reduce)` support.

## Voice & Content Strategy

- **Tone of voice:** Direct, factual, and terse. Avoid unnecessary secondary labels, numbered step badges, and multi-sentence preambles when a table, diagram, or control already communicates the point.
- **Capitalization:** Bold uppercase reserved for the single hero `h1` tagline; sentence case across all section `h2`/`h3` headings, navigation links, buttons, and form labels.
- **Punctuation:** Never use em-dashes; use periods, commas, colons, or parentheses.
- **Honesty:** Never invent testimonials, company logos, user counts, or statistics.
- **Button and action labels:** Concrete verb phrases (`Read documentation`, `Copy`, `Save settings`, `Run practice test`).
- **Empty, loading, and error states:** State what is empty or failed in one plain sentence and give the immediate action that resolves it.

## Components

- **Grid Cell:** Flush container (`0px` radius) separated from neighbors by a shared `1px` hairline (`outline`), with `24px` to `36px` internal padding.
- **Buttons:** `44px` minimum height, `2px` radius, `cursor: pointer`. Primary uses `{colors.primary}` with `{colors.on-primary}` text; secondary uses `{colors.light.surface-container}` with `1px solid {colors.light.outline-strong}`.
- **Inputs & Selects:** `44px` minimum height, `2px` radius, `1px solid {colors.light.outline-strong}` (`>= 4.3:1` boundary contrast), paired with an explicit visible `<label for>`.

## Do's and Don'ts

- Do let layout structure, tables, and live controls speak for themselves without redundant eyebrow labels or secondary descriptions.
- Don't add colored top or left accent stripes to cards (`border-top` / `border-left` stripes).
- Do keep hero headlines left-aligned in a single typeface, weight, and color.
- Don't invent customer logos, testimonials, or unverified statistics.
- Do verify mathematically that every SVG text node clears box edges and sibling elements with zero overlap across system fallback fonts.
