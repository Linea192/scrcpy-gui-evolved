#!/usr/bin/env node
/**
 * fetch-scrcpy-deps.mjs — fetch, verify and stage the pinned scrcpy runtime
 * (scrcpy + adb + scrcpy-server + required DLLs) that gets bundled into the
 * ScrcpyGUI installers by Tauri (`bundle.resources` in
 * src-tauri/tauri.{windows,linux,macos}.conf.json).
 *
 * The single source of truth for versions and checksums is `deps.config.json`
 * at the repository root. This script has three jobs:
 *
 *   1. Default (fetch mode): download the asset for the current (or
 *      requested) platform, verify it against the pinned SHA-256, extract it
 *      into src-tauri/scrcpy-bin/ and verify every required binary is there.
 *      Runs before every build in CI and can be run locally the same way.
 *
 *   2. `--update-manifest`: resolve the latest official scrcpy release
 *      (GitHub API with optional token, redirect fallback when rate-limited),
 *      download all platform assets, compute and pin their SHA-256 checksums
 *      into deps.config.json, then extract + verify every platform so a
 *      broken release can never reach a pull request. Used by the scheduled
 *      .github/workflows/update-dependencies.yml workflow.
 *
 *   3. Never trust the network: every downloaded archive is verified against
 *      the pinned checksum before extraction, and every extracted path is
 *      sanitized (no absolute paths, no "..", size caps).
 *
 * Usage:
 *   node scripts/fetch-scrcpy-deps.mjs                       # current platform
 *   node scripts/fetch-scrcpy-deps.mjs --platform windows    # windows|linux|macos-aarch64|macos-x86_64
 *   node scripts/fetch-scrcpy-deps.mjs --update-manifest     # pin latest release
 *   node scripts/fetch-scrcpy-deps.mjs --update-manifest --force   # re-pin current
 *   node scripts/fetch-scrcpy-deps.mjs --json               # machine-readable summary
 *
 * Environment:
 *   GITHUB_TOKEN | GH_TOKEN | SCRCPY_GITHUB_TOKEN — optional, raises the
 *   GitHub API rate limit for --update-manifest. CI passes the workflow's
 *   GITHUB_TOKEN automatically.
 *   SCRCPY_DEPS_TARGET — optional platform override (same values as
 *   --platform). Used by CI to stage cross-arch assets: the build's
 *   beforeBuildCommand re-runs this script without arguments, so on an
 *   arm64 macOS runner building for x86_64 the env var keeps the staging
 *   directory on the target the job actually builds for.
 *
 * Exit codes: 0 = success / manifest updated, 1 = failure, 3 = manifest
 * already up to date (nothing done).
 *
 * Requires Node.js >= 18 (global fetch). Zero npm dependencies.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

// fileURLToPath is required: on Windows, URL.pathname is '/D:/a/…' (no drive
// colon semantics), so path.resolve() re-prepends the drive letter and
// produces 'D:\D:\a\…'. fileURLToPath also percent-decodes spaces for us.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = path.join(REPO_ROOT, 'deps.config.json');
const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, '.deps-cache');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'src-tauri', 'scrcpy-bin');

const SCRCPY_REPO = 'Genymobile/scrcpy';
const SCRCPY_RELEASES_LATEST_URL = `https://github.com/${SCRCPY_REPO}/releases/latest`;
const SCRCPY_API_LATEST_URL = `https://api.github.com/repos/${SCRCPY_REPO}/releases/latest`;

/** Total uncompressed-bytes cap while extracting an archive (zip-bomb guard). */
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

const TARGETS = ['windows', 'linux', 'macos-aarch64', 'macos-x86_64'];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function log(msg) {
  process.stderr.write(`[deps] ${msg}\n`);
}

function fail(msg) {
  process.stderr.write(`[deps] ERROR: ${msg}\n`);
  process.exit(1);
}

