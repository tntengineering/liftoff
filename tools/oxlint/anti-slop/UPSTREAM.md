# Vendored `dmmulroy/anti-slop` Oxlint Plugin

- **Upstream repository:** [https://github.com/dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop)
- **Exact source commit:** `63dbb09f73438e550a6991dc6d778f979ffbf183`
- **Copied from:** `skills/install-anti-slop/assets/anti-slop/` -> `tools/oxlint/anti-slop/` (and `skills/install-anti-slop/` -> `.agents/skills/install-anti-slop/`)
- **Nested vendored component:** `tools/oxlint/anti-slop/vendor/eslint-stylistic/` (`LICENSE` and `UPSTREAM.md` retained verbatim from `eslint-stylistic` commit `435c3ea0fd26a5fef9042c4b36b6e165fbbf8d08`)
- **Pinned Oxlint packages (`devDependencies` only):** `oxlint@1.99.0` and `@oxlint/plugins@1.99.0` (LiftOff keeps `0` runtime npm dependencies)

## Active Configuration (`oxlint.config.ts`)

- **Repository-wide (`src/`, `tests/`, `website/src/`):**
  - `oxc/no-accumulating-spread`: `error`
  - `anti-slop/no-reduce-accumulator-copy`: `error`
  - `anti-slop/no-module-mocking`: `error`
  - `anti-slop/no-object-parameters`: `error`
  - `anti-slop/no-reflect-apply`: `error`
  - `anti-slop/no-reflect-get`: `error`
  - `anti-slop/no-shape-in-symbol-names`: `error`
  - `anti-slop/no-unknown-type-aliases`: `error`
- **Website TypeScript endpoints (`website/src/**/*.ts`):** additionally enforces `no-array-filter-map`, `no-chained-type-assertions`, `no-conditional-empty-object-spread`, `no-known-value-widening`, `no-unknown-parameters`, `no-unknown-returns`, `no-unsafe-dictionary-type`, `no-widen-then-assert`, and `require-safety-comment-for-type-assertion` at `error`.

## Intentional Deviations

- **Effect rules omitted:** LiftOff has zero runtime npm dependencies and does not depend on `effect`, so `./tools/oxlint/anti-slop/effect/index.ts` is retained on disk for provenance completeness but not enabled in `oxlint.config.ts`.
- **Zero-dependency runtime boundary parsing (`src/`):** Because LiftOff ships with zero runtime npm packages (`node:sqlite`, raw JSON-RPC `/mcp` envelopes, and untrusted webhook payloads parsed without Zod/Valibot), boundary parsers in `src/` intentionally accept `unknown` / `Record<string, unknown>` inputs and narrow with runtime `typeof` checks (`no-runtime-typeof`, `no-unknown-parameters`, and `no-unsafe-dictionary-type` remain scoped off raw `src/` boundary parsers).
