# CI/CD — Automated Builds, Releases and Dependency Updates

Everything in this repository ships and stays fresh through GitHub Actions.
The pipeline requires **no PAT and no manually configured secrets** — every
workflow runs on the built-in `GITHUB_TOKEN`.

## The pipeline at a glance

```mermaid
flowchart TD
    subgraph Sources
        PR["Pull request to main"]
        DEV["Maintainer (code changes)"]
        CRON["Weekly schedule<br/>(Monday 06:00 UTC)"]
        MAN["Manual dispatch<br/>(Bump Version)"]
    end

    subgraph Validation
        CI["Pull Request CI<br/>lint · vitest · clippy ·<br/>build + pinned-deps verification"]
    end

    subgraph Versioning
        BUMP["Bump Version workflow<br/>opens chore/version-bump-vX PR"]
        DEPS["Update Bundled scrcpy workflow<br/>re-pins deps.config.json (+ optional patch bump)<br/>opens chore/scrcpy-deps-vX PR"]
    end

    subgraph Release
        TAG["Tag on Version Bump Merge<br/>tags main → vX.Y.Z"]
        REL["Release CI<br/>validate → build (Win/Linux/macOS)<br/>portable zip → SHA256SUMS.txt → draft release"]
        PUB["Maintainer publishes the draft"]
    end

    PR --> CI
    DEV --> CI
    MAN --> BUMP
    CRON --> DEPS
    BUMP -->|merge| TAG
    DEPS -->|merge| TAG
    TAG --> REL --> PUB
```

## What gets built

Release CI produces, per release tag `vX.Y.Z`:

| Platform | Artifacts | Bundled runtime |
| --- | --- | --- |
| Windows x64 | `*-setup.exe` (per-user NSIS), `*.msi`, `*-portable.zip` | ✅ `scrcpy.exe`, `adb.exe`, `scrcpy-server`, all required DLLs |
| Linux x86_64 | `.AppImage`, `.deb` | ✅ `scrcpy`, `adb`, `scrcpy-server` |
| macOS Apple Silicon | `aarch64` `.dmg` | ✅ `scrcpy`, `adb`, `scrcpy-server` |
| macOS Intel | `x86_64` `.dmg` | ✅ `scrcpy`, `adb`, `scrcpy-server` |
| All | `SHA256SUMS.txt` (checksums of every asset) | — |

The bundled runtime always comes from the **official Genymobile scrcpy
release** pinned in [`deps.config.json`](../deps.config.json). Since scrcpy
v5, every official archive ships `scrcpy`, `adb` and `scrcpy-server`
together, so client, server and adb stay version-locked and no separate
Android platform-tools download is needed.

## Workflow inventory

| Workflow | File | Trigger | Purpose |
| --- | --- | --- | --- |
| Pull Request CI | [`pull_request.yml`](../.github/workflows/pull_request.yml) | PR to `main` | `tsc` type-check, vitest suite, `cargo clippy`, full Linux build (`--no-bundle`) |
| Bump Version | [`bump_version.yml`](../.github/workflows/bump_version.yml) | Manual dispatch | Opens a version-bump PR (bumps all 5 version-bearing files consistently) |
| Tag on Version Bump Merge | [`tag_on_merge.yml`](../.github/workflows/tag_on_merge.yml) | Version-bump PR merged | Tags `main` with the new version and invokes Release CI |
| Release CI | [`release.yml`](../.github/workflows/release.yml) | Tag push, manual dispatch on a tag, or workflow call | Validates versions + pinned deps, builds all platforms, attaches portable zip and checksums, drafts the release |
| Update Bundled scrcpy | [`update-dependencies.yml`](../.github/workflows/update-dependencies.yml) | Weekly cron + manual dispatch | Re-pins `deps.config.json` to the latest official scrcpy release (with fresh SHA-256 checksums), validates every platform, optionally bumps the patch version, opens a PR |

Plus one shared composite action:

| Action | File | Purpose |
| --- | --- | --- |
| Bump app version | [`.github/actions/bump-version`](../.github/actions/bump-version/action.yml) | Bumps `package.json`, `package-lock.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock` together and cross-checks they agree |

## How to cut a release

1. Make sure your changes are merged to `main`.
2. Run the **Bump Version** workflow (Actions tab → *Bump Version* → *Run
   workflow* → pick `patch` / `minor` / `major`). It opens a PR.
3. Merge the PR. That's it — the tag is created, Release CI builds
   everything and prepares a **draft** release with installers, the
   portable zip and `SHA256SUMS.txt`.
4. Review the draft release and publish it.

Alternatively, push any `v*` tag manually (tag must equal the app version in
`package.json` / `tauri.conf.json` / `Cargo.toml` — Release CI verifies this
and fails on mismatch):

```bash
git tag v4.2.0
git push origin v4.2.0
```

## How the bundled runtime stays fresh

`deps.config.json` pins the scrcpy version and the SHA-256 of every platform
archive. The chain that keeps it current:

1. **Weekly** (Monday 06:00 UTC), *Update Bundled scrcpy* runs
   `scripts/fetch-scrcpy-deps.mjs --update-manifest`.
