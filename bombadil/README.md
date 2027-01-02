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

`specification.ts` keeps Bombadil's default properties (no uncaught exceptions,
unhandled rejections, console errors or HTTP errors) and adds its own:

| Property | Checks |
| --- | --- |
| `sidebarSelectionMatchesHeading` | The view title names the marked sidebar row |
| `listMatchesBackend` | The list shows exactly what the backend holds for the view and search query |
| `validBookmarkIsSaved` | Saving closes the dialog and adds exactly that bookmark |
| `incompleteBookmarkIsNotSubmitted` | Without a URL or title, nothing reaches the backend |
| `unsafeUrlIsRefused` | `javascript:`, `data:` and `vbscript:` URLs show an error and add nothing |
| `noUnexpectedErrorBanner` | Nothing else ends in an error banner |
| `overlaysAreClosable`, `escapeClosesOverlays` | Every dialog has a close button and closes on Escape |
| `escapeClearsSearchField`, `searchClearButtonMatchesInput` | The search field clears as it should |
| `newBookmarkShortcutOpensDialog` | Ctrl+N / ⌘N opens New Bookmark |
| `loadingEventuallyResolves` | The loading skeleton goes away |
| `tagNamesAreUnique` | No tag name appears twice in the sidebar |

When you add a property, **break the app on purpose once** and check that the
property fails. Keep deadlines short: with about 20 random actions per second, a
later click soon repairs or hides most broken states.

## What this does not test

The real app. Chromium runs the frontend against a fake, so Rust commands, IPC,
permissions, native dialogs, the system webview and the mobile UI stay untested.

The fake is written by hand. **A change to the behaviour of a command in
`src-tauri/src/db.rs` needs the same change in `fake-backend.ts`**; nothing checks
that automatically. A command the fake does not know logs an error, which fails
`noConsoleErrors`.

## CI

`.github/workflows/bombadil.yml` builds the Bombadil target, serves it with
`vite preview`, and runs the spec via `antithesishq/bombadil-action@v3` with
`version` pinned to the `@antithesishq/bombadil` devDependency (the
specification language changed in Bombadil 0.7.0, so older action versions
cannot run this spec). Traces are uploaded as artifacts on failure; download
one and run `bunx bombadil browser inspect bombadil-output` to step through the
actions that led to a violation.
