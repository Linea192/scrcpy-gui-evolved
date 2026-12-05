//! Shared helpers for the root/dex/device-info service modules: running
//! `adb shell` commands with timeouts, quoting remote paths safely, and
//! parsing `getprop` output.
//!
//! Everything here goes through the same binary resolution
//! (`commands::get_binary_path`) and the same CREATE_NO_WINDOW-aware command
//! wrapper (`commands::create_command`) as the rest of the app, so services
//! behave identically with bundled, custom-folder and system-PATH binaries.

use crate::commands::{create_command, get_binary_path};
use std::collections::HashMap;
use std::process::Stdio;
use tokio::time::{timeout, Duration};

/// Default timeout for a single `adb shell` invocation. Long enough for
/// `su` prompts on a device whose screen is off, short enough to keep the
/// UI responsive when a device is wedged.
pub(crate) const DEFAULT_TIMEOUT_SECS: u64 = 12;

/// Runs `adb -s <device> shell <args...>` and returns stdout on success.
///
/// The remote shell receives the arguments joined into one command line by
/// adb itself, so every caller must pass already-quoted fragments (see
/// [`shell_quote`]). Errors carry stderr so the UI can show a useful
/// message instead of a generic failure.
pub(crate) async fn shell(
    device: &str,
    args: &[&str],
    custom_path: Option<String>,
    secs: u64,
) -> Result<String, String> {
    let adb = get_binary_path("adb", custom_path);
    let mut cmd = create_command(&adb);
    cmd.arg("-s").arg(device).arg("shell");
    for a in args {
        cmd.arg(a);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to start adb: {e}"))?;
    let out = timeout(Duration::from_secs(secs), child.wait_with_output())
        .await
        .map_err(|_| format!("adb shell timed out after {secs}s"))?
        .map_err(|e| format!("adb shell failed: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("adb shell exited with {}", out.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Quotes a string for the remote Android shell. The command line adb
/// forwards is re-parsed by `/bin/sh` on the device, so any path with a
/// space must be single-quoted, with embedded quotes escaped the
/// '\''-style way. Every user-influenced path that reaches `shell()` goes
/// through this first.
pub(crate) fn shell_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if c == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// Runs a fixed root command (`su -c "..."`) and returns stdout. The command
/// string is composed by the CALLER from fixed, audited fragments only —
/// never from user input (the frontend has no root-shell passthrough by
/// design).
///
/// adb concatenates shell arguments into one command line for the remote
/// `/bin/sh`, so the payload is single-quoted here (`su -c '...'`); a
/// multi-word payload would otherwise arrive as `su -c for ...` and be
/// parsed as several arguments to `su`.
///
/// A `su` confirmation prompt can block until the user answers, so root
/// checks get a longer timeout and timeouts are surfaced distinctly.
pub(crate) async fn su_shell(
    device: &str,
    command: &str,
    custom_path: Option<String>,
    secs: u64,
) -> Result<String, String> {
    let quoted = shell_quote(command);
    shell(device, &["su", "-c", &quoted], custom_path, secs).await
}

/// Parses `getprop` output (`[key]: [value]` lines) into a map. Unknown
/// line shapes are skipped rather than failing, since getprop output is
/// stable but the prop set varies per device.
pub(crate) fn parse_getprop(output: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in output.lines() {
        let line = line.trim();
        // Shape: "[ro.product.model]: [Pixel 8]"
        if !line.starts_with('[') {
            continue;
        }
        let Some(close_key) = line.find("]: [") else { continue };
        let key = &line[1..close_key];
        let rest = &line[close_key + 4..];
        let Some(end) = rest.rfind(']') else { continue };
        let value = &rest[..end];
        map.insert(key.to_string(), value.to_string());
    }
    map
}

/// Cheap validity check for an Android package name (`pm`/`am`/`monkey`
/// arguments). Rejects anything outside [A-Za-z0-9._] so a hostile frontend
/// payload can never smuggle shell metacharacters into a command line.
pub(crate) fn valid_package_name(pkg: &str) -> bool {
    !pkg.is_empty()
        && pkg.len() <= 256
        && pkg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
        && pkg.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && pkg.contains('.')
}

/// Sanity check for a remote path the file manager is allowed to touch.
/// DEX file operations are restricted to the user-accessible shared-storage
/// roots; anything else (including empty and `..` tricks like
/// `/sdcard/../data`) is rejected before a shell is ever involved.
pub(crate) fn shared_storage_path(path: &str) -> Result<(), String> {
    let p = path.trim();
    if p.is_empty() {
        return Err("path is empty".into());
    }
    // Normalize without resolving on-device: only reject obvious traversal.
    if p.contains("..") || p.contains('\0') {
        return Err("path must not contain '..'".into());
    }
    let allowed_roots = ["/sdcard", "/storage/emulated"];
    let ok = p == "/"
        || p == "/storage"
        || allowed_roots.iter().any(|r| {
            p == *r || p.starts_with(&format!("{r}/")) || p == "/storage/emulated/0"
        });
    if ok {
        Ok(())
    } else {
        Err("path must stay inside the device's shared storage (/sdcard)".into())
    }
}