2. The script resolves the latest official release via the GitHub API (with
   the workflow's `GITHUB_TOKEN`, falling back to the same redirect-following
   trick the in-app updater uses when rate-limited).
3. If a new version exists, it downloads **all** platform archives, computes
   and pins their SHA-256 checksums, then **extracts and validates every
   platform** (required binaries must be present) *before* the manifest is
   written — a broken upstream release can never reach the pull request.
4. The workflow opens a PR (`chore/scrcpy-deps-vX.Y.Z`), by default also
   bumping the app patch version so merging the PR cuts a release.
5. On merge: tag → Release CI → fresh installers with the new runtime.

You can trigger the check manually at any time (Actions tab → *Update
Bundled scrcpy*), with `force` to re-pin checksums for the current version.

## How the binaries are bundled

- `scripts/fetch-scrcpy-deps.mjs` (run automatically by `beforeBuildCommand`
  during every `tauri build`) downloads, SHA-256-verifies and extracts the
  pinned archive into `src-tauri/scrcpy-bin/`.
- `src-tauri/tauri.{windows,linux,macos}.conf.json` declare
  `bundle.resources: ["scrcpy-bin/"]`, so Tauri ships the folder inside every
  installer:
  - **Windows** — next to `ScrcpyGUI.exe` in the install directory
  - **macOS** — inside `Contents/Resources/`
  - **Linux** — under `/usr/lib/scrcpygui/` (deb) / the AppImage's `usr/lib`
- At runtime, `get_binary_path()` in `src-tauri/src/commands.rs` resolves
  binaries in this order:
  1. the user's custom folder (Settings in the app),
  2. `<exe dir>/scrcpy-bin/` (runtime-updated by the in-app updater),
  3. the Tauri **resource directory** (`scrcpy-bin/` from the installer),
  4. the current working directory's `scrcpy-bin/` (development),
  5. the system `PATH` (e.g. a distro `scrcpy` package).

  So the pre-bundled binaries work everywhere, a user's explicit choice
  always wins, and the in-app one-click updater remains fully functional on
  per-user installs.

## Security properties

- Binaries come **only** from the official Genymobile release URLs recorded
  in `deps.config.json` — never third-party mirrors.
- Every downloaded archive is checked against a **pinned SHA-256** before
  extraction; checksums are re-pinned only by the validation flow above.
- Archive extraction is done by the fetch script itself (pure Node, no
  system tools): paths are sanitized (no absolute paths, no `..`), with an
  uncompressed-size cap.
- Releases are **drafts** — a human publishes them.
- No secrets: everything runs on `GITHUB_TOKEN` with least-privilege
  permissions (`contents: write` only where a release/tag must be created,
  `pull-requests: write` only where a PR must be opened).

## Design notes & gotchas

- **Why the release workflow is invoked via `workflow_call` from the tag
  workflow.** Tags pushed *with the workflow `GITHUB_TOKEN`* deliberately do
  **not** trigger `push` events (GitHub's recursion guard). The tag workflow
  therefore calls Release CI explicitly and passes the tag. Manually pushed
  tags (by a human) trigger Release CI directly through its `on: push:
  tags` trigger. Both paths are mutually exclusive, so nothing builds twice.
- **Why PRs opened by the bots don't run Pull Request CI.** PRs authored
  with `GITHUB_TOKEN` don't trigger `pull_request` events. That's fine:
  Release CI re-validates versions and the full pinned-dependency chain
  before building anything.
- **Why macOS builds per-arch instead of a universal binary.** Each official
  scrcpy archive is arch-specific, so each dmg bundles the matching runtime
  (the in-app updater does the same per-architecture resolution).
- **Why `ubuntu-22.04` (not `ubuntu-latest`).** Building on the oldest
  supported LTS keeps the Linux binaries (glibc 2.35) compatible with older
  distros. Ubuntu 22.04 runner images are fully retired 2027-04-17 — after
  that, switch the matrix to `ubuntu-24.04`.
- **Fork PRs** cannot publish anything: the version tag is always derived
  from `main`'s `package.json`, and forks' branches never match the
  automation branch prefixes.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Release CI fails at *Resolve and cross-check versions* | Tag ≠ app version. Run the **Bump Version** workflow and merge its PR, or retag at the right commit. |
| Release CI failed mid-build and you want a rebuild | Re-run the failed jobs, or dispatch Release CI on the tag ref (Actions → Release CI → Run workflow → select the tag). It is concurrency-guarded per tag, so a duplicate is cancelled automatically. |
| *Update Bundled scrcpy* closed without a PR | scrcpy was already up to date (exit code 3). Use the `force` input to re-pin checksums. |
| GitHub API rate limits during dependency updates | The script falls back to redirect-following automatically; CI also passes `GITHUB_TOKEN`. Manual runs can set `GITHUB_TOKEN` in the environment. |
| A new scrcpy release renames/moves its assets | The fetch script fails loudly (download 404 or missing required files) instead of shipping something broken. Update the archive naming in `scripts/fetch-scrcpy-deps.mjs` (`--update-manifest` section) and the `required_files` in `deps.config.json`. |
