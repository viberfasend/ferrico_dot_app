/**
 * Bombadil property-based specification for the Ferrico desktop frontend.
 * See ./README.md for how to run it and what it cannot cover.
 *
 * Extractors and custom-action handlers are serialized and run inside the page,
 * so they must be self-contained: no module-scope variables, imports or helpers.
 * Property thunks run on the Bombadil side and read `cell.current`.
 *
 * Deadlines are short on purpose. Bombadil takes about 20 actions per second, so
 * within a few seconds some unrelated click hides almost any broken state.
 *
 * Several properties compare the UI with the fake backend's database, which it
 * keeps in localStorage (DB_KEY in ./fake-backend.ts).
 */
import { always, eventually, next } from "@antithesishq/bombadil";
import { isAction } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction, weighted, type State } from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";
import { clicks } from "@antithesishq/bombadil/browser/defaults/actions";

// By name, not `export *`: that would also export the unweighted defaultActions.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

const KEY = { enter: 13, escape: 27, tab: 9, backspace: 8, f: 70, n: 78 };

// ─── Extractors ──────────────────────────────────────────────────────────────

/** The open dialog or settings page, if any. */
const overlay = extract((state: State) => {
  const doc = state.document;
  const dialog = doc.querySelector('[role="dialog"]');
  if (dialog) {
    const title = dialog.querySelector('[id^="modal-title-"]')?.textContent ?? dialog.getAttribute("aria-label") ?? "?";
    return { kind: "dialog", title, closable: dialog.querySelector('[aria-label="Close dialog"]') !== null };
  }
  if (doc.querySelector('[aria-label="Back"]')) {
    const crumb = doc.querySelector('nav[aria-label="Settings breadcrumb"]')?.textContent ?? "?";
    return { kind: "settings", title: crumb, closable: true };
  }
  return { kind: "none", title: "", closable: true };
});

/** The view title, the sidebar row marked as current, and the search field. */
const shell = extract((state: State) => {
  const doc = state.document;
  const current = doc.querySelector("nav[aria-label='Library navigation'] [aria-current='page']");
  const search = doc.querySelector("input[aria-label='Search bookmarks']") as HTMLInputElement | null;
  return {
    heading: doc.querySelector("h1")?.textContent ?? "",
    // The label span, without the chevron, icon and count beside it.
    currentRow: current ? (current.querySelector("span.truncate")?.textContent ?? "") : null,
    someFolderCollapsed: doc.querySelector("nav [aria-expanded='false']") !== null,
    loading: doc.querySelector("[aria-busy='true']") !== null,
    search: search?.value ?? "",
    searchFocused: search !== null && doc.activeElement === search,
    clearSearchPresent: doc.querySelector("[aria-label='Clear search']") !== null,
    error: doc.querySelector("[role='alert'] p")?.textContent ?? null,
  };
});