function computeSha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/** Compare dotted versions numerically; ignores pre-release suffixes. */
function compareVersions(a, b) {
  const nums = (v) => v.split(/[.+-]/).map((p) => parseInt(p, 10) || 0);
  const [av, bv] = [nums(a), nums(b)];
  const len = Math.max(av.length, bv.length);
  for (let i = 0; i < len; i += 1) {
    const x = av[i] ?? 0;
    const y = bv[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function githubToken() {
  return process.env.GITHUB_TOKEN
    || process.env.GH_TOKEN
    || process.env.SCRCPY_GITHUB_TOKEN
    || '';
}

/**
 * Download `url` into memory with retries. Verifies the optional expected
 * size and SHA-256 before resolving. Follows redirects (GitHub release
 * assets redirect to a CDN).
 */
async function fetchBuffer(url, { expectedSize, expectedSha256, label = url, retries = 3 } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'user-agent': 'ScrcpyGUI-deps-fetcher' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (expectedSize !== undefined && buf.length !== expectedSize) {
        throw new Error(`size mismatch: expected ${expectedSize} bytes, got ${buf.length}`);
      }
      const sha256 = computeSha256(buf);
      if (expectedSha256 && sha256 !== expectedSha256) {
        throw new Error(`SHA-256 mismatch: expected ${expectedSha256}, got ${sha256}`);
      }
      return { buf, sha256 };
    } catch (err) {
      lastErr = err;
      log(`${label}: attempt ${attempt}/${retries} failed: ${err.message}`);
      if (attempt < retries) await new Promise((r) => setTimeout(r, attempt * 1500));
    }
  }
  throw new Error(`${label}: download failed after ${retries} attempts: ${lastErr && lastErr.message}`);
}

// ---------------------------------------------------------------------------
// Archive extraction (pure Node: ZIP + TAR.GZ)
// ---------------------------------------------------------------------------

/** Parse a central-directory ZIP into [{name, data, mode}] (regular files only). */
function readZipEntries(buf) {
  // Locate the End Of Central Directory record: scan the last ~64 KiB for
  // the signature and keep the last match (handles zip comments).
  const eocdMin = Math.max(0, buf.length - (22 + 65535));
  let eocd = -1;
  for (let i = buf.length - 22; i >= eocdMin; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('invalid ZIP: end-of-central-directory not found');
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < entryCount; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`invalid ZIP: bad central directory entry #${n}`);
    }
    const compression = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name === '') continue; // directory entry
    if (compression !== 0 && compression !== 8) {
      throw new Error(`unsupported ZIP compression method ${compression} for ${name}`);
    }

    // Local header: its own name/extra lengths can differ from the central
    // directory's, so re-read them to find where the data starts.
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`invalid ZIP: bad local header for ${name}`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const data = compression === 0 ? Buffer.from(comp) : zlib.inflateRawSync(comp);
    if (data.length !== uncompSize) {
      throw new Error(`invalid ZIP: size mismatch for ${name} (${data.length} != ${uncompSize})`);
    }

    // Unix permissions live in the high 16 bits of the external attributes
    // when the creator was Unix (regular-file mode 0o100000 = 0x8000).
    let mode = null;
    const unixMode = externalAttrs >>> 16;
    if ((unixMode & 0xf000) === 0x8000) mode = unixMode & 0o777;

    entries.push({ name, data, mode });
  }
  return entries;
}

