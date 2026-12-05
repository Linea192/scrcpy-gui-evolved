//! DEX Desktop Service, Application Manager, Media Service and DEX file
//! manager.
//!
//! The desktop itself is scrcpy's virtual display (`--new-display`), started
//! through the existing `run_scrcpy` machinery — this module provides the
//! services around it: launching apps onto that display, closing them,
//! media/volume keys, and a shared-storage file manager.
//!
//! Safety rules enforced here:
//! - every package name is validated (`valid_package_name`) before it
//!   reaches pm/am/monkey, so no shell metacharacter can ride along,
//! - file operations are restricted to shared storage
//!   (`/sdcard`, `/storage/emulated`) and every path is single-quoted for
//!   the remote shell,
//! - media actions come from a fixed allowlist (the `media dispatch`
//!   keywords Android supports).

use crate::adbutil::{self, shell, shell_quote, valid_package_name, shared_storage_path};
use serde_json::{json, Value};

/// All media actions Android's `media dispatch` actually supports; anything
/// else from the frontend is rejected before a shell runs.
const MEDIA_ACTIONS: &[&str] = &[
    "play", "pause", "play-pause", "stop", "next", "previous",
    "forward", "rewind", "record", "fast-forward",
];

#[tauri::command]
pub async fn list_installed_apps(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let out = match shell(&device, &["pm", "list", "packages", "-3"], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(o) => o,
        Err(e) => return json!({ "error": true, "message": e }),
    };
    let mut packages: Vec<String> = Vec::new();
    for line in out.lines() {
        if let Some(pkg) = line.trim().strip_prefix("package:") {
            let pkg = pkg.trim();
            if valid_package_name(pkg) {
                packages.push(pkg.to_string());
            }
        }
    }
    packages.sort();
    json!({ "error": false, "packages": packages })
}

/// Extracts every `mDisplayId=…` from `dumpsys display` output. The default
/// display is always 0; a scrcpy virtual display (started with
/// --new-display) makes one or more higher ids appear. The highest id is the
/// freshest virtual display created, which is the DEX workspace.
fn parse_display_ids(dumpsys: &str) -> Vec<i64> {
    let mut ids: Vec<i64> = Vec::new();
    for token in dumpsys.split_whitespace() {
        if let Some(rest) = token.strip_prefix("mDisplayId=") {
            if let Ok(id) = rest.trim_end_matches(',').parse::<i64>() {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
    }
    ids
}

#[tauri::command]
pub async fn get_display_ids(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    match shell(&device, &["dumpsys", "display"], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(out) => {
            let ids = parse_display_ids(&out);
            let virtual_ids: Vec<i64> = ids.iter().copied().filter(|i| *i != 0).collect();
            json!({ "error": false, "display_ids": ids, "virtual_display_ids": virtual_ids })
        }
        Err(e) => json!({ "error": true, "message": e }),
    }
}

/// Launches an app. When a scrcpy virtual display is running, the app is
/// launched onto it via `monkey --display`; without one the app simply
/// opens on the default display (and the response says so, so the UI never
/// pretends multi-window support that is not active).
#[tauri::command]
pub async fn launch_app_on_display(device: String, package: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    if !valid_package_name(&package) {
        return json!({ "error": true, "message": format!("invalid package name \"{}\"", package) });
    }

    let virtual_id: Option<i64> = match shell(&device, &["dumpsys", "display"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(out) => parse_display_ids(&out).into_iter().filter(|i| *i != 0).max(),
        Err(_) => None,
    };

    let result = match virtual_id {
        Some(id) => {
            let display_arg = format!("--display={}", id);
            shell(
                &device,
                &["monkey", &display_arg, "-p", &package, "-c", "android.intent.category.LAUNCHER", "1"],
                custom_path,
                adbutil::DEFAULT_TIMEOUT_SECS,
            )
            .await
            .map(|out| (out, Some(id)))
        }
        None => shell(
            &device,
            &["monkey", "-p", &package, "-c", "android.intent.category.LAUNCHER", "1"],
            custom_path,
            adbutil::DEFAULT_TIMEOUT_SECS,
        )
        .await
        .map(|out| (out, None)),
    };

    match result {
        Ok((out, id)) => json!({
            "error": false,
            "package": package,
            "display_id": id,
            "launched_on_virtual_display": id.is_some(),
            // monkey prints "Events injected: 1" on success; anything else
            // (like "aborted") means no launchable activity was found.
            "detail": out.trim(),
        }),
        Err(e) => json!({ "error": true, "message": e, "package": package }),
    }
}

/// Force-stops an app. Deliberately blunt — Android has no "just close this
/// window" on a virtual display; force-stop is the honest equivalent.
#[tauri::command]
pub async fn stop_app(device: String, package: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    if !valid_package_name(&package) {
        return json!({ "error": true, "message": format!("invalid package name \"{}\"", package) });
    }
    match shell(&device, &["am", "force-stop", &package], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "package": package }),
        Err(e) => json!({ "error": true, "message": e, "package": package }),
    }
}

/// Media transport control via the real `media dispatch` service command.
#[tauri::command]
pub async fn media_dispatch(device: String, action: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    if !MEDIA_ACTIONS.contains(&action.as_str()) {
        return json!({ "error": true, "message": format!("unsupported media action \"{}\"", action) });
    }
    match shell(&device, &["media", "dispatch", &action], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "action": action }),
        Err(e) => json!({ "error": true, "message": e, "action": action }),
    }
}