/** What the list shows, next to what the backend holds for the same view and query. */
const list = extract((state: State) => {
  type Row = { title: string; url: string; description: string | null; folder_id: string | null; tags: { id: string }[]; deleted_at: number | null; is_broken: boolean };
  type Named = { id: string; name: string };
  const doc = state.document;
  const heading = doc.querySelector("h1")?.textContent ?? "";
  const counter = doc.querySelector("h1")?.parentElement?.querySelector("[aria-label$=' results']");
  const raw = state.window.localStorage.getItem("ferrico:bombadil:db:v1");
  if (!raw || !counter || doc.querySelector("[aria-label='Clear AI filter']")) return null;
  const db = JSON.parse(raw) as { bookmarks: Row[]; folders: Named[]; tags: Named[] };
  const live = db.bookmarks.filter((b) => b.deleted_at === null);
  const fixedViews: Record<string, Row[]> = {
    "All Bookmarks": live,
    Inbox: live.filter((b) => b.folder_id === null),
    Bin: db.bookmarks.filter((b) => b.deleted_at !== null),
    "Broken Links": live.filter((b) => b.is_broken),
  };
  // Headings carry no id, so a name shared by two views cannot be resolved.
  const folders = db.folders.filter((f) => f.name === heading);
  const tags = db.tags.filter((t) => t.name === heading);
  if (folders.length + tags.length + (heading in fixedViews ? 1 : 0) !== 1) return null;
  let rows = folders.length
    ? live.filter((b) => b.folder_id === folders[0].id)
    : tags.length
      ? live.filter((b) => b.tags.some((t) => t.id === tags[0].id))
      : fixedViews[heading];
  const input = doc.querySelector("input[aria-label='Search bookmarks']") as HTMLInputElement | null;
  const query = (input?.value ?? "").toLowerCase();
  // The bin and the broken-links view ignore the search field.
  if (query && heading !== "Bin" && heading !== "Broken Links") {
    rows = rows.filter((b) => [b.title, b.url, b.description ?? ""].some((text) => text.toLowerCase().includes(query)));
  }
  const expected = rows.map((b) => b.title);
  // List view only. The list is virtualized, so this is a subset; date headers have no link.
  const shown = Array.from(doc.querySelectorAll("[data-index]")).flatMap((row) => row.querySelector("a[href]")?.textContent ?? []);
  return {
    shownCount: parseInt(counter.getAttribute("aria-label") ?? "", 10),
    expectedCount: expected.length,
    strangers: shown.filter((title) => !expected.includes(title)),
  };
});

/** The New Bookmark form, and the live bookmarks it can add to. */
const form = extract((state: State) => {
  const doc = state.document;
  const url = doc.querySelector("#bm-url") as HTMLInputElement | null;
  const title = doc.querySelector("#bm-title") as HTMLInputElement | null;
  const raw = state.window.localStorage.getItem("ferrico:bombadil:db:v1");
  const all = raw ? (JSON.parse(raw) as { bookmarks: { url: string; title: string; deleted_at: number | null }[] }).bookmarks : [];
  return {
    open: url !== null && title !== null,
    // The native popup of a focused <select> swallows the next key or click.
    inSelect: doc.activeElement?.tagName === "SELECT",
    url: url?.value.trim() ?? "",
    title: title?.value.trim() ?? "",
    urlFocused: url !== null && doc.activeElement === url,
    titleFocused: title !== null && doc.activeElement === title,
    saved: all.filter((b) => b.deleted_at === null).map((b) => ({ url: b.url, title: b.title })),
  };
});

/** Names of the tag rows in the sidebar: the buttons after the "Tags" header. */
const sidebarTagNames = extract((state: State): string[] => {
  const nav = state.document.querySelector("nav[aria-label='Library navigation']");
  const names: string[] = [];
  let inTags = false;
  for (const child of Array.from(nav?.children ?? [])) {
    const section = child.querySelector(".section-label")?.textContent?.trim();
    if (section) inTags = section === "Tags";
    else if (inTags && child.tagName === "BUTTON") names.push(child.querySelector("span.truncate")?.textContent ?? "");
  }
  return names;
});

/** The key or button the last action pressed, as far as the properties need it. */
const last = extract((state: State) => {
  const action = state.lastAction;
  const none = { key: 0, mod: false, save: false };
  if (action === null || typeof action === "string") return none;
  if ("PressKey" in action) {
    const { code, ctrl, meta } = action.PressKey;
    return { key: code, mod: Boolean(ctrl || meta), save: false };
  }
  return { ...none, save: "Click" in action && (action.Click.fingerprint.textContent ?? "").includes("Save bookmark") };
});

/** Focus sits in a field that uses Escape itself, or a popup above the dialog is open. */
const escapeIsTaken = extract((state: State): boolean => {
  const active = state.document.activeElement;
  return (
    state.document.querySelector("[role='menu'], [role='listbox']") !== null ||
    active?.tagName === "SELECT" ||
    active?.getAttribute("role") === "combobox"
  );
});

const menuOpen = extract((state: State): boolean => state.document.querySelector("[role='menu']") !== null);

const isMac = extract((state: State): boolean => /Mac/.test(state.window.navigator.userAgent));