/** Parse a (gunzipped) TAR buffer into [{name, data, mode}] (regular files only). */
function readTarEntries(tar) {
  const entries = [];
  let off = 0;
  let pendingLongName = null; // GNU 'L' long-name support

  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break; // end-of-archive marker

    const str = (start, len) => header.toString('utf8', start, start + len).replace(/\0.*$/s, '');
    const name = pendingLongName ?? str(0, 100);
    pendingLongName = null;
    const mode = parseInt(str(100, 8).trim(), 8) || 0;
    const typeflag = String.fromCharCode(header[156]);

    // Size is octal ASCII; GNU base-256 sizes start with bit 0x80 set.
    let size = 0;
    const sizeField = header.subarray(124, 136);
    if (sizeField[0] & 0x80) {
      size = sizeField.readUInt32BE(8); // base-256: low bytes suffice here
    } else {
      size = parseInt(str(124, 12).trim(), 8) || 0;
    }
    const prefix = str(345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;

    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error(`invalid TAR: truncated entry ${fullName}`);
    const data = tar.subarray(dataStart, dataEnd);

    if (typeflag === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0.*$/s, '');
    } else if (typeflag === '0' || typeflag === '\0' || typeflag === '7') {
      if (fullName !== '' && !fullName.endsWith('/')) {
        entries.push({ name: fullName, data: Buffer.from(data), mode: mode & 0o777 });
      }
    }
    // Other typeflags (dirs '5', symlinks '2', pax 'x'/'g', ...) carry
    // metadata only — skip their data blocks below.

    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/**
 * Extract an archive into `outDir`, stripping a single shared root folder
 * (official scrcpy archives are wrapped in `scrcpy-<target>-<version>/`).
 * Every entry path is sanitized: no absolute paths, no "..", no empty parts.
 */
function extractArchive(buf, format, outDir) {
  const entries = format === 'zip'
    ? readZipEntries(buf)
    : readTarEntries(zlib.gunzipSync(buf));
  if (entries.length === 0) throw new Error('archive contains no files');

  // Determine a single common root directory segment, if any: every entry
  // must start with the same first segment AND live below it.
  const firstSegments = new Set(entries.map((e) => e.name.split('/')[0]));
  const hasRoot = firstSegments.size === 1 && entries.every((e) => e.name.includes('/'));

  let totalBytes = 0;
  const written = [];
  for (const entry of entries) {
    let rel = entry.name;
    if (hasRoot) {
      rel = rel.split('/').slice(1).join('/');
    }
    if (rel === '') continue;

    const parts = rel.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) {
      throw new Error(`unsafe path in archive: ${entry.name}`);
    }
    if (/^[a-zA-Z]:/.test(rel) || rel.startsWith('/')) {
      throw new Error(`absolute path in archive: ${entry.name}`);
    }

    totalBytes += entry.data.length;
    if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('archive exceeds the uncompressed size cap');
    }

    const dest = path.join(outDir, ...parts);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const opts = process.platform !== 'win32' && entry.mode
      ? { mode: entry.mode | 0o400 }
      : {};
    fs.writeFileSync(dest, entry.data, opts);
    written.push(rel);
  }
  return written;
}

