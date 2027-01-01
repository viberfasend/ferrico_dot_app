/**
 * Bombadil property-based specification for the Ferrico desktop frontend.
 *
 * Run against the Bombadil build of the app (fake Tauri backend installed —
 * see ./tauri-mock.ts and ./vite.config.ts):
 *
 *   bun run build:bombadil
 *   bun run preview:bombadil          # serves dist/bombadil on :4173
 *   bun run test:bombadil             # in a second terminal
 *
 * The properties below map the invariants covered by the vitest suite
 * (the *.test.ts files in src) to state-based rules that hold after *every*
 * action Bombadil takes, instead of after one scripted scenario:
 *
 *   - "the app never crashes"            → the re-exported default properties
 *   - "modals can always be closed"      → overlaysAreClosable, escapeClosesOverlays
 *   - "bookmark data is never lost"      → addedBookmarksPersist
 *   - "search behaves consistently"      → searchClearButtonMatchesInput, escapeClearsSearchField
 *   - "navigation state is consistent"   → sidebarSelectionMatchesHeading
 *   - "loading states eventually resolve"→ loadingEventuallyResolves
 *   - "validation prevents bad submits"  → invalidFormIsNotSubmitted
 *   - "keyboard shortcuts work"          → newBookmarkShortcutOpensDialog (+ Escape above)
 *   - "tag operations are idempotent"    → tagNamesAreUnique
 *
 * IMPORTANT — execution model: extractor functions and custom-action handlers
 * are serialized and executed inside the page, so they must be fully
 * self-contained: no references to module-scope variables, imports or helpers.
 * Everything they need is inlined in the function body. Property thunks
 * (the callbacks passed to always/eventually) run on the Bombadil side and
 * read extracted values through `cell.current`.
 */
import { always, eventually } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
  weighted,
  type State,
} from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";

// ── Default properties: no uncaught exceptions, no unhandled rejections,
// ── no console errors, no HTTP error responses.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

// ─── Extractors (run inside the page on every captured state) ────────────────

type Overlay = { key: string | null; closable: boolean };

/** The currently open modal overlay, if any: ModalShell dialogs (role=dialog)
 *  and the full-screen settings pages (which expose a "Back" button instead). */
const overlay = extract((state: State): Overlay => {
  const doc = state.document;
  const dialog = doc.querySelector('[role="dialog"]');
  if (dialog) {
    const title = dialog.querySelector('[id^="modal-title-"]')?.textContent ?? "?";
    return {
      key: `dialog:${title}`,
      closable: dialog.querySelector('[aria-label="Close dialog"]') !== null,
    };
  }
  if (doc.querySelector('[aria-label="Back"]')) {
    const crumb = doc.querySelector('nav[aria-label="Settings breadcrumb"]')?.textContent ?? "?";
    return { key: `settings:${crumb}`, closable: true };
  }
  return { key: null, closable: true };
});

type Shell = {
  heading: string;
  currentLabel: string;
  currentText: string;
  loading: boolean;
  searchValue: string;
  clearSearchPresent: boolean;
  listPressed: boolean;
  gridPressed: boolean;
};

/** Headline state of the app shell: view title, sidebar selection marker,
 *  loading skeleton, search field, and view-mode toggle. */
const shell = extract((state: State): Shell => {
  const doc = state.document;
  const current = doc.querySelector("[aria-current='page']");
  const searchInput = doc.querySelector("input[aria-label='Search bookmarks']") as HTMLInputElement | null;
  return {
    heading: doc.querySelector("h1")?.textContent ?? "",
    currentLabel: current?.getAttribute("aria-label") ?? "",
    currentText: current?.textContent ?? "",
    loading: doc.querySelector("[aria-busy='true']") !== null,
    searchValue: searchInput?.value ?? "",
    clearSearchPresent: doc.querySelector("[aria-label='Clear search']") !== null,
    listPressed: doc.querySelector("[aria-label='List view']")?.getAttribute("aria-pressed") === "true",
    gridPressed: doc.querySelector("[aria-label='Grid view']")?.getAttribute("aria-pressed") === "true",
  };
});

/** Names of the tag rows in the sidebar (the buttons after the "Tags" section
 *  header), used for the uniqueness invariant. */