const contextTargets = extract((state: State): number =>
  state.document.querySelectorAll("nav[aria-label='Library navigation'] > button[data-drop-target-id], [data-index] > *").length,
);

const unsafeUrl = (url: string) => /^(javascript|data|vbscript):/i.test(url);
const submitted = () => last.current.save || (last.current.key === KEY.enter && last.current.mod);

// ─── Properties ──────────────────────────────────────────────────────────────

/** The view title names the sidebar row marked as current. Only a folder inside
 *  a collapsed parent may have no marked row (Sidebar.tsx does not render it). */
export const sidebarSelectionMatchesHeading = always(() => {
  const { heading, currentRow, someFolderCollapsed } = shell.current;
  if (currentRow === null) return heading !== "" && someFolderCollapsed;
  return heading === currentRow;
});

const listInSync = () => {
  const l = list.current;
  return l === null || (l.shownCount === l.expectedCount && l.strangers.length === 0);
};

/** The list shows exactly what the backend holds for the view and search query.
 *  The deadline covers the 300 ms search debounce and the reload after a change.
 *  The `settle` action keeps other actions from hiding a list that stays stale. */
export const listMatchesBackend = always(eventually(listInSync).within(1, "seconds"));

/** The loading skeleton goes away. */
export const loadingEventuallyResolves = always(eventually(() => !shell.current.loading).within(2, "seconds"));

/** Every dialog can be closed. A step that writes data may hide the button meanwhile. */
export const overlaysAreClosable = always(eventually(() => overlay.current.closable).within(1, "seconds"));

/** Escape closes a dialog and leaves a settings page ("Close dialog" in src/shortcuts.ts). */
export const escapeClosesOverlays = always(() => {
  const before = overlay.current;
  if (before.kind === "none" || !before.closable || escapeIsTaken.current) return true;
  return next(() => {
    if (last.current.key !== KEY.escape) return true;
    return before.kind === "dialog" ? overlay.current.kind !== "dialog" : overlay.current.title !== before.title;
  });
});

/** Escape clears a focused search field (SearchBox.test.tsx). */
export const escapeClearsSearchField = always(() => {
  if (!shell.current.searchFocused || shell.current.search === "" || overlay.current.kind !== "none") return true;
  return next(() => last.current.key !== KEY.escape || shell.current.search === "");
});

/** The clear button is there exactly when the search field has text (SearchBox.test.tsx). */
export const searchClearButtonMatchesInput = always(
  () => shell.current.clearSearchPresent === (shell.current.search !== ""),
);

/** Saving a valid bookmark closes the dialog and adds exactly that bookmark. */
export const validBookmarkIsSaved = always(() => {
  const { open, inSelect, url, title, saved } = form.current;
  if (!open || inSelect || !url || !title || unsafeUrl(url)) return true;
  return next(() => {
    if (!submitted()) return true;
    return eventually(
      () =>
        !form.current.open &&
        form.current.saved.length === saved.length + 1 &&
        form.current.saved.some((b) => b.url === url && b.title === title),
    ).within(5, "seconds");
  });
});

/** Saving without a URL or title keeps the dialog open, adds nothing, and never
 *  reaches the backend, whose refusal would show as an error. */
export const incompleteBookmarkIsNotSubmitted = always(() => {
  const { open, inSelect, url, title, saved } = form.current;
  if (!open || inSelect || (url && title) || shell.current.error !== null) return true;
  return next(() => {
    if (!submitted()) return true;
    return form.current.open && form.current.saved.length === saved.length && shell.current.error === null;
  });
});

/** A script-capable URL is refused visibly and adds nothing (validate_url in db.rs). */
export const unsafeUrlIsRefused = always(() => {
  const { open, inSelect, url, title, saved } = form.current;
  if (!open || inSelect || !title || !unsafeUrl(url)) return true;
  return next(() => {
    if (!submitted()) return true;
    return eventually(
      () => form.current.open && form.current.saved.length === saved.length && shell.current.error !== null,
    ).within(2, "seconds");
  });
});

