/**
 * In-memory fake of the Ferrico Tauri backend, used only by the Bombadil
 * browser-test build (see ./tauri-mock.ts and ./vite.config.ts).
 *
 * Why this exists: Ferrico's frontend talks to a Rust backend over Tauri IPC
 * (`invoke`/`listen`). Served as a plain web page — which is how Bombadil
 * drives it — those calls have no backend to reach, every listener registration
 * would log `console.error`, and the UI would sit on an error banner. This module
 * implements the commands the desktop UI can reach, with the same shapes and
 * validation semantics as src-tauri/src/db.rs, so property-based exploration
 * exercises real application logic instead of a permanently broken page.
 *
 * The database is persisted to localStorage so that data survives the page
 * reloads Bombadil performs (its default actions include reload/back/forward).
 * It is seeded with deterministic demo data on first use.
 *
 * Deliberate simplifications:
 * - `favicon_url` is stored as an inline data: URI instead of the real
 *   icons.duckduckgo.com URL, so the test never depends on external network.
 * - `open_url` resolves without navigating anywhere.
 * - File pickers (`pick_import_file`, `pick_csv_file`) return null ("cancelled").
 * - Search is case-insensitive substring matching rather than fuzzy matching.
 * - Deleted folders and tags and purged bookmarks are dropped, not tombstoned.
 */

export const DB_KEY = 'ferrico:bombadil:db:v1'

// Inline SVG favicon: keeps <img> loads same-document (no external requests).
const FAVICON_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%23bf8b5e'/%3E%3C/svg%3E"

interface Tag {
  id: string
  name: string
  color: string
  created_at: number
}

interface Folder {
  id: string
  name: string
  parent_id: string | null
  created_at: number
}

interface Bookmark {
  id: string
  url: string
  title: string
  description: string | null
  favicon_url: string | null
  cover_url: string | null
  feed_url: string | null
  folder_id: string | null
  tags: Tag[]
  created_at: number
  updated_at: number
  deleted_at: number | null
  is_broken: boolean
  last_checked_at: number | null
}

interface NeonStatus {
  configured: boolean
  enabled: boolean
  host: string | null
  dbname: string
  user: string | null
  interval_min: number
  last_seq: number
  last_sync: number | null
}

interface BackupStatus {
  has_credentials: boolean
  connected: boolean
  account_email: string | null
  folder_id: string | null
  folder_name: string | null
  last_sync: string | null
  interval_min: number
  enabled: boolean
}

interface Db {
  seq: number
  bookmarks: Bookmark[]
  folders: Folder[]
  tags: Tag[]
  neon: NeonStatus
  backup: BackupStatus
}

// Mirrors MAX_FOLDER_DEPTH in src/App.tsx and src-tauri/src/db.rs.
const MAX_FOLDER_DEPTH = 3

const nowSecs = () => Math.floor(Date.now() / 1000)

function defaultNeon(): NeonStatus {
  return {
    configured: false,
    enabled: false,
    host: null,
    dbname: 'ferrico',
    user: null,
    interval_min: 60,
    last_seq: 0,
    last_sync: null,
  }
}

function defaultBackup(): BackupStatus {
  return {
    has_credentials: false,
    connected: false,
    account_email: null,
    folder_id: null,
    folder_name: null,
    last_sync: null,
    interval_min: 60,
    enabled: false,
  }
}