// ---------------------------------------------------------------------------
// Manifest handling
// ---------------------------------------------------------------------------

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    fail(`manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.scrcpy || !manifest.scrcpy.version || !manifest.scrcpy.assets) {
    fail(`manifest is missing scrcpy.version or scrcpy.assets: ${manifestPath}`);
  }
  for (const target of TARGETS) {
    const a = manifest.scrcpy.assets[target];
    if (!a || !a.url || !a.sha256) {
      fail(`manifest has no pinned asset for target "${target}"`);
    }
  }
  return manifest;
}

/**
 * Resolve the latest scrcpy release tag. Prefers the GitHub API (higher
 * limits with a token); falls back to following the /releases/latest
 * redirect, exactly like the in-app updater does.
 */
async function fetchLatestScrcpyTag(token) {
  const headers = { 'user-agent': 'ScrcpyGUI-deps-fetcher', accept: 'application/vnd.github+json' };
  if (token) headers.authorization = `Bearer ${token}`;

  try {
    const res = await fetch(SCRCPY_API_LATEST_URL, { headers });
    if (res.ok) {
      const json = await res.json();
      if (json.tag_name) {
        log(`latest scrcpy release (GitHub API): ${json.tag_name}`);
        return json.tag_name;
      }
    } else {
      log(`GitHub API returned HTTP ${res.status} (${res.statusText}); using redirect fallback`);
    }
  } catch (err) {
    log(`GitHub API unreachable (${err.message}); using redirect fallback`);
  }

  // Fallback: follow the /releases/latest redirect; the final URL ends with
  // the tag name (https://github.com/Genymobile/scrcpy/releases/tag/v2.10).
  const res = await fetch(SCRCPY_RELEASES_LATEST_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`cannot resolve latest release (HTTP ${res.status})`);
  const tag = new URL(res.url).pathname.split('/').pop() || '';
  if (!tag.startsWith('v')) throw new Error(`unexpected latest-release redirect target: ${res.url}`);
  log(`latest scrcpy release (redirect fallback): ${tag}`);
  return tag;
}

// ---------------------------------------------------------------------------
// Fetch + stage a target
// ---------------------------------------------------------------------------

function detectPlatform() {
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows';
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos-aarch64';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'macos-x86_64';
  return null;
}

/**
 * Download (or reuse from cache) the asset for `target`, verifying the
 * pinned size and SHA-256 either way. Returns { asset, buf }.
 */
async function fetchTargetAsset(target, manifest, cacheDir) {
  const asset = manifest.scrcpy.assets[target];
  if (!asset) fail(`unknown target "${target}" (expected one of: ${TARGETS.join(', ')})`);
  const archiveName = asset.archive || path.basename(new URL(asset.url).pathname);

  fs.mkdirSync(cacheDir, { recursive: true });
  const cachePath = path.join(cacheDir, archiveName);

  if (fs.existsSync(cachePath)) {
    const cached = fs.readFileSync(cachePath);
    const sha256 = computeSha256(cached);
    if (sha256 === asset.sha256 && (asset.size === undefined || cached.length === asset.size)) {
      log(`${target}: cache hit ${archiveName} (sha256 ok)`);
      return { asset, buf: cached, archiveName };
    }
    log(`${target}: cached ${archiveName} is stale/invalid, re-downloading`);
    fs.rmSync(cachePath, { force: true });
  }

  log(`${target}: downloading ${asset.url}`);
  const { buf } = await fetchBuffer(asset.url, {
    expectedSize: asset.size,
    expectedSha256: asset.sha256,
    label: target,
  });
  fs.writeFileSync(cachePath, buf);
  log(`${target}: verified sha256 ${asset.sha256.slice(0, 16)}…`);
  return { asset, buf, archiveName };
}

/**
 * Fetch + verify + extract `target` into `outDir` (staging), then verify the
 * required binaries exist and are executable. Returns a summary object.
 */
async function stageTarget(target, manifest, outDir, cacheDir) {
  const { asset, buf, archiveName } = await fetchTargetAsset(target, manifest, cacheDir);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const files = extractArchive(buf, asset.format || 'zip', outDir);
  log(`${target}: extracted ${files.length} files into ${path.relative(REPO_ROOT, outDir)}`);

  const missing = (asset.required_files || []).filter((f) => !fs.existsSync(path.join(outDir, f)));
  if (missing.length > 0) {
    throw new Error(`${target}: archive is missing required files: ${missing.join(', ')}`
      + ' (upstream release layout changed? update required_files in deps.config.json)');
  }

  if (process.platform !== 'win32') {
    for (const exe of ['scrcpy', 'adb', 'fastboot']) {
      const p = path.join(outDir, exe);
      if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
    }
  }

  // Small provenance marker that ships inside the installer next to the
  // binaries — useful for support/debugging ("which scrcpy is this?").
  const info = [
    'Bundled scrcpy runtime — fetched from the official Genymobile release.',
    `scrcpy version : ${manifest.scrcpy.version}`,
    `target         : ${target}`,
    `archive        : ${archiveName}`,
    `archive sha256 : ${asset.sha256}`,
    `pinned at      : ${manifest.scrcpy.pinned_at}`,
    `staged at      : ${new Date().toISOString()}`,
    `source         : ${asset.url}`,
    '',
    ...files.map((f) => {
      const stat = fs.statSync(path.join(outDir, f));
      const sha = computeSha256(fs.readFileSync(path.join(outDir, f)));
      return `${f}  ${stat.size}  sha256=${sha}`;
    }),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'DEPS-INFO.txt'), info);

  return { target, archiveName, sha256: asset.sha256, files: files.length };
}

// ---------------------------------------------------------------------------
// --update-manifest
// ---------------------------------------------------------------------------

/**
 * Official archive naming per target (verified against the v5.0.1 release:
 * the Linux asset is `scrcpy-linux-x86_64-…`, not `scrcpy-linux-…`).
 * Used when the GitHub API is unavailable (rate limit / no token) and the
 * asset list cannot be discovered; when the API works, real asset names
 * are preferred over these constructions.
 */
function archiveNameFor(target, version) {
  switch (target) {
    case 'windows': return `scrcpy-win64-v${version}.zip`;
    case 'linux': return `scrcpy-linux-x86_64-v${version}.tar.gz`;
    default: return `scrcpy-${target}-v${version}.tar.gz`;
  }
}

/** Match an official release asset name for a target, e.g. `scrcpy-win64-v3.2.zip`. */
function assetMatchesTarget(name, target) {
  if (target === 'windows') return /^scrcpy-win64-.+\.zip$/.test(name);
  if (target === 'linux') return /^scrcpy-linux-x86_64-.+\.tar\.gz$/.test(name);
  return new RegExp(`^scrcpy-${target}-.+\\.tar\\.gz$`).test(name);
}

/** Try to resolve exact asset names from the release API (needs a working API). */
async function fetchReleaseAssets(tag, token) {
  const headers = { 'user-agent': 'ScrcpyGUI-deps-fetcher', accept: 'application/vnd.github+json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/repos/${SCRCPY_REPO}/releases/tags/${tag}`, { headers });
  if (!res.ok) {
    log(`GitHub API asset lookup returned HTTP ${res.status} (${res.statusText}); using known archive naming instead`);
    return null;
  }
  const json = await res.json();
  const assets = (json.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size }));
  return assets.length > 0 ? assets : null;
}