/** Nothing else the UI offers ends in an error banner. */
export const noUnexpectedErrorBanner = always(
  () => shell.current.error === null || shell.current.error === "unsafe URL scheme",
);

/** Ctrl+N (⌘N on macOS) opens the New Bookmark dialog. */
export const newBookmarkShortcutOpensDialog = always(() => {
  if (overlay.current.kind !== "none") return true;
  return next(() => !(last.current.key === KEY.n && last.current.mod) || overlay.current.title === "New Bookmark");
});

/** The sidebar never lists a tag name twice. */
export const tagNamesAreUnique = always(
  () => new Set(sidebarTagNames.current).size === sidebarTagNames.current.length,
);

// ─── Actions ─────────────────────────────────────────────────────────────────

const mod = () => (isMac.current ? { meta: true } : { ctrl: true });
const noOverlay = () => overlay.current.kind === "none";

const escape = actions(() => [{ PressKey: { code: KEY.escape } }]).when(
  () => !noOverlay() || (shell.current.searchFocused && shell.current.search !== ""),
);

const shortcuts = actions(() => [
  { PressKey: { code: KEY.n, ...mod() } },
  { PressKey: { code: KEY.f, ...mod() } },
]).when(noOverlay);

/** The default `inputs` skip type="search" fields. Short lowercase queries hit
 *  some of the seeded bookmarks; longer ones mostly hit nothing. */
const search = weighted([
  [3, actions(() => [{ TypeText: { text: { Regexp: "[a-z]{1,2}" } } }]).when(() => shell.current.search.length < 4)],
  [1, actions(() => [{ TypeText: { text: { Text: [1, 12] } } }])],
  [1, actions(() => [{ PressKey: { code: KEY.backspace } }])],
  [3, actions(() => ["Wait"])], // lets the debounce fire
]).when(() => noOverlay() && shell.current.searchFocused);

/** Random text is never a URL, so the URL field gets its own generator. */
const bookmarkForm = weighted([
  [
    4,
    weighted([
      [6, actions(() => [{ TypeText: { text: { Regexp: "https://[a-z]{1,12}\\.example/[a-zA-Z0-9]{0,10}" } } }])],
      [1, actions(() => [{ TypeText: { text: { Regexp: "(javascript|data|vbscript|JavaScript):[a-z]{1,8}" } } }])],
    ]).when(() => form.current.urlFocused && form.current.url === ""),
  ],
  [4, actions(() => [{ TypeText: { text: { Text: [1, 40] } } }]).when(() => form.current.titleFocused && form.current.title === "")],
  [2, actions(() => [{ PressKey: { code: KEY.tab } }])],
  [2, actions(() => [{ PressKey: { code: KEY.enter, ...mod() } }])],
]).when(() => form.current.open);

/** Right click, which Bombadil has no built-in action for. New Subfolder, for
 *  example, is only reachable through a context menu. */
const openContextMenu = registerCustomAction("openContextMenu", async (document, _window, index: number) => {
  const targets = document.querySelectorAll(
    "nav[aria-label='Library navigation'] > button[data-drop-target-id], [data-index] > *",
  );
  const target = targets[index];
  if (!target) return;
  const box = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: box.x + 20, clientY: box.y + 10 }),
  );
});

const contextMenus = actions(() =>
  Array.from({ length: contextTargets.current }, (_, index) => openContextMenu(index)),
).when(noOverlay);

const menuItems = clicks
  .filter((action) => isAction(action, "Click") && action.Click.fingerprint.role === "menuitem")
  .when(menuOpen);

/** Waits while the list is out of sync, so that a list that never catches up is
 *  noticed. The weight still lets a few other actions in during the debounce. */
const settle = actions(() => ["Wait"]).when(() => !listInSync());

/** Mostly Bombadil's default exploration: clicks, typing, scrolling, reloads. */
export const bombadilActions = weighted([
  [10, defaultActions],
  [3, escape],
  [2, shortcuts],
  [5, search],
  [8, bookmarkForm],
  [1, contextMenus],
  [10, menuItems],
  [1000, settle],
]);