function seed(): Db {
  const base = 1700000000
  const tag = (id: string, name: string, color: string): Tag => ({ id, name, color, created_at: base })
  const tags = [tag('tag-1', 'rust', '#bf8b5e'), tag('tag-2', 'design', '#6a9fb5'), tag('tag-3', 'tutorial', '#81b29a')]
  const folders: Folder[] = [
    { id: 'fold-1', name: 'Work', parent_id: null, created_at: base },
    { id: 'fold-2', name: 'Reading', parent_id: null, created_at: base + 1 },
    { id: 'fold-3', name: 'Projects', parent_id: 'fold-1', created_at: base + 2 },
    { id: 'fold-4', name: 'Ferrico', parent_id: 'fold-3', created_at: base + 3 },
    { id: 'fold-5', name: 'Articles', parent_id: 'fold-2', created_at: base + 4 },
  ]
  let n = 0
  const bm = (partial: Partial<Bookmark> & Pick<Bookmark, 'url' | 'title'>): Bookmark => ({
    id: `bm-seed-${++n}`,
    description: null,
    favicon_url: FAVICON_DATA_URI,
    cover_url: null,
    feed_url: null,
    folder_id: null,
    tags: [],
    created_at: base + n * 3600,
    updated_at: base + n * 3600,
    deleted_at: null,
    is_broken: false,
    last_checked_at: null,
    ...partial,
  })
  const bookmarks: Bookmark[] = [
    bm({ url: 'https://doc.rust-lang.org/book/', title: 'The Rust Book', folder_id: 'fold-1', tags: [tags[0]] }),
    bm({ url: 'https://www.refactoringui.com/', title: 'Refactoring UI', folder_id: 'fold-2', tags: [tags[1]] }),
    bm({ url: 'https://developer.mozilla.org/', title: 'MDN Web Docs' }),
    bm({ url: 'https://tauri.app/learn/', title: 'Tauri Guides', folder_id: 'fold-3', tags: [tags[0], tags[2]] }),
    bm({ url: 'https://broken.example.com/', title: 'Broken Example', is_broken: true }),
    bm({ url: 'https://news.example.com/', title: 'Old News', folder_id: 'fold-2', deleted_at: nowSecs() - 86400 }),
    bm({ url: 'https://example.com/', title: 'Example Domain', tags: [tags[2]] }),
    // Same URL as the previous row: gives the deduplicate modal a group.
    bm({ url: 'https://example.com/', title: 'Example Domain (mirror)', folder_id: 'fold-1' }),
    bm({ url: 'https://css-tricks.com/', title: 'CSS-Tricks', tags: [tags[1]] }),
  ]
  return { seq: 100, bookmarks, folders, tags, neon: defaultNeon(), backup: defaultBackup() }
}

function load(): Db {
  try {
    const raw = localStorage.getItem(DB_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Db
      if (parsed && Array.isArray(parsed.bookmarks) && Array.isArray(parsed.folders) && Array.isArray(parsed.tags)) {
        return parsed
      }
    }
  } catch {
    // Corrupt or unavailable storage: fall through to a fresh seed.
  }
  const db = seed()
  save(db)
  return db
}

function save(db: Db): void {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db))
  } catch {
    // Storage full/unavailable: keep going with the in-memory copy.
  }
}

let db: Db = load()

function nextId(prefix: string): string {
  db.seq += 1
  return `${prefix}-${db.seq}`
}

function fail(message: string): never {
  throw new Error(message)
}

function findBookmark(id: string): Bookmark {
  const b = db.bookmarks.find((x) => x.id === id)
  if (!b) fail(`bookmark not found: ${id}`)
  return b
}

function findFolder(id: string): Folder {
  const f = db.folders.find((x) => x.id === id)
  if (!f) fail(`folder not found: ${id}`)
  return f
}

function findLive(id: string): Bookmark {
  const b = findBookmark(id)
  if (b.deleted_at !== null) fail(`bookmark not found: ${id}`)
  return b
}

function findBinned(id: string): Bookmark {
  const b = findBookmark(id)
  if (b.deleted_at === null) fail(`bookmark not found: ${id}`)
  return b
}

function softDelete(b: Bookmark): void {
  b.deleted_at = nowSecs()
  b.updated_at = b.deleted_at
}

// SQLite's default BINARY collation: case-sensitive, not locale-aware.
const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

const tooDeep = `folders can only be nested ${MAX_FOLDER_DEPTH} levels deep`

/** Ids of a folder and everything nested below it. */
function subtreeIds(id: string): Set<string> {
  const ids = new Set([id])
  let size = 0
  while (ids.size > size) {
    size = ids.size
    for (const f of db.folders) if (f.parent_id && ids.has(f.parent_id)) ids.add(f.id)
  }
  return ids
}

