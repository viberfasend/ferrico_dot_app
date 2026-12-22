// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  extractSection,
  missingAssets,
  nextVersion,
  parseCommit,
  plan,
  prepare,
} from './release.mjs'

const SCRIPT = resolve(process.cwd(), 'scripts/release.mjs')
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GITHUB_OUTPUT: '',
}

const repos = []
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8' })
}

function commit(dir, ...messages) {
  const message = messages.flatMap((m) => ['-m', m])
  git(dir, 'commit', '--allow-empty', '-q', ...message)
}

/** A throwaway repo with every version file, tagged v<version>. */
function makeRepo(version = '0.18.2') {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  repos.push(dir)
  const files = {
    'package.json': `{\n  "name": "ferrico",\n  "version": "${version}"\n}\n`,
    'src-tauri/tauri.conf.json': `{\n  "version": "${version}",\n  "x": "\\u2014"\n}\n`,
    'src-tauri/Cargo.toml': `[package]\nname = "ferrico"\nversion = "${version}"\n\n[dependencies]\nserde = { version = "1" }\n`,
    'src-tauri/Cargo.lock': `[[package]]\nname = "dirs"\nversion = "6.0.0"\n\n[[package]]\nname = "ferrico"\nversion = "${version}"\n`,
    'CHANGELOG.md': `# Changelog\n\n## [${version}] - 2026-11-18\n\n### Bug Fixes\n\n- old fix\n`,
  }
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), content)
  }
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '.')
  commit(dir, `chore(release): v${version}`)
  git(dir, 'tag', `v${version}`)
  return dir
}

const read = (dir, file) => readFileSync(join(dir, file), 'utf8')

describe('version bumps', () => {
  const next = (current, subject, body, bump) =>
    nextVersion(current, [parseCommit(subject, body)], bump)

  it('maps commit types to bumps', () => {
    expect(next('1.2.3', 'fix: a')).toBe('1.2.4')
    expect(next('1.2.3', 'perf(grid): a')).toBe('1.2.4')
    expect(next('1.2.3', 'feat(search): a')).toBe('1.3.0')
    expect(next('1.2.3', 'feat!: a')).toBe('2.0.0')
    expect(next('1.2.3', 'refactor: a', 'BREAKING-CHANGE: b')).toBe('2.0.0')
  })

  it('keeps breaking changes on 0.x to a minor bump', () => {
    expect(next('0.18.2', 'feat(db)!: a')).toBe('0.19.0')
    expect(next('0.18.2', 'fix: a', 'why\n\nBREAKING CHANGE: b')).toBe('0.19.0')
    expect(next('0.18.2', 'fix: a', '', 'major')).toBe('1.0.0')
  })

  it('refuses when nothing is user-facing, unless a bump is set', () => {
    expect(() => next('0.18.2', 'chore: a')).toThrow(/Nothing to release/)
    expect(() => next('0.18.2', 'docs: mentions BREAKING CHANGE: in passing')).toThrow()
    expect(next('0.18.2', 'chore: a', '', 'patch')).toBe('0.18.3')
  })
})

describe('prepare, against a real repo', () => {
  it('writes every version file and a section, breaking changes first', () => {
    const dir = makeRepo()
    commit(dir, 'feat(search): fuzzy matching (#12)')
    commit(dir, 'fix: crash on import', 'Long body.\n\nWith several lines.')
    commit(dir, 'refactor(db): new layout', 'Body.\n\nBREAKING CHANGE: re-import needed')
    commit(dir, 'chore: tidy')

    expect(prepare(dir, 'auto', '2026-12-22').version).toBe('0.19.0')

    expect(read(dir, 'package.json')).toContain('"version": "0.19.0"')
    expect(read(dir, 'src-tauri/tauri.conf.json')).toBe(
      '{\n  "version": "0.19.0",\n  "x": "\\u2014"\n}\n',
    )
    expect(read(dir, 'src-tauri/Cargo.toml')).toContain('version = "0.19.0"\n\n[dependencies]')
    expect(read(dir, 'src-tauri/Cargo.toml')).toContain('serde = { version = "1" }')
    expect(read(dir, 'src-tauri/Cargo.lock')).toContain('name = "dirs"\nversion = "6.0.0"')
    expect(read(dir, 'src-tauri/Cargo.lock')).toContain('name = "ferrico"\nversion = "0.19.0"')
    expect(read(dir, 'CHANGELOG.md')).toBe(
      '# Changelog\n\n## [0.19.0] - 2026-12-22\n\n' +
        '### Breaking Changes\n\n- new layout\n\n' +
        '### Features\n\n- fuzzy matching (#12)\n\n' +
        '### Bug Fixes\n\n- crash on import\n\n\n' +
        '## [0.18.2] - 2026-11-18\n\n### Bug Fixes\n\n- old fix\n',
    )
  })

  it('changes nothing when nothing is releasable', () => {
    const dir = makeRepo()
    commit(dir, 'docs: readme')
    expect(() => prepare(dir)).toThrow(/Nothing to release/)
    expect(git(dir, 'status', '--porcelain')).toBe('')
  })

  it('refuses while a merged version is not released yet', () => {
    const dir = makeRepo()
    commit(dir, 'feat: a')
    prepare(dir)
    git(dir, 'add', '.')
    commit(dir, 'chore(release): 0.19.0')
    expect(() => prepare(dir)).toThrow(/run the "Release" workflow/)
  })
})