const sidebarTagNames = extract((state: State): string[] => {
  const nav = state.document.querySelector("nav[aria-label='Library navigation']");
  if (!nav) return [];
  const names: string[] = [];
  let inTags = false;
  for (const child of Array.from(nav.children)) {
    const section = child.querySelector(".section-label")?.textContent?.trim();
    if (section) {
      inTags = section === "Tags";
      continue;
    }
    if (inTags && child.tagName === "BUTTON") {
      names.push((child.textContent ?? "").trim());
    }
  }
  return names;
});

const addButtonPresent = extract(
  (state: State): boolean => state.document.querySelector("[aria-label='Add bookmark']") !== null,
);

// ─── Action results, recorded by custom actions on `window` and read back ────
// ─── by the extractors below. Append-only, so repeated extraction is safe. ───

type CheckResult = { ok: boolean; detail: string };

// Each extractor inlines its flag literal: extractors are serialized into the
// page, so a closure over a module-scope variable would not survive.
const addResults = extract((state: State): CheckResult[] => {
  const w = state.window as unknown as Record<string, unknown>;
  return (w.__ferricoBombadilAdds as CheckResult[] | undefined) ?? [];
});
const validationResults = extract((state: State): CheckResult[] => {
  const w = state.window as unknown as Record<string, unknown>;
  return (w.__ferricoBombadilValidation as CheckResult[] | undefined) ?? [];
});
const shortcutResults = extract((state: State): CheckResult[] => {
  const w = state.window as unknown as Record<string, unknown>;
  return (w.__ferricoBombadilShortcuts as CheckResult[] | undefined) ?? [];
});
const searchEscapeResults = extract((state: State): CheckResult[] => {
  const w = state.window as unknown as Record<string, unknown>;
  return (w.__ferricoBombadilSearchEscape as CheckResult[] | undefined) ?? [];
});

/** Result of the last Escape-key check. Sticky per sequence number so that
 *  running the extractor more than once per state cannot erase a failure. */
type EscapeResult = CheckResult & { seq: number };

const escapeCheck = extract((state: State): EscapeResult => {
  const w = state.window as unknown as Record<string, unknown>;
  const pending = w.__ferricoBombadilEscape as { seq: number; key: string } | null;
  const done = w.__ferricoBombadilEscapeResult as EscapeResult | undefined;
  if (!pending) return done ?? { ok: true, detail: "", seq: 0 };
  if (done && done.seq === pending.seq) return done;
  const doc = state.document;
  const dialog = doc.querySelector('[role="dialog"]');
  let current: string | null = null;
  if (dialog) {
    current = `dialog:${dialog.querySelector('[id^="modal-title-"]')?.textContent ?? "?"}`;
  } else if (doc.querySelector('[aria-label="Back"]')) {
    current = `settings:${doc.querySelector("nav[aria-label='Settings breadcrumb']")?.textContent ?? "?"}`;
  }
  const result: EscapeResult = { ok: current !== pending.key, detail: `overlay still open: ${current ?? "none"}`, seq: pending.seq };
  w.__ferricoBombadilEscapeResult = result;
  return result;
});

// ─── Properties ──────────────────────────────────────────────────────────────

/** Navigation state is consistent: the view title always matches the sidebar
 *  row marked aria-current="page" (All Bookmarks / Inbox / Bin / Broken Links,
 *  or the selected folder/tag name). */
export const sidebarSelectionMatchesHeading = always(() => {
  const s = shell.current;
  if (!s || s.heading === "") return false; // the app always renders a view title
  const label = s.currentLabel;
  if (label === "") return true; // selection marker not rendered yet (first load)
  if (label.startsWith("All Bookmarks")) return s.heading === "All Bookmarks";
  if (label.startsWith("Inbox")) return s.heading === "Inbox";
  if (label.startsWith("Bin")) return s.heading === "Bin";
  if (label.startsWith("Broken Links")) return s.heading === "Broken Links";
  // Folder or tag row: its text contains the name shown as the view title.
  return s.currentText.includes(s.heading);
});

/** Loading states eventually resolve: from every state, the loading skeleton
 *  (aria-busy) must be gone within 10 seconds. */
