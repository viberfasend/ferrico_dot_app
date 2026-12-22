#!/usr/bin/env node
// Version and CHANGELOG logic for the Release PR and Release workflows.
// Plain Node, no dependencies. See docs/releasing.md.
//
//   node scripts/release.mjs prepare         bump files + CHANGELOG (env BUMP)
//   node scripts/release.mjs plan            is this commit a release? (env EVENT_NAME, BEFORE, SHA)
//   node scripts/release.mjs notes X.Y.Z     print that version's CHANGELOG section
//   node scripts/release.mjs check-assets X.Y.Z DIR

import { execFileSync } from 'node:child_process'
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const BUMPS = ['patch', 'minor', 'major']

// ── Commits ──────────────────────────────────────────────────────────────────

export function parseCommit(subject, body = '') {
  const header = /^([a-z]+)(\([^)]*\))?(!)?:\s*(.*)$/.exec(subject)
  return {
    type: header?.[1] ?? '',
    description: header?.[4] ?? subject,
    breaking: Boolean(header?.[3]) || /^BREAKING[ -]CHANGE: /m.test(body),
  }
}

/** The bump the commits ask for, or null when nothing is user-facing. */
export function detectBump(commits) {
  if (commits.some((c) => c.breaking)) return 'major'
  if (commits.some((c) => c.type === 'feat')) return 'minor'
  if (commits.some((c) => c.type === 'fix' || c.type === 'perf')) return 'patch'
  return null
}