/** Levels in a folder's subtree: 1 for a folder without subfolders. */
function subtreeHeight(id: string): number {
  return 1 + Math.max(0, ...db.folders.filter((f) => f.parent_id === id).map((f) => subtreeHeight(f.id)))
}

function addFolder(name: string, parentId: string | null): Folder {
  if (!name.trim()) fail('folder name is required')
  if (parentId && folderDepth(findFolder(parentId)) >= MAX_FOLDER_DEPTH) fail(tooDeep)
  const folder: Folder = { id: nextId('fold'), name, parent_id: parentId, created_at: nowSecs() }
  db.folders.push(folder)
  return folder
}

/** Resolves a path like "Work/Projects", creating what is missing. Segments past the depth cap are ignored. */
function findOrCreateFolder(path: string): Folder {
  const segments = path.split('/').map((s) => s.trim()).filter(Boolean)
  let folder = null as Folder | null
  for (const name of segments.slice(0, MAX_FOLDER_DEPTH)) {
    const parentId: string | null = folder?.id ?? null
    folder = db.folders.find((f) => f.name === name && f.parent_id === parentId) ?? addFolder(name, parentId)
  }
  return folder ?? fail('folder name is required')
}

/** Adding an existing name returns the existing tag. Names are case-sensitive. */
function findOrCreateTag(name: string, color: string): Tag {
  if (!name.trim()) fail('tag name is required')
  const existing = db.tags.find((t) => t.name === name)
  if (existing) return existing
  const tag: Tag = { id: nextId('tag'), name, color, created_at: nowSecs() }
  db.tags.push(tag)
  return tag
}

/** 1-based depth of a folder, walking parent_id up to the root. */
function folderDepth(folder: Folder): number {
  let depth = 1
  let cur: Folder | undefined = folder
  while (cur?.parent_id) {
    depth += 1
    cur = db.folders.find((f) => f.id === cur?.parent_id)
    if (depth > MAX_FOLDER_DEPTH) break
  }
  return depth
}

function liveBookmarks(): Bookmark[] {
  return db.bookmarks.filter((b) => b.deleted_at === null)
}

function matchesSearch(b: Bookmark, search: string): boolean {
  const q = search.toLowerCase()
  return (
    b.title.toLowerCase().includes(q) ||
    b.url.toLowerCase().includes(q) ||
    (b.description ?? '').toLowerCase().includes(q)
  )
}

function counts() {
  const live = liveBookmarks()
  return {
    total: live.length,
    inbox: live.filter((b) => b.folder_id === null).length,
    bin: db.bookmarks.length - live.length,
    broken: live.filter((b) => b.is_broken).length,
  }
}

function addBookmarkRecord(input: {
  url?: unknown
  title?: unknown
  description?: unknown
  folder_id?: unknown
  tag_ids?: unknown
  feed_url?: unknown
}): Bookmark {
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  // Validation mirrors db.rs: blank url/title and script-capable URLs are rejected.
  if (!url) fail('url is required')
  if (/^(javascript|data|vbscript):/i.test(url)) fail('unsafe URL scheme')
  if (!title) fail('title is required')
  const folderId = typeof input.folder_id === 'string' && input.folder_id ? input.folder_id : null
  if (folderId) findFolder(folderId)
  const tagIds = Array.isArray(input.tag_ids) ? (input.tag_ids as string[]) : []
  const ts = nowSecs()
  const bookmark: Bookmark = {
    id: nextId('bm'),
    url,
    title,
    description: typeof input.description === 'string' && input.description.trim() ? input.description.trim() : null,
    // Inline data: URI instead of the DuckDuckGo URL the app passes in, so the
    // test build makes no external requests (see file header).
    favicon_url: FAVICON_DATA_URI,
    cover_url: null,
    feed_url: typeof input.feed_url === 'string' && input.feed_url ? input.feed_url : null,
    folder_id: folderId,
    tags: tagIds.map((id) => db.tags.find((t) => t.id === id)).filter((t): t is Tag => !!t),
    created_at: ts,
    updated_at: ts,
    deleted_at: null,
    is_broken: false,
    last_checked_at: null,
  }
  db.bookmarks.push(bookmark)
  save(db)
  return bookmark
}