/// Volume up / down / mute — plain, real key events.
#[tauri::command]
pub async fn set_media_volume(device: String, action: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let keycode = match action.as_str() {
        "up" => "KEYCODE_VOLUME_UP",
        "down" => "KEYCODE_VOLUME_DOWN",
        "mute" => "KEYCODE_VOLUME_MUTE",
        _ => return json!({ "error": true, "message": format!("unsupported volume action \"{}\"", action) }),
    };
    match shell(&device, &["input", "keyevent", keycode], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "action": action }),
        Err(e) => json!({ "error": true, "message": e, "action": action }),
    }
}

/// Best-effort now-playing parse from `dumpsys media_session`: the active
/// session's metadata description. Format varies per Android version, so a
/// failed parse yields an explicit "no active session" instead of invented
/// track data.
#[tauri::command]
pub async fn get_media_session(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let out = match shell(&device, &["dumpsys", "media_session"], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(o) => o,
        Err(e) => return json!({ "error": true, "message": e }),
    };

    // "description=Title" / "metadata: description=..." lines. Prefer lines
    // near "active=true" if present; otherwise take the first description.
    let mut active_block = false;
    let mut title: Option<String> = None;
    for line in out.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("active=") {
            active_block = trimmed.contains("true");
        }
        if let Some(rest) = trimmed.strip_prefix("description=") {
            let value = rest.trim();
            if !value.is_empty() && (active_block || title.is_none()) {
                title = Some(value.to_string());
                if active_block {
                    break;
                }
            }
        }
    }
    match title {
        Some(t) => json!({ "error": false, "active": true, "title": t }),
        None => json!({ "error": false, "active": false, "title": "" }),
    }
}

// ---------------------------------------------------------------------------
// DEX file manager (shared storage only)
// ---------------------------------------------------------------------------

/// Normalizes a user-facing path: resolves the two canonical shared-storage
/// roots, strips trailing slashes, then re-validates. `..` is rejected, so
/// the only way out of shared storage is not through this module.
fn normalize_dir(path: &str) -> Result<String, String> {
    let mut p = path.trim().to_string();
    if p.is_empty() {
        p = "/sdcard".to_string();
    }
    while p.len() > 1 && p.ends_with('/') {
        p.pop();
    }
    shared_storage_path(&p)?;
    Ok(p)
}