export const loadingEventuallyResolves = always(
  eventually(() => !shell.current?.loading).within(10, "seconds"),
);

/** Every open overlay can be closed: dialogs expose a "Close dialog" button,
 *  settings pages a "Back" button. */
export const overlaysAreClosable = always(() => overlay.current?.closable !== false);

/** Escape closes the open overlay (or navigates back from a settings page).
 *  Checked by the escapeOverlay custom action below. */
export const escapeClosesOverlays = always(() => escapeCheck.current?.ok !== false);

/** The search field's clear button is present exactly when the field has text
 *  (mirrors the SearchBox vitest suite). */
export const searchClearButtonMatchesInput = always(() => {
  const s = shell.current;
  if (!s) return true;
  return s.clearSearchPresent === (s.searchValue !== "");
});

/** Escape in the search field clears it. Checked by the escapeClearsSearch
 *  custom action below. */
export const escapeClearsSearchField = always(() =>
  searchEscapeResults.current.every((r) => r.ok),
);

/** Adding a bookmark through the UI persists it: after each addBookmark action
 *  the new bookmark is found in the persisted database. */
export const addedBookmarksPersist = always(() => addResults.current.every((r) => r.ok));

/** Form validation prevents invalid submissions: submitting the New Bookmark
 *  dialog with empty URL/title keeps the dialog open (no save happens). */
export const invalidFormIsNotSubmitted = always(() =>
  validationResults.current.every((r) => r.ok),
);

/** The new-bookmark keyboard shortcut (Ctrl+N / ⌘N) opens the New Bookmark
 *  dialog. */
export const newBookmarkShortcutOpensDialog = always(() =>
  shortcutResults.current.every((r) => r.ok),
);

/** Tag operations are idempotent: the sidebar never lists the same tag name
 *  twice, no matter how often tags are created. */
export const tagNamesAreUnique = always(() => {
  const names = sidebarTagNames.current ?? [];
  return new Set(names).size === names.length;
});

// ─── Custom actions (handlers run inside the page; keep self-contained) ──────

/** Presses Escape while an overlay is open and records which overlay was open,
 *  so escapeClosesOverlays can verify it is gone in the next state. */
const escapeOverlay = registerCustomAction("escapeOverlay", async (document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const doc = document;
  const dialog = doc.querySelector('[role="dialog"]');
  let key: string | null = null;
  if (dialog) {
    key = `dialog:${dialog.querySelector('[id^="modal-title-"]')?.textContent ?? "?"}`;
  } else if (doc.querySelector('[aria-label="Back"]')) {
    key = `settings:${doc.querySelector("nav[aria-label='Settings breadcrumb']")?.textContent ?? "?"}`;
  }
  if (!key) return;
  const seq = ((w.__ferricoBombadilEscapeSeq as number | undefined) ?? 0) + 1;
  w.__ferricoBombadilEscapeSeq = seq;
  w.__ferricoBombadilEscape = { seq, key };
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});

/** Opens the New Bookmark dialog, fills URL + title with a unique value, saves,
 *  and records whether the bookmark reached the persisted database. */
const addBookmark = registerCustomAction("addBookmark", async (document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const results = (w.__ferricoBombadilAdds as CheckResult[] | undefined) ?? [];
  w.__ferricoBombadilAdds = results;
  const record = (ok: boolean, detail: string) => results.push({ ok, detail });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const addBtn = document.querySelector("[aria-label='Add bookmark']");
  if (!(addBtn instanceof HTMLButtonElement)) return;
  addBtn.click();
  await sleep(50);

  const urlInput = document.querySelector("#bm-url");
  const titleInput = document.querySelector("#bm-title");
  if (!(urlInput instanceof HTMLInputElement) || !(titleInput instanceof HTMLInputElement)) {
    record(false, "New Bookmark dialog did not open");
    return;
  }
  const title = `Bombadil ${Math.random().toString(36).slice(2, 10)}`;
  const setValue = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  setValue(urlInput, `https://example.com/${encodeURIComponent(title)}`);
  setValue(titleInput, title);
  await sleep(30);

  const save = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Save bookmark"),
  );
  if (!(save instanceof HTMLButtonElement)) {
    record(false, "Save bookmark button not found");
    return;
  }
  save.click();
  await sleep(150);

  // The fake backend persists every mutation to localStorage synchronously.
  const raw = window.localStorage.getItem("ferrico:bombadil:db:v1");
  record(raw !== null && raw.includes(title), `bookmark "${title}" ${raw?.includes(title) ? "persisted" : "MISSING"}`);
});