export function nextVersion(current, commits, requested = 'auto') {
  const [major, minor, patch] = current.split('.').map(Number)
  let bump = requested
  if (requested === 'auto') {
    bump = detectBump(commits)
    if (!bump) {
      throw new Error(
        `Nothing to release: no feat, fix, perf or breaking commit since v${current}. ` +
          'Set "bump" to patch, minor or major to release anyway.',
      )
    }
    // On 0.x a breaking change is a minor bump. 1.0.0 only via bump: major.
    if (bump === 'major' && major === 0) bump = 'minor'
  }
  if (!BUMPS.includes(bump)) throw new Error(`Unknown bump "${requested}".`)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

// ── CHANGELOG ────────────────────────────────────────────────────────────────

export function renderSection(version, date, commits) {
  const groups = [
    ['Breaking Changes', (c) => c.breaking],
    ['Features', (c) => !c.breaking && c.type === 'feat'],
    ['Bug Fixes', (c) => !c.breaking && c.type === 'fix'],
    ['Performance', (c) => !c.breaking && c.type === 'perf'],
  ]
  const parts = [`## [${version}] - ${date}`]
  for (const [title, match] of groups) {
    const lines = commits.filter(match).map((c) => `- ${c.description}`)
    if (lines.length) parts.push(`### ${title}\n\n${lines.join('\n')}`)
  }
  return parts.join('\n\n')
}

export function insertSection(changelog, section) {
  const at = changelog.search(/^## /m)
  if (at === -1) return `${changelog.trimEnd()}\n\n${section}\n`
  return `${changelog.slice(0, at)}${section}\n\n\n${changelog.slice(at)}`
}

/** The body of a version's section, without its heading. */
export function extractSection(changelog, version) {
  const lines = changelog.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`))
  if (start === -1) throw new Error(`CHANGELOG.md has no section for ${version}.`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  return rest.slice(0, end === -1 ? rest.length : end).join('\n').trim()
}

// ── Files that carry the version ─────────────────────────────────────────────

const JSON_VERSION = /^( {2}"version": ")([^"]*)(")/m
const TOML_VERSION = /^(version = ")([^"]*)(")/m
const LOCK_VERSION = /(^name = "ferrico"\nversion = ")([^"]*)(")/m

// extension/manifest.json is versioned on its own and is not listed here.
export const VERSION_FILES = [
  ['package.json', JSON_VERSION],
  ['src-tauri/tauri.conf.json', JSON_VERSION],
  ['src-tauri/Cargo.toml', TOML_VERSION],
  ['src-tauri/Cargo.lock', LOCK_VERSION],
]

function match(cwd, file, pattern) {
  const text = readFileSync(join(cwd, file), 'utf8')
  const found = pattern.exec(text)
  if (!found) throw new Error(`No version found in ${file}.`)
  return { text, version: found[2] }
}

export function readVersion(cwd) {
  return match(cwd, 'package.json', JSON_VERSION).version
}

export function writeVersion(cwd, version) {
  for (const [file, pattern] of VERSION_FILES) {
    const { text } = match(cwd, file, pattern)
    writeFileSync(join(cwd, file), text.replace(pattern, `$1${version}$3`))
  }
}

// ── Git ──────────────────────────────────────────────────────────────────────

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

/** Highest vX.Y.Z tag reachable from HEAD, without the "v". */
export function lastVersionTag(cwd) {
  const tags = git(cwd, 'tag', '--merged', 'HEAD', '--list', 'v*', '--sort=-v:refname')
  const tag = tags.split('\n').find((t) => /^v\d+\.\d+\.\d+$/.test(t))
  return tag?.slice(1) ?? null
}

export function commitsSince(cwd, version) {
  const range = version ? `v${version}..HEAD` : 'HEAD'
  return git(cwd, 'log', range, '--pretty=format:%s%x1f%b%x1e')
    .split('\x1e')
    .map((entry) => entry.replace(/^\n+|\n+$/g, '').split('\x1f'))
    .filter(([subject]) => subject && !subject.startsWith('Merge '))
    .map(([subject, body]) => parseCommit(subject, body))
}

// ── Commands ─────────────────────────────────────────────────────────────────

export function prepare(cwd, requested = 'auto', date = new Date().toISOString().slice(0, 10)) {
  const manifest = readVersion(cwd)
  const last = lastVersionTag(cwd)
  // A version ahead of the last tag was merged but never published. Preparing
  // again would add a second section for it.
  if (last && manifest !== last) {
    throw new Error(
      `package.json says ${manifest} but the last tag is v${last}. ` +
        `If ${manifest} was merged but not released, run the "Release" workflow on main.`,
    )
  }
  const current = last ?? manifest
  const commits = commitsSince(cwd, last)
  const version = nextVersion(current, commits, requested || 'auto')
  const section = renderSection(version, date, commits)
  const changelogPath = join(cwd, 'CHANGELOG.md')
  const changelog = readFileSync(changelogPath, 'utf8')
  writeVersion(cwd, version)
  writeFileSync(changelogPath, insertSection(changelog, section))
  return { version, section }
}

/**
 * Subjects of the commits a push brought in. Falls back to the head commit when
 * `before` is missing, all zeros (new branch) or not an ancestor (force push).
 */
export function pushedSubjects(cwd, before, sha = 'HEAD') {
  let range = ['-1', sha]
  if (before && !/^0+$/.test(before)) {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', before, sha], { cwd, stdio: 'ignore' })
      range = [`${before}..${sha}`]
    } catch {
      // Unknown or unrelated commit: keep the head commit.
    }
  }
  return git(cwd, 'log', ...range, '--pretty=format:%s').split('\n')
}

/**
 * Release only an untagged version, on a manual run or on a push that brought in
 * its release commit. Any commit of the push counts: after "rebase and merge" an
 * extra changelog edit is the head commit.
 */
export function plan(cwd, { eventName, before, sha } = {}) {
  const version = readVersion(cwd)
  for (const [file, pattern] of VERSION_FILES) {
    const other = match(cwd, file, pattern).version
    if (other !== version) {
      throw new Error(`${file} says ${other} but package.json says ${version}.`)
    }
  }
  const tagged = git(cwd, 'tag', '--list', `v${version}`).trim() !== ''
  const releaseSubject = new RegExp(
    `^chore\\(release\\): ${version.replaceAll('.', '\\.')}( \\(#\\d+\\))?$`,
  )
  const wanted =
    eventName === 'workflow_dispatch' ||
    pushedSubjects(cwd, before, sha).some((s) => releaseSubject.test(s))
  return { version, release: !tagged && wanted }
}

/** One pattern per package a release must have. */
export function expectedAssets(version) {
  const v = version.replaceAll('.', '\\.')
  return [
    `^ferrico_${v}_amd64\\.deb$`,
    `^ferrico-${v}-\\d+\\.x86_64\\.rpm$`,
    `^ferrico_${v}_amd64\\.AppImage$`,
    `^ferrico_${v}_x64-setup\\.exe$`,
    `^ferrico_${v}_x64_en-US\\.msi$`,
    `^ferrico_${v}_universal\\.dmg$`,
    `^ferrico_${v}_android_app-arm-release\\.apk$`,
    `^ferrico_${v}_android_app-arm64-release\\.apk$`,
  ].map((source) => new RegExp(source))
}

export function missingAssets(version, names) {
  return expectedAssets(version).filter((re) => !names.some((n) => re.test(n)))
}

function main([command, ...args], env) {
  const cwd = process.cwd()
  const output = (values) => {
    const text = Object.entries(values)
      .map(([key, value]) => `${key}=${value}\n`)
      .join('')
    process.stdout.write(text)
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text)
  }

  if (command === 'prepare') {
    const { version, section } = prepare(cwd, env.BUMP)
    console.log(section)
    output({ version })
  } else if (command === 'plan') {
    output(plan(cwd, { eventName: env.EVENT_NAME, before: env.BEFORE, sha: env.SHA || undefined }))
  } else if (command === 'notes') {
    const notes = extractSection(readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8'), args[0])
    console.log(notes || 'No user-facing changes.')
  } else if (command === 'check-assets') {
    const [version, dir] = args
    const missing = missingAssets(version, readdirSync(dir))
    if (missing.length) {
      throw new Error(`Missing packages:\n${missing.map((re) => `  ${re.source}`).join('\n')}`)
    }
    console.log(`All packages for ${version} are there.`)
  } else {
    throw new Error(`Unknown command "${command}".`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2), process.env)
  } catch (error) {
    console.error(`::error::${error.message.replaceAll('\n', '%0A')}`)
    process.exit(1)
  }
}