describe('plan', () => {
  const head = (dir) => git(dir, 'rev-parse', 'HEAD').trim()
  const push = (dir, before) => plan(dir, { eventName: 'push', before, sha: head(dir) })
  const dispatch = (dir) => plan(dir, { eventName: 'workflow_dispatch' })

  /** A repo with a merged release commit, and the SHA main had before it. */
  function releaseCommit(subject = 'chore(release): 0.19.0') {
    const dir = makeRepo()
    commit(dir, 'feat: a')
    const before = head(dir)
    prepare(dir)
    git(dir, 'add', '.')
    commit(dir, subject)
    return { dir, before }
  }

  it('releases a release commit, with or without a PR number', () => {
    for (const subject of ['chore(release): 0.19.0', 'chore(release): 0.19.0 (#140)']) {
      const { dir, before } = releaseCommit(subject)
      expect(push(dir, before)).toEqual({ version: '0.19.0', release: true })
    }
  })

  it('finds the release commit under an extra changelog edit', () => {
    const { dir, before } = releaseCommit()
    commit(dir, 'docs(release): edit changelog')
    expect(push(dir, before).release).toBe(true)
  })

  it('ignores a release commit of another version', () => {
    const { dir, before } = releaseCommit('chore(release): 0.19.01')
    expect(push(dir, before).release).toBe(false)
  })

  it('does not release on an unrelated push after a failed release', () => {
    const { dir } = releaseCommit()
    const before = head(dir)
    commit(dir, 'fix: the release build')
    expect(push(dir, before).release).toBe(false)
    expect(dispatch(dir).release).toBe(true)
  })

  it('looks at the head commit only when "before" is no use', () => {
    const { dir } = releaseCommit()
    const unknown = ['', undefined, '0'.repeat(40), 'f'.repeat(40)]
    for (const before of unknown) expect(push(dir, before).release).toBe(true)
    commit(dir, 'docs(release): edit changelog')
    for (const before of unknown) expect(push(dir, before).release).toBe(false)
  })

  it('never releases a tagged version again', () => {
    const dir = makeRepo()
    expect(push(dir).release).toBe(false)
    expect(dispatch(dir).release).toBe(false)
  })

  it('fails when the version files disagree', () => {
    const dir = makeRepo()
    writeFileSync(join(dir, 'src-tauri/Cargo.toml'), 'version = "0.1.0"\n')
    expect(() => push(dir)).toThrow(/Cargo\.toml says 0\.1\.0/)
  })
})

describe('release notes and packages', () => {
  const changelog = '# Changelog\n\n## [0.19.0] - d\n\n- new\n\n\n## [0.18.1] - d\n\n\n## [0.18.0] - d\n\n- old\n'

  it('extracts one section', () => {
    expect(extractSection(changelog, '0.19.0')).toBe('- new')
    expect(extractSection(changelog, '0.18.1')).toBe('')
    expect(extractSection(changelog, '0.18.0')).toBe('- old')
    expect(() => extractSection(changelog, '0.18')).toThrow(/no section/)
  })

  // The asset list of the published v0.18.2 release.
  const published = [
    'control.tar.gz',
    'data.tar.gz',
    'ferrico-0.18.2-1.x86_64.rpm',
    'ferrico_0.18.2_amd64.AppImage',
    'ferrico_0.18.2_amd64.deb',
    'ferrico_0.18.2_android_app-arm-release.apk',
    'ferrico_0.18.2_android_app-arm64-release.apk',
    'ferrico_0.18.2_universal.dmg',
    'ferrico_0.18.2_x64-setup.exe',
    'ferrico_0.18.2_x64_en-US.msi',
  ]

  it('accepts a complete set and names what is missing', () => {
    expect(missingAssets('0.18.2', published)).toEqual([])
    const noApk = published.filter((n) => !n.endsWith('.apk'))
    expect(missingAssets('0.18.2', noApk)).toHaveLength(2)
    expect(missingAssets('0.19.0', published)).toHaveLength(8)
  })

  it('reports errors as a workflow annotation on the command line', () => {
    const dir = makeRepo()
    expect(() =>
      execFileSync('node', [SCRIPT, 'prepare'], { cwd: dir, env: ENV, stdio: 'pipe' }),
    ).toThrow(/::error::Nothing to release/)
  })
})
