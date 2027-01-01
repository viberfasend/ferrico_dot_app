/**
 * Vite config for the Bombadil browser-test build.
 *
 * Produces the same app as the regular build, with two differences:
 * 1. the HTML entry loads /bombadil/main.tsx instead of /src/main.tsx, which
 *    installs the fake Tauri backend (./tauri-mock.ts) before the app starts;
 * 2. the <link rel="icon" href="/vite.svg"> tag is dropped — this repo has no
 *    public/ directory, so the request would 404 and trip Bombadil's default
 *    "no HTTP error codes" property.
 *
 * Output goes to dist/bombadil (covered by the existing `dist/` gitignore
 * entry) and is served with `vite preview --config bombadil/vite.config.ts`.
 *
 * Run from the repository root (npm/bun scripts do this automatically):
 *   vite build --config bombadil/vite.config.ts
 */
import { defineConfig, mergeConfig, type Plugin } from 'vite'
import baseConfig from '../vite.config.ts'

const bombadilEntry: Plugin = {
  name: 'bombadil-entry',
  transformIndexHtml: {
    // 'pre' so the entry swap happens before Vite crawls the HTML for module
    // scripts — a default-order hook runs too late and the mock would be left
    // out of the bundle.
    order: 'pre',
    handler(html) {
      return html
        .replace('/src/main.tsx', '/bombadil/main.tsx')
        .replace(/\s*<link rel="icon"[^>]*>/, '')
    },
  },
}

export default mergeConfig(
  baseConfig,
  defineConfig({
    plugins: [bombadilEntry],
    build: {
      outDir: 'dist/bombadil',
    },
  }),
)