// ─── Command dispatch ─────────────────────────────────────────────────────────

type Args = Record<string, unknown> | undefined

export function handleCommand(cmd: string, args: Args): unknown {
  switch (cmd) {
    // ── Reads ──────────────────────────────────────────────────────────────
    case 'get_bookmarks': {
      const folderId = (args?.folderId as string | null) ?? null
      const tagId = (args?.tagId as string | null) ?? null
      const search = (args?.search as string | null) ?? null
      const inboxOnly = (args?.inboxOnly as boolean) ?? false
      const limit = (args?.limit as number) ?? 200
      const offset = (args?.offset as number) ?? 0
      let rows = liveBookmarks()
      if (folderId) rows = rows.filter((b) => b.folder_id === folderId)
      if (tagId) rows = rows.filter((b) => b.tags.some((t) => t.id === tagId))
      if (inboxOnly) rows = rows.filter((b) => b.folder_id === null)
      if (search) rows = rows.filter((b) => matchesSearch(b, search))
      rows = [...rows].sort((a, b) => b.created_at - a.created_at)
      return { items: rows.slice(offset, offset + limit), total: rows.length }
    }
    case 'get_sidebar':
      return {
        // Folder counts leave out binned bookmarks, tag counts include them, as in db.rs.
        folders: db.folders
          .map((f) => ({ ...f, bookmark_count: liveBookmarks().filter((b) => b.folder_id === f.id).length }))
          .sort(byName),
        tags: db.tags
          .map((t) => ({ ...t, bookmark_count: db.bookmarks.filter((b) => b.tags.some((x) => x.id === t.id)).length }))
          .sort(byName),
        counts: counts(),
      }
    case 'get_bin_bookmarks':
      return db.bookmarks
        .filter((b) => b.deleted_at !== null)
        .sort((a, b) => (b.deleted_at ?? 0) - (a.deleted_at ?? 0))
    case 'get_broken_bookmarks':
      return liveBookmarks().filter((b) => b.is_broken)
    case 'related_tags': {
      const tagIds = new Set((args?.tagIds as string[]) ?? [])
      const related = new Map<string, Tag>()
      for (const b of liveBookmarks()) {
        if (b.tags.some((t) => tagIds.has(t.id))) {
          for (const t of b.tags) if (!tagIds.has(t.id)) related.set(t.id, t)
        }
      }
      return [...related.values()]
    }
    case 'find_duplicate_bookmarks': {
      const byUrl = new Map<string, Bookmark[]>()
      for (const b of liveBookmarks()) {
        const arr = byUrl.get(b.url) ?? []
        arr.push(b)
        byUrl.set(b.url, arr)
      }
      return [...byUrl.values()].filter((group) => group.length > 1)
    }
    case 'get_api_token':
      return 'bombadil-local-token'
    case 'neon_status':
      return db.neon
    case 'backup_status':
      return db.backup
    case 'backup_list_folders':
      return [{ id: 'drive-fold-1', name: 'Ferrico Backups' }]

    // ── Bookmark mutations ─────────────────────────────────────────────────
    case 'add_bookmark':
      return addBookmarkRecord((args?.input ?? {}) as Record<string, unknown>)
    case 'delete_bookmark':
      softDelete(findLive(args?.id as string))
      save(db)
      return null
    case 'delete_bookmarks': {
      // Unlike delete_bookmark, unknown and already deleted ids are skipped.
      const ids = new Set((args?.ids as string[]) ?? [])
      for (const b of liveBookmarks()) if (ids.has(b.id)) softDelete(b)
      save(db)
      return null
    }
    case 'restore_bookmark': {
      const b = findBinned(args?.id as string)
      b.updated_at = Math.max(nowSecs(), (b.deleted_at ?? 0) + 1)
      b.deleted_at = null
      save(db)
      return null
    }
    case 'permanently_delete_bookmark':
      findBinned(args?.id as string)
      db.bookmarks = db.bookmarks.filter((b) => b.id !== args?.id)
      save(db)
      return null
    case 'empty_bin':
      db.bookmarks = db.bookmarks.filter((b) => b.deleted_at === null)
      save(db)
      return null
    case 'purge_expired_bin': {
      const days = (args?.days as number) ?? 30
      const cutoff = nowSecs() - days * 86400
      db.bookmarks = db.bookmarks.filter((b) => b.deleted_at === null || b.deleted_at > cutoff)
      save(db)
      return null
    }
    case 'move_bookmark': {
      const b = findLive(args?.id as string)
      const folderId = (args?.folderId as string | null) ?? null
      if (folderId) findFolder(folderId)
      b.folder_id = folderId
      b.updated_at = nowSecs()
      save(db)
      return null
    }
    case 'merge_bookmark_duplicates': {
      const input = (args?.input ?? {}) as { keeper_id?: string; discard_ids?: string[] }
      const keeper = findBookmark(input.keeper_id ?? '')
      for (const id of input.discard_ids ?? []) {
        const discard = db.bookmarks.find((b) => b.id === id)
        if (!discard) continue
        for (const t of discard.tags) {
          if (!keeper.tags.some((k) => k.id === t.id)) keeper.tags.push(t)
        }
        // Discards go to the bin, where they can be restored.
        if (discard.deleted_at === null) softDelete(discard)
      }
      keeper.updated_at = nowSecs()
      save(db)
      return null
    }
    case 'clear_all_data':
      db.bookmarks = []
      db.folders = []
      db.tags = []
      save(db)
      return null

    // ── Folder mutations ───────────────────────────────────────────────────
    case 'add_folder': {
      const folder = addFolder((args?.name as string) ?? '', (args?.parentId as string | null) ?? null)
      save(db)
      return { ...folder, bookmark_count: 0 }
    }
    case 'delete_folder': {
      // The whole subtree goes; its bookmarks move to the inbox.
      const ids = subtreeIds(findFolder(args?.id as string).id)
      for (const b of db.bookmarks) if (b.folder_id && ids.has(b.folder_id)) b.folder_id = null
      db.folders = db.folders.filter((f) => !ids.has(f.id))
      save(db)
      return null
    }
    case 'move_folder': {
      const folder = findFolder(args?.id as string)
      const parentId = (args?.parentId as string | null) ?? null
      if (parentId === folder.id) fail('a folder cannot be its own parent')
      if (parentId) {
        const parent = findFolder(parentId)
        if (subtreeIds(folder.id).has(parentId)) fail('cannot move a folder into one of its own subfolders')
        if (folderDepth(parent) + subtreeHeight(folder.id) > MAX_FOLDER_DEPTH) fail(tooDeep)
      }
      folder.parent_id = parentId
      save(db)
      return null
    }

    // ── Tag mutations ──────────────────────────────────────────────────────
    case 'add_tag': {
      const tag = findOrCreateTag((args?.name as string) ?? '', (args?.color as string) ?? '#bf8b5e')
      save(db)
      return tag
    }
    case 'delete_tag': {
      const id = args?.id as string
      db.tags = db.tags.filter((t) => t.id !== id)
      for (const b of db.bookmarks) b.tags = b.tags.filter((t) => t.id !== id)
      save(db)
      return null
    }

    // ── AI / sorting ───────────────────────────────────────────────────────
    case 'ai_search': {
      const query = typeof args?.query === 'string' ? args.query : ''
      const ids = query ? liveBookmarks().filter((b) => matchesSearch(b, query)).map((b) => b.id) : []
      return {
        reply: ids.length > 0 ? `Found ${ids.length} bookmark(s) matching "${query}".` : `No bookmarks match "${query}".`,
        bookmark_ids: ids,
      }
    }
    case 'suggest_inbox_sort': {
      const bookmarks = (args?.bookmarks as { id: string }[]) ?? []
      const folderNames = (args?.folderNames as string[]) ?? []
      if (folderNames.length === 0) return []
      return bookmarks.map((b) => ({ bookmark_id: b.id, folder_name: folderNames[0] }))
    }
    case 'apply_inbox_sort': {
      const assignments = (args?.assignments as { bookmark_id: string; folder_name: string }[]) ?? []
      let moved = 0
      for (const a of assignments) {
        const folder = findOrCreateFolder(a.folder_name)
        const b = liveBookmarks().find((x) => x.id === a.bookmark_id)
        if (!b) continue
        b.folder_id = folder.id
        b.updated_at = nowSecs()
        moved += 1
      }
      save(db)
      return { moved }
    }
    case 'suggest_duplicate_resolution': {
      const groups = (args?.groups as { group_index: number; bookmarks: { id: string }[] }[]) ?? []
      return groups.map((g) => ({ group_index: g.group_index, keeper_id: g.bookmarks[0]?.id ?? '' }))
    }
    case 'scan_broken_bookmarks':
      return null

    // ── Import / export ────────────────────────────────────────────────────
    case 'export_json':
      return JSON.stringify(liveBookmarks(), null, 2)
    case 'export_csv':
      return ['url,title,description', ...liveBookmarks().map((b) => `${b.url},"${b.title}","${b.description ?? ''}"`)].join('\n')
    case 'export_netscape_html':
      return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n${liveBookmarks()
        .map((b) => `<DT><A HREF="${b.url}">${b.title}</A>`)
        .join('\n')}\n</DL><p>`
    case 'export_opml':
      return `<?xml version="1.0"?>\n<opml version="2.0"><body>\n${liveBookmarks()
        .map((b) => `<outline type="link" htmlUrl="${b.url}" text="${b.title}"/>`)
        .join('\n')}\n</body></opml>`
    case 'import_json':
    case 'import_netscape_html':
    case 'import_opml': {
      const text = (args?.json as string) ?? (args?.html as string) ?? (args?.xml as string) ?? ''
      const errors: string[] = []
      let imported = 0
      let candidates: { url: string; title: string }[] = []
      if (cmd === 'import_json') {
        try {
          const parsed = JSON.parse(text) as unknown
          const arr = Array.isArray(parsed)
            ? parsed
            : Array.isArray((parsed as { bookmarks?: unknown[] })?.bookmarks)
              ? (parsed as { bookmarks: unknown[] }).bookmarks
              : []
          candidates = arr
            .map((x) => x as { url?: string; title?: string })
            .filter((x) => typeof x.url === 'string' && x.url)
            .map((x) => ({ url: x.url as string, title: typeof x.title === 'string' && x.title ? x.title : (x.url as string) }))
        } catch (e) {
          errors.push(`Row 1: invalid JSON (${e instanceof Error ? e.message : String(e)})`)
        }
      } else {
        const attr = cmd === 'import_opml' ? 'htmlUrl' : 'HREF'
        const re = new RegExp(`${attr}="([^"]+)"[^>]*>([^<]*)`, 'g')
        let m: RegExpExecArray | null
        while ((m = re.exec(text)) !== null) {
          candidates.push({ url: m[1], title: m[2].trim() || m[1] })
        }
      }
      candidates.forEach((c, i) => {
        try {
          addBookmarkRecord({ url: c.url, title: c.title })
          imported += 1
        } catch (e) {
          errors.push(`Row ${i + 1}: ${e instanceof Error ? e.message : String(e)}`)
        }
      })
      return { imported, errors }
    }
    case 'import_bookmarks': {
      const inputs = (args?.inputs as { url?: string; title?: string; description?: string | null; folder_name?: string | null; tag_names?: string | null }[]) ?? []
      const errors: string[] = []
      let imported = 0
      inputs.forEach((input, i) => {
        try {
          const folderId = input.folder_name ? findOrCreateFolder(input.folder_name).id : null
          const tagIds = (input.tag_names ?? '')
            .split(/[,;]/)
            .map((name) => name.trim())
            .filter(Boolean)
            .map((name) => findOrCreateTag(name, '#6366f1').id)
          addBookmarkRecord({ url: input.url, title: input.title, description: input.description, folder_id: folderId, tag_ids: tagIds })
          imported += 1
        } catch (e) {
          errors.push(`Row ${i + 1}: ${e instanceof Error ? e.message : String(e)}`)
        }
      })
      save(db)
      return { imported, errors }
    }
    case 'pick_import_file':
    case 'pick_csv_file':
      return null
    case 'read_text_file':
      return 'url,title\nhttps://example.com,Example\n'
    case 'suggest_csv_mapping': {
      const headers = (args?.headers as string[]) ?? []
      const find = (...names: string[]) => headers.find((h) => names.some((n) => h.toLowerCase() === n)) ?? null
      return {
        url: find('url', 'uri', 'link', 'href'),
        title: find('title', 'name', 'text'),
        description: find('description', 'note', 'notes', 'comment'),
        favicon_url: find('favicon_url', 'favicon', 'icon'),
        feed_url: find('feed_url', 'feed'),
        folder_name: find('folder_name', 'folder'),
        tag_names: find('tag_names', 'tags', 'tag'),
      }
    }

    // ── Neon sync ──────────────────────────────────────────────────────────
    case 'neon_set_config': {
      db.neon = {
        ...db.neon,
        configured: true,
        host: (args?.host as string) || null,
        dbname: (args?.dbname as string) || 'ferrico',
        user: (args?.user as string) || null,
      }
      save(db)
      return db.neon
    }
    case 'neon_set_enabled':
      db.neon = { ...db.neon, enabled: (args?.enabled as boolean) ?? false, configured: true }
      save(db)
      return db.neon
    case 'neon_set_interval':
      db.neon = { ...db.neon, interval_min: (args?.intervalMin as number) ?? db.neon.interval_min }
      save(db)
      return db.neon
    case 'neon_sync_now':
      db.neon = { ...db.neon, last_sync: nowSecs(), last_seq: db.neon.last_seq + 1 }
      save(db)
      return db.neon
    case 'neon_disconnect':
      db.neon = defaultNeon()
      save(db)
      return db.neon
    case 'neon_test_connection':
    case 'neon_flush':
      return null

    // ── Google Drive backup ────────────────────────────────────────────────
    case 'backup_set_credentials':
      db.backup = { ...db.backup, has_credentials: true }
      save(db)
      return db.backup
    case 'backup_connect':
      db.backup = { ...db.backup, connected: true, account_email: 'bombadil@example.com' }
      save(db)
      return db.backup
    case 'backup_disconnect':
      db.backup = { ...db.backup, connected: false, account_email: null }
      save(db)
      return db.backup
    case 'backup_select_folder':
      db.backup = {
        ...db.backup,
        folder_id: (args?.folderId as string) ?? null,
        folder_name: (args?.folderName as string) ?? null,
      }
      save(db)
      return db.backup
    case 'backup_create_folder':
      return { id: nextId('drive-fold'), name: (args?.name as string) ?? 'Ferrico Backups' }
    case 'backup_export_now':
    case 'backup_restore_from_drive':
      db.backup = { ...db.backup, last_sync: new Date().toISOString() }
      save(db)
      return db.backup
    case 'backup_export_pairing':
      return 'BOMBADIL-PAIRING-CODE-0001'
    case 'backup_import_pairing':
      db.neon = { ...db.neon, configured: true, enabled: true }
      save(db)
      return db.neon

    // ── Misc ───────────────────────────────────────────────────────────────
    case 'open_url':
      // Deliberately does not navigate: the test must stay on the app.
      return null

    default:
      // A command the fake does not model: resolve, but log an error so that the
      // noConsoleErrors property fails and the gap gets noticed.
      console.error(`[bombadil mock] unhandled command: ${cmd}`)
      return null
  }
}