/// Parses `ls -la` output into entries. Names may contain spaces; everything
/// after the 7th column is the name (the same convention `ls` itself
/// enforces with COLUMNS-unaffected output). Permission-mode leading char
/// distinguishes directories from files.
fn parse_ls(output: &str) -> Vec<Value> {
    let mut entries = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim_end();
        if trimmed.is_empty() || trimmed.starts_with("total ") {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let mode = cols[0];
        let size: u64 = cols[4].parse().unwrap_or(0);
        let name = cols[7..].join(" ");
        if name == "." || name == ".." {
            continue;
        }
        let kind = match mode.chars().next() {
            Some('d') => "dir",
            Some('l') => "link",
            _ => "file",
        };
        entries.push(json!({ "name": name, "kind": kind, "size": size }));
    }
    entries
}

#[tauri::command]
pub async fn dex_list_dir(device: String, path: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dir = match normalize_dir(&path) {
        Ok(d) => d,
        Err(e) => return json!({ "error": true, "message": e }),
    };
    let quoted = shell_quote(&dir);
    // -a includes dotfiles (browsers rely on them), -l gives us modes and
    // sizes; errors ("Permission denied", missing dir) surface as Err.
    match shell(&device, &["ls", "-la", &quoted], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(out) => {
            let entries = parse_ls(&out);
            let parent = if dir == "/sdcard" || dir == "/storage/emulated/0" {
                String::new()
            } else {
                dir.rsplit_once('/').map(|(p, _)| if p.is_empty() { "/".to_string() } else { p.to_string() }).unwrap_or_default()
            };
            json!({ "error": false, "path": dir, "entries": entries, "parent": parent })
        }
        Err(e) => json!({ "error": true, "message": e, "path": dir }),
    }
}

#[tauri::command]
pub async fn dex_mkdir(device: String, path: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dir = match normalize_dir(&path) {
        Ok(d) => d,
        Err(e) => return json!({ "error": true, "message": e }),
    };
    let quoted = shell_quote(&dir);
    match shell(&device, &["mkdir", &quoted], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "path": dir }),
        Err(e) => json!({ "error": true, "message": e, "path": dir }),
    }
}

/// Deletes a file, an empty directory or a directory tree. The frontend
/// confirms first; the backend still refuses anything outside shared
/// storage and refuses the storage root itself.
#[tauri::command]
pub async fn dex_delete(device: String, path: String, recursive: Option<bool>, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let target = match normalize_dir(&path) {
        Ok(d) => d,
        Err(e) => return json!({ "error": true, "message": e }),
    };
    // Never allow deleting a storage root itself — only things inside it.
    if target == "/sdcard" || target == "/storage/emulated/0" || target == "/storage/emulated" {
        return json!({ "error": true, "message": "refusing to delete a storage root" });
    }
    let recursive = recursive.unwrap_or(false);
    let quoted = shell_quote(&target);
    let args: Vec<&str> = if recursive {
        vec!["rm", "-r", &quoted]
    } else {
        vec!["rm", &quoted]
    };
    match shell(&device, &args, custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "path": target }),
        Err(e) => json!({ "error": true, "message": e, "path": target }),
    }
}

/// Pulls a device file to the PC. `adb pull` takes the remote path as its
/// own argument (no remote-shell parsing), but the path is still validated
/// against the shared-storage roots like every other file op.
#[tauri::command]
pub async fn dex_pull_file(device: String, remote: String, local: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    if local.trim().is_empty() {
        return json!({ "error": true, "message": "no local destination selected" });
    }
    let remote_path = match normalize_dir(&remote) {
        Ok(d) => d,
        Err(e) => return json!({ "error": true, "message": e }),
    };
    let adb = crate::commands::get_binary_path("adb", custom_path);
    let output = crate::commands::create_command(&adb)
        .arg("-s")
        .arg(&device)
        .arg("pull")
        .arg(&remote_path)
        .arg(&local)
        .output()
        .await;
    match output {
        Ok(o) if o.status.success() => json!({ "error": false, "remote": remote_path, "local": local }),
        Ok(o) => json!({
            "error": true,
            "message": String::from_utf8_lossy(&o.stderr).trim().to_string(),
            "remote": remote_path
        }),
        Err(e) => json!({ "error": true, "message": e.to_string(), "remote": remote_path }),
    }
}
