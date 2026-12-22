# Releasing

`main` takes changes through pull requests only, so a release is a pull request
too.

## Make a release

1. Actions → **Release PR** → *Run workflow* on `main`. Leave `bump` on `auto`.
2. It opens (or updates) the pull request `chore(release): X.Y.Z` from the branch
   `release/next`, with the new version and the `CHANGELOG.md` section.
3. Check the changelog. You may edit it in an extra commit on the pull request;
   it is squashed with the rest. Running the workflow again overwrites those
   edits.
4. **Squash and merge** and keep the title. If `main` got new commits since the
   pull request was made, run **Release PR** again first: they would be part of
   the release without being in the changelog.
5. The **Release** workflow builds the desktop packages and the Android APKs.
   Approve the `release` job; it publishes the GitHub Release and the tag
   `vX.Y.Z`.

## The version

It is the last `vX.Y.Z` tag plus the highest bump in the
[Conventional Commits](https://www.conventionalcommits.org/) since then:

| Commit                                            | Bump                |
| ------------------------------------------------- | ------------------- |
| `type!:` or a `BREAKING CHANGE:` footer           | major (minor on 0.x) |
| `feat`                                            | minor               |
| `fix`, `perf`                                     | patch               |

With none of these, the workflow fails unless you choose a `bump`. Version 1.0.0
only happens with `bump: major`.

Pull requests are merged with **Squash and merge** only. The PR title becomes the
commit on `main` and decides the version, so it must follow Conventional Commits;
a breaking change needs `!` in the title. The `PR title` workflow checks the
format. It is not a required check, because a release PR opened by the workflow
doesn't trigger it.

The version lives in `package.json`, `src-tauri/tauri.conf.json`,
`src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. The browser extension
(`extension/manifest.json`) has its own version.

## When a release fails

Nothing is tagged and nothing is public until the last step. Re-run the failed
jobs, or, after merging a fix, run the **Release** workflow by hand on `main`: it
builds the current `main` under the version that is still unreleased. A draft left
behind is replaced; a published release is never changed.

## Repository settings this needs

- Settings → Actions → General → *Allow GitHub Actions to create and approve pull
  requests*.
- An environment named `release`, limited to the branch `main`, with a required
  reviewer. Without it GitHub creates an unprotected one on the first run.
- The Android signing secrets, see
  [`android-release-signing.md`](android-release-signing.md).

The logic is in `scripts/release.mjs`, tested by `scripts/release.test.mjs`
(`bun run test`).
