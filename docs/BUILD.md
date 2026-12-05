# Building ScrcpyGUI Locally

ScrcpyGUI is a [Tauri v2](https://v2.tauri.app/) app: React 19 + TypeScript
frontend (Vite), Rust backend. Everything below also applies to CI — the
same commands run there.

## Prerequisites

- **Node.js ≥ 20.19** (22 LTS recommended)
- **Rust** (stable toolchain) — <https://rustup.rs>
- Tauri v2 platform prerequisites — <https://v2.tauri.app/start/prerequisites/>
- Linux only (Debian/Ubuntu example):

  ```bash
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
       libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
       libjavascriptcoregtk-4.1-dev libsoup-3.0-dev
  ```

## Quick start (development)

```bash
npm install
npm run tauri dev
```

`tauri dev` does **not** need the bundled binaries: while developing, the
app finds `scrcpy`/`adb` from a `scrcpy-bin/` folder in the working
directory, your system `PATH`, or a custom folder you pick in the app. You
can also stage the real runtime locally (see below) so dev behaves exactly
like a production install.

## The bundled scrcpy runtime

Production installers bundle the complete scrcpy runtime (`scrcpy`, `adb`,
`scrcpy-server`, required DLLs) inside `scrcpy-bin/`. The version and the
SHA-256 of every platform archive are pinned in
[`deps.config.json`](../deps.config.json), and fetched/verified by
[`scripts/fetch-scrcpy-deps.mjs`](../scripts/fetch-scrcpy-deps.mjs):

```bash
# Stage the pinned runtime for your current platform (also automatic
# during `tauri build` — see below):
npm run deps

# Stage for a specific platform:
node scripts/fetch-scrcpy-deps.mjs --platform windows   # or linux, macos-aarch64, macos-x86_64

# Re-pin the manifest to the latest official scrcpy release (used by CI):
npm run deps:update
```

Downloads are cached in `.deps-cache/` (gitignored), so repeated fetches
are instant and offline-friendly once warm.

## Building production installers

```bash
npm install
npm run tauri build
```

`tauri build` runs `beforeBuildCommand`, which builds the frontend **and**
fetches/verifies the pinned scrcpy runtime automatically, then bundles
`src-tauri/scrcpy-bin/` into the installers via
`bundle.resources` (`src-tauri/tauri.<platform>.conf.json`). Artifacts land
in `src-tauri/target/release/bundle/`:

- **Windows**: `nsis/*-setup.exe`, `msi/*.msi`
- **macOS**: `dmg/*.dmg`, `macos/*.app`
- **Linux**: `deb/*.deb`, `appimage/*.AppImage`

For Linux AppImage portability, use the project's flag preset:

```bash
npm run build:linux
```

On platforms without an official scrcpy archive (e.g. Linux/arm64, where
Genymobile ships no binaries) the fetch step stages an empty
`scrcpy-bin/` and the app falls back to `PATH`/custom-folder binaries —
identical to the pre-bundling behaviour.

## Portable / no-installer runs

Windows CI additionally publishes `ScrcpyGUI_<version>_x64-portable.zip`
(the raw executable plus `scrcpy-bin/`, no installation, no admin rights).
To reproduce locally on Windows:

```powershell
npm run tauri build -- --no-bundle
Copy-Item src-tauri/target/release/scrcpy-gui-v3.exe ScrcpyGUI.exe
# keep scrcpy-bin/ next to ScrcpyGUI.exe and run it from anywhere
```

## Binary resolution at runtime

The app locates `scrcpy`/`adb` through `get_binary_path()`
(`src-tauri/src/commands.rs`), in this order:

1. the custom folder configured in the app (highest priority),
2. `<executable dir>/scrcpy-bin/` — where the in-app updater installs new
   binaries, and where portable installs keep them,
3. the Tauri resource directory — the `scrcpy-bin/` bundled by the
   installers (exe dir on Windows, `Contents/Resources` on macOS,
   `/usr/lib/scrcpygui` on Linux),
4. `<working dir>/scrcpy-bin/` (development),
5. the system `PATH`.

## Releasing

See [`docs/CI-CD.md`](CI-CD.md) — tagging `vX.Y.Z` (or merging a version
bump PR) makes GitHub Actions build and draft a release automatically.
