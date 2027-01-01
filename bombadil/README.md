# Bombadil property-based frontend tests

[Bombadil](https://antithesishq.github.io/bombadil/browser/) explores the app
in a real Chrome browser with random actions (clicks, typing, scrolling,
reloads, …) and checks correctness properties — invariants that must hold after
**every** action, not just in one scripted scenario. This complements the
example-based vitest suite in `src/`.

## How it works here

Ferrico is a Tauri app: the frontend talks to a Rust backend over IPC
(`invoke`/`listen`). Bombadil drives a plain web page, so this directory
contains a small harness that lets the unmodified frontend run in a browser:

| File | Purpose |
| --- | --- |
| `fake-backend.ts` | In-memory fake of the Tauri commands the desktop UI can reach, with the same result shapes and validation semantics as `src-tauri/src/db.rs`. Persisted to `localStorage` (key `ferrico:bombadil:db:v1`) so data survives the reloads Bombadil performs; seeded with deterministic demo data on first use. Favicons are stored as inline `data:` URIs so tests never depend on external network. |
| `tauri-mock.ts` | Installs the fake backend via `@tauri-apps/api/mocks` (`mockIPC` + `mockWindows`, with event listening mocked). |
| `main.tsx` | Test entry point: imports `./tauri-mock` **before** `../src/main` (import order is load-bearing). |
| `vite.config.ts` | Builds the same app with the entry swapped to `bombadil/main.tsx` and the missing `/vite.svg` icon link removed (this repo has no `public/`; the 404 would trip the default "no HTTP errors" property). Output: `dist/bombadil` (covered by the `dist/` gitignore entry). |
| `specification.ts` | The properties and custom actions Bombadil checks/executes. |

The production build (`bun run build`) and the app itself are untouched.

## Running locally

```bash
bun install                # once, fetches @antithesishq/bombadil
bun run build:bombadil     # builds dist/bombadil
bun run preview:bombadil   # serves it on http://localhost:4173
# in a second terminal:
bun run test:bombadil      # explores for 120s, headless
```

Useful extra flags for `bunx bombadil browser test …`:
`--exit-on-violation` (stop at the first failing property),
`--output-path trace` (write a trace you can step through with
`bunx bombadil browser inspect trace`), `--reproduce trace` (replay it).
Bombadil exits with code 2 when any property is violated.

Bombadil needs a Chrome/Chromium binary; it honors the `CHROME` environment
variable if you want to point it at a specific build.

## The properties

`specification.ts` re-exports Bombadil's default properties (no uncaught
exceptions, no unhandled promise rejections, no console errors, no HTTP error
codes) and adds invariants mapped from the vitest suite:

- `sidebarSelectionMatchesHeading` — the view title always matches the sidebar
  row marked `aria-current="page"`.
- `loadingEventuallyResolves` — the loading skeleton is gone within 10s of any
  state.
- `overlaysAreClosable` / `escapeClosesOverlays` — every open dialog/settings
  page has a close control, and Escape closes it (or navigates back).
- `searchClearButtonMatchesInput` / `escapeClearsSearchField` — the search
  field's clear button tracks its content, and Escape clears the field.
- `addedBookmarksPersist` — a bookmark added through the UI is found in the
  persisted database afterwards.
- `invalidFormIsNotSubmitted` — submitting New Bookmark with empty URL/title
  keeps the dialog open.
- `newBookmarkShortcutOpensDialog` — Ctrl+N / ⌘N opens the New Bookmark dialog.
- `tagNamesAreUnique` — tag creation never produces duplicate sidebar entries.

Custom actions and extractors run **inside the page** and are therefore written
self-contained (no closures over module scope); property thunks run on the
Bombadil side and read extracted state via `cell.current`.

## CI

`.github/workflows/bombadil.yml` builds the Bombadil target, serves it with
`vite preview`, and runs the spec via `antithesishq/bombadil-action@v3` with
`version` pinned to the `@antithesishq/bombadil` devDependency (the
specification language changed in Bombadil 0.7.0, so older action versions
cannot run this spec). Traces are uploaded as artifacts on failure; download
one and run `bunx bombadil browser inspect bombadil-output` to step through the
actions that led to a violation.