async function updateManifest(manifestPath, { force, cacheDir }) {
  const token = githubToken();
  const manifest = readManifest(manifestPath);
  const latestTag = await fetchLatestScrcpyTag(token);
  const latestVersion = latestTag.replace(/^v/, '');
  const currentVersion = manifest.scrcpy.version;

  if (compareVersions(latestVersion, currentVersion) === 0 && !force) {
    log(`scrcpy ${currentVersion} is already the latest release; nothing to do`);
    return { updated: false, version: currentVersion, latest: latestVersion };
  }
  const action = compareVersions(latestVersion, currentVersion) === 0 ? 're-pinning' : `updating ${currentVersion} -> ${latestVersion}`;
  log(`${action}: downloading and hashing every platform asset`);

  // Prefer real asset names from the release API; fall back to the known
  // official naming scheme when the API is unavailable (rate limit / no
  // token) — anything that does not exist fails loudly below.
  const releaseAssets = await fetchReleaseAssets(latestTag, token);
  const assets = {};
  for (const target of TARGETS) {
    const previous = manifest.scrcpy.assets[target] || {};
    let archiveName = archiveNameFor(target, latestVersion);
    let url = `https://github.com/${SCRCPY_REPO}/releases/download/${latestTag}/${archiveName}`;
    if (releaseAssets) {
      const match = releaseAssets.filter((a) => assetMatchesTarget(a.name, target));
      if (match.length === 0) {
        throw new Error(`${target}: no official release asset matches (looked for ${archiveName} in ${releaseAssets.length} assets)`);
      }
      if (match.length > 1) log(`${target}: multiple matching assets, using ${match[0].name}`);
      archiveName = match[0].name;
      url = match[0].url;
    }

    log(`${target}: downloading ${url}`);
    const { buf, sha256 } = await fetchBuffer(url, { label: target });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, archiveName), buf);

    assets[target] = {
      url,
      archive: archiveName,
      format: archiveName.endsWith('.zip') ? 'zip' : 'tar.gz',
      size: buf.length,
      sha256,
      // Required-file lists are stable per target; carry them over so a
      // layout change surfaces as a loud staging failure, not a silent skip.
      required_files: previous.required_files || [],
    };
  }

  const updated = {
    scrcpy: {
      ...manifest.scrcpy,
      version: latestVersion,
      release: `https://github.com/${SCRCPY_REPO}/releases/tag/${latestTag}`,
      pinned_at: todayISO(),
      assets,
    },
  };

  // Validate the new manifest end-to-end (extract + required files) into a
  // throwaway directory BEFORE writing it — a broken upstream release must
  // never reach a pull request.
  const scratch = fs.mkdtempSync(path.join(cacheDir, 'validate-'));
  try {
    for (const target of TARGETS) {
      log(`validating staging for ${target}`);
      await stageTarget(target, updated, path.join(scratch, target), cacheDir);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  fs.writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  log(`manifest updated: ${manifestPath} (scrcpy ${latestVersion})`);
  return { updated: true, version: latestVersion, previous: currentVersion };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return [
    'Usage: node scripts/fetch-scrcpy-deps.mjs [options]',
    '',
    'Options:',
    '  --platform <target>   windows | linux | macos-aarch64 | macos-x86_64',
    '                        (default: the platform this script runs on)',
    '  --update-manifest     pin the latest official scrcpy release into',
    '                        deps.config.json (downloads + hashes all assets)',
    '  --force               with --update-manifest: re-pin current version',
    '  --allow-missing       when no official archive exists for this platform',
    '                        (e.g. linux/arm64): stage an empty scrcpy-bin and',
    '                        rely on PATH/custom-folder binaries at runtime',
    '  --out <dir>           staging directory (default: src-tauri/scrcpy-bin)',
    '  --manifest <path>     manifest path (default: deps.config.json)',
    '  --json                print a machine-readable JSON summary on stdout',
    '  -h, --help            show this help',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    platform: null, updateManifest: false, force: false, allowMissing: false,
    json: false, out: DEFAULT_OUT_DIR, manifest: DEFAULT_MANIFEST, help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--platform') opts.platform = argv[++i];
    else if (a === '--update-manifest') opts.updateManifest = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--allow-missing') opts.allowMissing = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--manifest') opts.manifest = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else fail(`unknown argument: ${a}\n\n${usage()}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (typeof fetch !== 'function') {
    fail('Node.js >= 18 is required (global fetch not available)');
  }

  const cacheDir = DEFAULT_CACHE_DIR;
  const summary = { ok: true };

  if (opts.updateManifest) {
    const result = await updateManifest(opts.manifest, { force: opts.force, cacheDir });
    summary.updated = result.updated;
    summary.version = result.version;
    if (opts.json) process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (!result.updated) process.exit(3);
    return;
  }

  const target = opts.platform
    || process.env.SCRCPY_DEPS_TARGET
    || detectPlatform();
  if (!target) {
    if (!opts.allowMissing) {
      fail(`cannot detect a supported platform (node: ${process.platform}/${process.arch}); pass --platform explicitly, or pass --allow-missing to build without bundled binaries`);
    }
    // No official scrcpy archive exists for this platform (e.g. linux/arm64,
    // where Genymobile ships no binaries). Stage an empty folder so the
    // bundle.resources glob still resolves, and let the app fall back to
    // system PATH / custom-folder binaries at runtime — identical to the
    // pre-bundling behaviour on these platforms.
    log(`no official scrcpy archive for ${process.platform}/${process.arch}; staging an empty scrcpy-bin (the app will use PATH/custom-folder binaries)`);
    const outDir = path.resolve(opts.out);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'DEPS-INFO.txt'),
      `No bundled scrcpy runtime for ${process.platform}/${process.arch}: there is no official upstream archive for this platform.\nThe app will use scrcpy/adb found on your PATH or in a custom folder instead.\n`);
    return;
  }
  if (!TARGETS.includes(target)) {
    fail(`unknown platform "${target}" (expected: ${TARGETS.join(', ')})`);
  }

  const manifest = readManifest(opts.manifest);
  const staged = await stageTarget(target, manifest, path.resolve(opts.out), cacheDir);
  summary.target = staged.target;
  summary.version = manifest.scrcpy.version;
  summary.sha256 = staged.sha256;
  summary.files = staged.files;
  if (opts.json) process.stdout.write(`${JSON.stringify(summary)}\n`);
  log(`ready: scrcpy ${manifest.scrcpy.version} staged for ${target} (${staged.files} files)`);
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err));
});