/** Submits the New Bookmark dialog with empty URL/title and records whether
 *  the dialog correctly stays open (validation blocks the save). Closes the
 *  dialog afterwards so exploration can continue. */
const submitEmptyBookmarkForm = registerCustomAction("submitEmptyBookmarkForm", async (document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const results = (w.__ferricoBombadilValidation as CheckResult[] | undefined) ?? [];
  w.__ferricoBombadilValidation = results;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const addBtn = document.querySelector("[aria-label='Add bookmark']");
  if (!(addBtn instanceof HTMLButtonElement)) return;
  addBtn.click();
  await sleep(50);

  const save = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Save bookmark"),
  );
  if (!(save instanceof HTMLButtonElement)) {
    results.push({ ok: false, detail: "Save bookmark button not found" });
    return;
  }
  save.click(); // both required fields are empty
  await sleep(50);

  const stillOpen = document.querySelector('[role="dialog"]') !== null;
  results.push({
    ok: stillOpen,
    detail: stillOpen ? "dialog stayed open on empty submit" : "dialog CLOSED on empty submit — invalid save went through",
  });
  // Cleanup: close the dialog again.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});

/** Presses the new-bookmark shortcut (Ctrl+N, or ⌘N on macOS) and records
 *  whether the New Bookmark dialog opened. Closes it afterwards. */
const pressNewBookmarkShortcut = registerCustomAction("pressNewBookmarkShortcut", async (document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const results = (w.__ferricoBombadilShortcuts as CheckResult[] | undefined) ?? [];
  w.__ferricoBombadilShortcuts = results;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const isMac = /Mac/.test(window.navigator.userAgent);
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "n",
      bubbles: true,
      cancelable: true,
      ctrlKey: !isMac,
      metaKey: isMac,
    }),
  );
  await sleep(50);

  const dialog = document.querySelector('[role="dialog"]');
  const title = dialog?.querySelector('[id^="modal-title-"]')?.textContent ?? "";
  results.push({
    ok: title === "New Bookmark",
    detail: title === "New Bookmark" ? "shortcut opened New Bookmark" : `shortcut opened "${title || "nothing"}"`,
  });
  // Cleanup: close the dialog again.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});

/** Types into the search field and presses Escape, recording whether the field
 *  was cleared (mirrors the SearchBox vitest suite). */
const escapeClearsSearch = registerCustomAction("escapeClearsSearch", async (document, window) => {
  const w = window as unknown as Record<string, unknown>;
  const results = (w.__ferricoBombadilSearchEscape as CheckResult[] | undefined) ?? [];
  w.__ferricoBombadilSearchEscape = results;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const input = document.querySelector("input[aria-label='Search bookmarks']");
  if (!(input instanceof HTMLInputElement)) return;
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "bombadil-query");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await sleep(50);
  results.push({
    ok: input.value === "",
    detail: input.value === "" ? "Escape cleared the search field" : `field still holds "${input.value}"`,
  });
});

// ─── Action generators ───────────────────────────────────────────────────────

const noOverlay = () => overlay.current?.key === null;

const escapeActions = actions(() => [escapeOverlay()]).when(() => overlay.current?.key !== null);

const addActions = actions(() => [addBookmark()]).when(() => noOverlay() && addButtonPresent.current);

const validationActions = actions(() => [submitEmptyBookmarkForm()]).when(
  () => noOverlay() && addButtonPresent.current,
);

const shortcutActions = actions(() => [pressNewBookmarkShortcut()]).when(() => noOverlay());

const searchActions = actions(() => [escapeClearsSearch()]).when(() => noOverlay());

/** Mostly Bombadil's default exploration (clicks, typing, scrolling,
 *  navigation, reloads), plus the domain-specific actions above. */
export const bombadilActions = weighted([
  [10, defaultActions],
  [1, escapeActions],
  [1, addActions],
  [1, validationActions],
  [1, shortcutActions],
  [1, searchActions],
]);
