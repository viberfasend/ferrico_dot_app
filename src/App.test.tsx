import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import App, { setListCacheEntry } from './App'
import { makeBookmark, makeFolder } from './test-utils'
import type { Bookmark, SidebarData } from './types'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('./events', () => ({
  subscribeToBookmarkAdded: vi.fn().mockResolvedValue(() => {}),
  subscribeToHealthCheckProgress: vi.fn().mockResolvedValue(() => {}),
  subscribeToCoverUpdated: vi.fn().mockResolvedValue(() => {}),
  subscribeToBackupSync: vi.fn().mockResolvedValue(() => {}),
}))

// happy-dom returns 0 for clientHeight, which would make the virtualizer render
// zero items — mock it to render every row (see BookmarkList.test.tsx). With
// every row "visible", the list is immediately near its end, which is what
// drives the load-more path in these tests.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => ({
    getTotalSize: () => Array.from({ length: count }, (_, i) => estimateSize(i)).reduce((a, b) => a + b, 0),
    getVirtualItems: () => Array.from({ length: count }, (_, i) => ({
      key: i,
      index: i,
      start: Array.from({ length: i }, (_, j) => estimateSize(j)).reduce((a, b) => a + b, 0),
      size: estimateSize(i),
    })),
    measureElement: () => {},
  }),
}))

import { invoke } from '@tauri-apps/api/core'

// Mirrors BOOKMARKS_PAGE_SIZE in App.tsx.
const PAGE = 200

function makeSidebar(total: number): SidebarData {
  return { folders: [], tags: [], counts: { total, inbox: 0, bin: 0, broken: 0 } }
}

function page(items: Bookmark[], total: number) {
  return { items, total }
}

