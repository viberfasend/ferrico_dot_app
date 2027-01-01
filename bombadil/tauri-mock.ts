/**
 * Installs the fake Tauri backend before any application code runs.
 *
 * Imported first by ./main.tsx (ES module evaluation order guarantees this
 * module body runs before src/main.tsx renders the app). `invoke` and `listen`
 * from @tauri-apps/api read `window.__TAURI_INTERNALS__` at call time, so
 * installing the mock here is enough — the app's own imports stay untouched.
 *
 * - mockWindows provides the window/webview metadata that
 *   `getCurrentWebviewWindow()` (used by ImportModal's drag-and-drop listener)
 *   reads.
 * - mockIPC routes every `invoke` to ./fake-backend.ts and, with
 *   shouldMockEvents, answers `plugin:event|listen`/`unlisten` so the app's
 *   event subscriptions (bookmark-added, cover-updated, backup sync, …)
 *   resolve instead of logging console errors.
 */
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { handleCommand } from './fake-backend'

mockWindows('main')
mockIPC((cmd, args) => handleCommand(cmd, args as Record<string, unknown> | undefined), {
  shouldMockEvents: true,
})
