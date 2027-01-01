// Bombadil browser-test entry point.
//
// The import order is load-bearing: ./tauri-mock installs the fake Tauri
// backend (window.__TAURI_INTERNALS__) before src/main.tsx evaluates and
// renders the app, whose first act is a batch of `invoke`/`listen` calls.
import './tauri-mock'
import '../src/main'