describe('App bookmark pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
  })

  it('fetches page 1 with limit/offset, then appends the next page when the list nears its end', async () => {
    const first = Array.from({ length: PAGE }, (_, i) =>
      makeBookmark({ id: `p1-${i}`, title: `First ${i}`, url: `https://a.example.com/${i}` }),
    )
    const second = Array.from({ length: 50 }, (_, i) =>
      makeBookmark({ id: `p2-${i}`, title: `Second ${i}`, url: `https://b.example.com/${i}` }),
    )
    vi.mocked(invoke).mockImplementation((cmd: string, args?: any) => {
      if (cmd === 'get_bookmarks') {
        const offset: number = args?.offset ?? 0
        return Promise.resolve(offset === 0 ? page(first, 250) : page(second, 250))
      }
      if (cmd === 'get_sidebar') return Promise.resolve(makeSidebar(250))
      return Promise.resolve(null)
    })

    render(<App />)
    await screen.findByText('First 0')
    expect(invoke).toHaveBeenCalledWith('get_bookmarks', {
      folderId: null,
      tagId: null,
      search: null,
      inboxOnly: false,
      limit: PAGE,
      offset: 0,
    })
    // Every row is "visible" in the test virtualizer, so the list is within the
    // load-more threshold of the end → App requests page 2 at offset = loaded.
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('get_bookmarks', expect.objectContaining({ limit: PAGE, offset: PAGE }))
    })
    // Page 2 rows are appended to the loaded list.
    expect(await screen.findByText('Second 49')).toBeInTheDocument()
  })

  it('does not request further pages once everything is loaded', async () => {
    const all = Array.from({ length: 5 }, (_, i) =>
      makeBookmark({ id: `bm-${i}`, title: `Only ${i}`, url: `https://c.example.com/${i}` }),
    )
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === 'get_bookmarks') return Promise.resolve(page(all, all.length))
      if (cmd === 'get_sidebar') return Promise.resolve(makeSidebar(all.length))
      return Promise.resolve(null)
    })

    render(<App />)
    await screen.findByText('Only 0')
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('get_bookmarks', expect.objectContaining({ limit: PAGE, offset: 0 }))
    })
    // total == loaded → hasMore is false → exactly one get_bookmarks call.
    const calls = vi.mocked(invoke).mock.calls.filter((c) => c[0] === 'get_bookmarks')
    expect(calls).toHaveLength(1)
  })

  // Folder view whose rows are unrelated to the "all" list's.
  const inFolder = [makeBookmark({ id: 'f-1', title: 'In folder', url: 'https://f.example.com' })]
  const folderSidebar: SidebarData = {
    ...makeSidebar(250),
    folders: [{ id: 'folder-1', name: 'Work', parent_id: null, created_at: 0 }],
  }

  it('drops a next page that arrives after the selection changed', async () => {
    const first = Array.from({ length: PAGE }, (_, i) =>
      makeBookmark({ id: `p1-${i}`, title: `First ${i}`, url: `https://a.example.com/${i}` }),
    )
    let resolveSecond!: (p: ReturnType<typeof page>) => void
    vi.mocked(invoke).mockImplementation((cmd: string, args?: any) => {
      if (cmd === 'get_bookmarks') {
        if (args.folderId) return Promise.resolve(page(inFolder, 1))
        if (args.offset === 0) return Promise.resolve(page(first, 250))
        return new Promise((resolve) => { resolveSecond = resolve })
      }
      if (cmd === 'get_sidebar') return Promise.resolve(folderSidebar)
      return Promise.resolve(null)
    })

    render(<App />)
    await screen.findByText('First 0')
    await waitFor(() => expect(resolveSecond).toBeDefined())
    fireEvent.click(screen.getByText('Work'))
    await screen.findByText('In folder')

    await act(async () => {
      resolveSecond(page([makeBookmark({ id: 'late', title: 'Late row', url: 'https://l.example.com' })], 250))
    })
    expect(screen.queryByText('Late row')).not.toBeInTheDocument()
    expect(screen.getByText('In folder')).toBeInTheDocument()
  })

  it('does not page a newly selected view before its first page arrives', async () => {
    const first = Array.from({ length: PAGE }, (_, i) =>
      makeBookmark({ id: `p1-${i}`, title: `First ${i}`, url: `https://a.example.com/${i}` }),
    )
    vi.mocked(invoke).mockImplementation((cmd: string, args?: any) => {
      if (cmd === 'get_bookmarks') {
        // The folder never answers. Page 2 of "all" fails, so no fetch is in
        // flight that would hold back the next one by itself.
        if (args.folderId) return new Promise(() => {})
        if (args.offset > 0) return Promise.reject(new Error('page 2 failed'))
        return Promise.resolve(page(first, 250))
      }
      if (cmd === 'get_sidebar') return Promise.resolve(folderSidebar)
      return Promise.resolve(null)
    })

    render(<App />)
    await screen.findByText('First 0')
    await act(async () => { fireEvent.click(screen.getByText('Work')) })

    const folderOffsets = vi.mocked(invoke).mock.calls
      .filter(([cmd, args]) => cmd === 'get_bookmarks' && (args as any).folderId)
      .map(([, args]) => (args as any).offset)
    expect(folderOffsets).toEqual([0])
  })

  it('keeps paging while no loaded row matches the AI filter', async () => {
    const first = Array.from({ length: PAGE }, (_, i) =>
      makeBookmark({ id: `p1-${i}`, title: `First ${i}`, url: `https://a.example.com/${i}` }),
    )
    const match = makeBookmark({ id: 'deep', title: 'Deep match', url: 'https://d.example.com' })
    let aiDone = false
    vi.mocked(invoke).mockImplementation((cmd: string, args?: any) => {
      if (cmd === 'get_bookmarks') {
        if (args.offset === 0) return Promise.resolve(page(first, PAGE + 1))
        // Page 2 only succeeds once the AI filter is on, so the list can't have
        // loaded it by itself beforehand.
        return aiDone ? Promise.resolve(page([match], PAGE + 1)) : Promise.reject(new Error('not yet'))
      }
      if (cmd === 'get_sidebar') return Promise.resolve(makeSidebar(PAGE + 1))
      if (cmd === 'ai_search') {
        aiDone = true
        return Promise.resolve({ reply: 'Found one', bookmark_ids: ['deep'] })
      }
      return Promise.resolve(null)
    })

    render(<App />)
    await screen.findByText('First 0')
    fireEvent.click(screen.getByRole('button', { name: /AI/ }))
    const input = await screen.findByLabelText('AI search input')
    fireEvent.change(input, { target: { value: 'deep' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText('Deep match')).toBeInTheDocument()
    expect(screen.queryByText('First 0')).not.toBeInTheDocument()
  })

  it('drops a first page that arrives after the selection changed', async () => {
    let resolveAll!: (p: ReturnType<typeof page>) => void
    vi.mocked(invoke).mockImplementation((cmd: string, args?: any) => {
      if (cmd === 'get_bookmarks') {
        if (args.folderId) return Promise.resolve(page(inFolder, 1))
        return new Promise((resolve) => { resolveAll = resolve })
      }
      if (cmd === 'get_sidebar') return Promise.resolve(folderSidebar)
      return Promise.resolve(null)
    })

    render(<App />)
    fireEvent.click(await screen.findByText('Work'))
    await screen.findByText('In folder')

    await act(async () => {
      resolveAll(page([makeBookmark({ id: 'late', title: 'Late row', url: 'https://l.example.com' })], 1))
    })
    expect(screen.queryByText('Late row')).not.toBeInTheDocument()
    expect(screen.getByText('In folder')).toBeInTheDocument()
  })
})

