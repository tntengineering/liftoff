# DESIGN.md: LiftOff by TNT Growth

## Identity & Brand Lineage

LiftOff is open-source infrastructure by **TNT Growth** (`tntgrowth.com`) for running subscription and open-source AI agents on cloud servers 24/7 with persistent SQLite memory. Its visual identity inherits TNT Growth's architectural contrast, warm chalk and obsidian neutrals, condensed display headlines, and single vermilion accent.

## Design Read & Liveliness Dials

- **GitHub Pages Site:** Open-source infrastructure showcase for operators, growth leads, and developers in TNT Growth's warm chalk-and-obsidian editorial language.
  - `Dial: ENERGY 2 / RHYTHM 3 / MOTION 1`
- **Setup Wizard (`/setup`):** Local browser configuration studio for setting up a cloud agent without terminal flags.
  - `Dial: ENERGY 2 / RHYTHM 2 / MOTION 1`

## Measured Tokens (Extracted from `tntgrowth.com`)

```css
:root {
  /* Light Theme (Default) */
  --bg-canvas: #f4f3f0;
  --bg-surface: #ffffff;
  --bg-inverse: #0d0d0c;
  --bg-inverse-elevated: #191818;

  --text-primary: #191818;
  --text-secondary: #4a4742;
  --text-inverse: #f4f3f0;
  --text-inverse-muted: #bdb9b1;

  --accent: #ec5327;
  --accent-text-light: #b83511; /* 5.91:1 on #ffffff, 5.32:1 on #f4f3f0 */
  --accent-text-dark: #ff7a52;  /* 7.55:1 on #0d0d0c, 6.88:1 on #191818 */
  --on-accent: #0d0d0c;         /* 5.40:1 on #ec5327 */

  --border-subtle: #d8d5ce;
  --border-control: #75716a;    /* 4.85:1 on #ffffff, 4.37:1 on #f4f3f0 (>= 3:1 WCAG 1.4.11) */
  --focus-ring: #b83511;

  /* Semantic Status Pairs (All >= 6.8:1 WCAG AA) */
  --ok-bg: #dcfce7;
  --ok-fg: #14532d;
  --ok-border: #15803d;
  --warn-bg: #ffedd5;
  --warn-fg: #7c2d12;
  --warn-border: #c2410c;
  --err-bg: #fee2e2;
  --err-fg: #991b1b;
  --err-border: #b91c1c;

  /* Typography */
  --font-display: "Oswald", "Anton", "Arial Narrow", "Helvetica Neue", sans-serif;
  --font-sans: "Plus Jakarta Sans", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;

  /* Deliberate Radius Hierarchy (Never Uniform Pills) */
  --radius-input: 4px;
  --radius-button: 6px;
  --radius-card: 8px;
  --radius-frame: 12px;
}

[data-theme="dark"] {
  --bg-canvas: #0d0d0c;
  --bg-surface: #191818;
  --bg-inverse: #f4f3f0;
  --bg-inverse-elevated: #ffffff;

  --text-primary: #f4f3f0;
  --text-secondary: #bdb9b1;
  --text-inverse: #0d0d0c;
  --text-inverse-muted: #4a4742;

  --accent: #ec5327;
  --accent-text-light: #ff7a52;
  --on-accent: #0d0d0c;

  --border-subtle: #2e2c29;
  --border-control: #8c877e;    /* 4.96:1 on #191818, 5.45:1 on #0d0d0c */
  --focus-ring: #ff7a52;

  --ok-bg: #14261c;
  --ok-fg: #86efac;
  --ok-border: #22c55e;
  --warn-bg: #291811;
  --warn-fg: #fdba74;
  --warn-border: #f97316;
  --err-bg: #2b1414;
  --err-fg: #fca5a5;
  --err-border: #ef4444;
}
```

## One-Line Decision Rationale (R-31)

- **Palette (`#F4F3F0`, `#0D0D0C`, `#191818`, `#EC5327`):** Directly matches TNT Growth's warm chalk ground, obsidian inverse slabs, and single vermilion signal accent so LiftOff is immediately recognizable as TNT Growth engineering.
- **On-Accent Ink (`#0D0D0C` on `#EC5327`):** Mirrors `tntgrowth.com`'s black-on-vermilion CTA treatment and achieves `5.40:1` WCAG AA contrast (whereas white on `#EC5327` fails normal-text AA).
- **Typography:** Condensed grotesque display headings echo TNT Growth's architectural `Anton`/`Oswald` headlines, paired with clean humanist grotesque (`Plus Jakarta Sans` / system sans) for dense operational forms and tables, and `ui-monospace` strictly for real CLI commands, paths, and SQLite identifiers.
- **Theme Toggle (`light` + `dark`):** Warm chalk (`#F4F3F0`) is readable for long documentation and setup forms, while obsidian (`#0D0D0C`) serves late-night operators; both themes ship with verified AA contrast and persisted preference.
- **Radii (`4px` inputs, `6px` buttons, `8px` panels):** Mirrors `tntgrowth.com`'s sharp industrial geometry (`--radius-input: 4px`, `--radius-card: 8px`) so inputs, buttons, and panels remain visually distinct without pill-shaped uniformity.
- **Identity Motif:** A 2px vermilion top-rule (`#EC5327`) on the primary focal workspace frame and numbered architectural section indices (`01`, `02`, `03`) anchor scan order without decorative stripes on every card.
- **Zero Stock Art or Invented Metrics:** Visuals show only LiftOff's real interfaces (`/setup`, `/`, `/agents`), real cloud provider pricing tiers, and real architecture flows.