function rows(n: number): Bookmark[] {
  return Array.from({ length: n }, (_, i) => makeBookmark({ id: `bm-${i}`, title: `B${i}` }))
}

describe('App folder deletion', () => {
  it('leaves the view of a folder that vanished in the backend', async () => {
    vi.clearAllMocks()
    localStorage.clear()
    let folders = [makeFolder({ id: 'work', name: 'Work' })]
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === 'get_bookmarks') return Promise.resolve(page([], 0))
      if (cmd === 'get_sidebar') return Promise.resolve({ ...makeSidebar(0), folders })
      if (cmd === 'clear_all_data') folders = []
      return Promise.resolve(null)
    })

    render(<App />)
    fireEvent.click(await screen.findByText('Work'))
    await screen.findByRole('heading', { level: 1, name: 'Work' })
    fireEvent.click(screen.getByText('Settings'))
    fireEvent.click(await screen.findByText('Clear all data…'))
    fireEvent.click(await screen.findByText('Yes, delete everything'))

    await screen.findByRole('heading', { level: 1, name: 'All Bookmarks' })
  })

  it('leaves the view of a subfolder when its parent is deleted', async () => {
    vi.clearAllMocks()
    localStorage.clear()
    let folders = [
      makeFolder({ id: 'work', name: 'Work' }),
      makeFolder({ id: 'projects', name: 'Projects', parent_id: 'work' }),
    ]
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === 'get_bookmarks') return Promise.resolve(page([], 0))
      if (cmd === 'get_sidebar') return Promise.resolve({ ...makeSidebar(0), folders })
      if (cmd === 'delete_folder') folders = [] // the backend deletes the whole subtree
      return Promise.resolve(null)
    })

    render(<App />)
    fireEvent.click(await screen.findByText('Projects'))
    await screen.findByRole('heading', { level: 1, name: 'Projects' })
    fireEvent.contextMenu(screen.getByText('Work'))
    fireEvent.click(await screen.findByText('Delete Folder'))

    await screen.findByRole('heading', { level: 1, name: 'All Bookmarks' })
    expect(invoke).toHaveBeenCalledWith('delete_folder', { id: 'work' })
  })
})

describe('setListCacheEntry (list cache LRU)', () => {
  it('caches rows for a non-search view', () => {
    const cache = new Map<string, Bookmark[]>()
    setListCacheEntry(cache, 'all|', rows(2), '')
    expect(cache.get('all|')).toHaveLength(2)
  })

  it('never caches search-result views (non-empty search)', () => {
    const cache = new Map<string, Bookmark[]>()
    setListCacheEntry(cache, 'all|rust', rows(5), 'rust')
    setListCacheEntry(cache, 'folder:1|docker', rows(3), 'docker')
    expect(cache.size).toBe(0)
    expect(cache.has('all|rust')).toBe(false)
    expect(cache.has('folder:1|docker')).toBe(false)
  })

  it('evicts the least-recently-used entry once size exceeds 8', () => {
    const cache = new Map<string, Bookmark[]>()
    for (let i = 0; i < 8; i++) setListCacheEntry(cache, `k${i}|`, rows(1), '')
    expect(cache.size).toBe(8)

    setListCacheEntry(cache, 'k8|', rows(1), '')
    expect(cache.size).toBe(8)
    expect(cache.has('k0|')).toBe(false) // oldest evicted
    expect(cache.has('k8|')).toBe(true)
  })

  it('re-setting an existing key refreshes its recency and value', () => {
    const cache = new Map<string, Bookmark[]>()
    for (let i = 0; i < 8; i++) setListCacheEntry(cache, `k${i}|`, rows(1), '')

    setListCacheEntry(cache, 'k0|', rows(9), '') // touch k0 → most-recently-used
    setListCacheEntry(cache, 'k8|', rows(1), '') // evicts k1, not k0

    expect(cache.size).toBe(8)
    expect(cache.get('k0|')).toHaveLength(9) // updated value kept
    expect(cache.has('k0|')).toBe(true)
    expect(cache.has('k1|')).toBe(false) // now the oldest
  })

  it('search skips do not count toward the LRU bound', () => {
    const cache = new Map<string, Bookmark[]>()
    for (let i = 0; i < 20; i++) setListCacheEntry(cache, `all|q${i}`, rows(1), `q${i}`)
    expect(cache.size).toBe(0)
    setListCacheEntry(cache, 'all|', rows(1), '')
    expect(cache.size).toBe(1)
  })
})
