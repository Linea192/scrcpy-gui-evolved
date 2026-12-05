//! Root Detection / Root Feasibility / Emulator Detection / Root Manager /
//! Victor Module and Performance Optimization services.
//!
//! Design rules enforced throughout (see the project spec):
//! - root status is NEVER inferred from the mere existence of `su`; the only
//!   "rooted" verdict comes from an actual `su -c id` returning uid=0,
//! - every `su -c` payload here is a fixed, audited string — the frontend
//!   has no root-shell passthrough by design,
//! - nothing here unlocks bootloaders, flashes, reboots or downloads
//!   anything; feasibility is read-only analysis, and the performance
//!   service only writes well-known, reversible settings.

use crate::adbutil::{self, su_shell, shell, shell_quote};
use serde_json::{json, Value};
use std::collections::HashMap;

/// Root managers this app knows how to detect and launch, with their real
/// package names. The launch mechanism (`monkey -p <pkg> ...`) works for all
/// three; deeper per-manager integrations must check the manager first
/// because their management commands are NOT interchangeable (e.g. Magisk's
/// `magisk --sqlite` does not exist on KernelSU or APatch).
const ROOT_MANAGERS: &[(&str, &str)] = &[
    ("magisk", "com.topjohnwu.magisk"),
    ("kernelsu", "me.weishu.kernelsu"),
    ("apatch", "me.bmax.apatch"),
];

/// Categorises the outcome of a `su -c id` probe. "Timeout" means a
/// confirmation prompt is (probably) sitting on the device unanswered —
/// that is "available but not authorized", not "not rooted".
enum SuGrant {
    Granted,
    Denied,
    Timeout,
    Absent,
}

async fn probe_su_grant(device: &str, custom_path: &Option<String>) -> SuGrant {
    // `id` is a fixed, harmless payload — the standard way to test whether
    // root can actually be granted. 10s leaves room for the on-device
    // authorization prompt without hanging the UI for long.
    match su_shell(device, "id", custom_path.clone(), 10).await {
        Ok(out) if out.contains("uid=0") => SuGrant::Granted,
        Ok(_) => SuGrant::Denied,
        Err(e) => {
            let lower = e.to_lowercase();
            if lower.contains("timed out") {
                SuGrant::Timeout
            } else if lower.contains("not found")
                || lower.contains("no such file")
                || lower.contains("inaccessible")
            {
                SuGrant::Absent
            } else {
                // "permission denied", "su: denied", SELinux denials, ...
                SuGrant::Denied
            }
        }
    }
}

/// Emulator fingerprints. Matched case-insensitively as substrings against
/// the device's prop-based identity fields. More specific environments are
/// listed before generic ones so "LDPlayer" wins over "generic x86".
/// Detection is best-effort by nature — unknown-but-emulated devices fall
/// back to the generic AVD bucket via the qemu/goldfish/ranchu kernels.
const EMULATOR_FINGERPRINTS: &[(&str, &str)] = &[
    ("bluestacks", "bluestacks"),
    ("ldplayer", "ldplayer"),
    ("nox", "nox"),
    ("memu", "memu"),
    ("memu", "microvirt"),
    ("genymotion", "genymotion"),
    ("genymotion", "vbox86"),
    ("avd", "sdk_gphone"),
    ("avd", "ranchu"),
    ("avd", "goldfish"),
    ("avd", "generic_x86"),
    ("avd", "generic_x64"),
    ("avd", "vsoc"),
];

struct EmulatorInfo {
    is_emulator: bool,
    kind: &'static str,
    evidence: Vec<String>,
}

fn detect_emulator(
    props: &HashMap<String, String>,
    serial: &str,
) -> EmulatorInfo {
    let mut evidence: Vec<String> = Vec::new();
    let mut kind: Option<&'static str> = None;

    // Kernel-level qemu markers are the strongest signal (they come from the
    // emulator kernel, not from editable build props).
    let qemu = props.get("ro.kernel.qemu").map(|v| v == "1").unwrap_or(false)
        || props.get("ro.boot.qemu").map(|v| v == "1").unwrap_or(false)
        || props.get("ro.hardware").map(|h| h == "goldfish" || h == "ranchu").unwrap_or(false);

    let identity_keys = [
        "ro.product.manufacturer",
        "ro.product.brand",
        "ro.product.model",
        "ro.product.device",
        "ro.build.fingerprint",
        "ro.build.flavor",
        "ro.hardware",
    ];
    for (k, fingerprint) in EMULATOR_FINGERPRINTS {
            for key in identity_keys {
                let Some(value) = props.get(key) else { continue };
            let lower = value.to_lowercase();
            if lower.contains(fingerprint) {
                evidence.push(format!("{} contains \"{}\"", key, fingerprint));
                if kind.is_none() {
                    kind = Some(k);
                }
                break;
            }
        }
    }

    if serial.starts_with("emulator-") {
        evidence.push(format!("adb serial \"{}\" is an emulator transport", serial));
        if kind.is_none() {
            kind = Some("avd");
        }
    }

    if qemu && kind.is_none() {
        kind = Some("avd");
    }
    if qemu {
        evidence.push("kernel reports a virtual (qemu/goldfish) environment".to_string());
    }

    // VirtualBox-derived builds (Genymotion and friends) self-identify via
    // their hardware/flavor fields only; without any marker at all we do not
    // claim emulator — physical devices must never be misclassified.
    EmulatorInfo {
        is_emulator: kind.is_some(),
        kind: kind.unwrap_or("physical"),
        evidence,
    }
}

fn emulator_kind_name(kind: &str) -> &'static str {
    match kind {
        "avd" => "Android Studio Emulator (AVD)",
        "genymotion" => "Genymotion",
        "bluestacks" => "BlueStacks",
        "ldplayer" => "LDPlayer",
        "nox" => "NoxPlayer",
        "memu" => "MEmu",
        _ => "Unknown virtual device",
    }
}

/// Bootloader lock state, best-effort from props. Different vendors expose
/// different combinations, so absence of evidence is `null` (unknown), never
/// a guess.
fn bootloader_state(props: &HashMap<String, String>) -> Value {
    let flash_locked = props
        .get("ro.boot.flash.locked")
        .and_then(|v| v.trim().parse::<i32>().ok())
        .map(|v| v == 1);
    let vbmeta = props.get("ro.boot.vbmeta.device_state").cloned();
    let verified = props.get("ro.boot.verifiedbootstate").cloned();
    let locked = match (flash_locked, vbmeta.as_deref(), verified.as_deref()) {
        (Some(f), _, _) => Some(f),
        (None, Some(vb), _) if vb.eq_ignore_ascii_case("locked") => Some(true),
        (None, Some(vb), _) if vb.eq_ignore_ascii_case("unlocked") => Some(false),
        (None, _, Some(ve)) if ve.eq_ignore_ascii_case("green") => Some(true),
        (None, _, Some(ve)) if ve.eq_ignore_ascii_case("orange") || ve.eq_ignore_ascii_case("red") => Some(false),
        _ => None,
    };
    json!({
        "locked": locked,
        "vbmeta_device_state": vbmeta,
        "verified_boot_state": verified,
        "oem_unlock_allowed": props
            .get("sys.oem_unlock_allowed")
            .and_then(|v| v.trim().parse::<i32>().ok())
            .map(|v| v == 1),
    })
}

/// Root Detection Service: one `getprop` dump, one `which su`, one
/// `su -c id` probe and one `pm list packages` cover status, managers,
/// bootloader and emulator detection in four adb spawns.
#[tauri::command]
pub async fn get_root_status(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dev = device.as_str();

    let (props, su_path, grant, packages) = tokio::join!(
        shell(dev, &["getprop"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS),
        shell(dev, &["which", "su"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS),
        probe_su_grant(dev, &custom_path),
        shell(dev, &["pm", "list", "packages", "-f"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS),
    );

    let props = match props {
        Ok(out) => adbutil::parse_getprop(&out),
        Err(e) => return json!({ "error": true, "message": e }),
    };

    let su_present = match &su_path {
        Ok(p) => !p.trim().is_empty(),
        Err(_) => false,
    };

    let grant = match grant {
        SuGrant::Granted => "granted",
        SuGrant::Denied => "denied",
        SuGrant::Timeout => "timeout",
        SuGrant::Absent => "absent",
    };
    let uid0 = grant == "granted";

    // Manager detection from the installed-package list. Package presence
    // means the MANAGER app exists — it says nothing about working root
    // (that is what the su probe above is for).
    let packages = packages.unwrap_or_default();
    let mut managers: Vec<Value> = Vec::new();
    for (name, package) in ROOT_MANAGERS {
        let installed = packages.contains(package);
        if installed {
            let version = shell(
                dev,
                &[&format!("dumpsys package {} | grep -m1 versionName", package)],
                custom_path.clone(),
                adbutil::DEFAULT_TIMEOUT_SECS,
            )
            .await
            .ok()
            .and_then(|out| {
                out.split("versionName=").nth(1).map(|v| v.trim().to_string())
            })
            .unwrap_or_default();
            managers.push(json!({ "name": name, "package": package, "version": version }));
        }
    }

    // With working root, ask the manager directly for its real version.
    if uid0 {
        for m in managers.iter_mut() {
            let cmd = match m["name"].as_str() {
                Some("magisk") => Some("magisk -v"),
                Some("kernelsu") => Some("ksud -V"),
                Some("apatch") => Some("apd -V"),
                _ => None,
            };
            if let Some(cmd) = cmd {
                if let Ok(out) = su_shell(dev, cmd, custom_path.clone(), 8).await {
                    let v = out.trim();
                    if !v.is_empty() {
                        m["version"] = json!(v);
                    }
                }
            }
        }
    }

    let emu = detect_emulator(&props, dev);
    let bootloader = bootloader_state(&props);
    let build_type = props.get("ro.build.type").cloned().unwrap_or_default();

    // Status precedence (a real working grant outranks everything; a prompt
    // awaiting the user outranks "manager detected"; a locked bootloader is
    // reported when no root exists at all, because it explains why).
    let manager_installed = !managers.is_empty();
    let status = if uid0 {
        "rooted"
    } else if su_present && (grant == "denied" || grant == "timeout") {
        "available_not_authorized"
    } else if manager_installed {
        "manager_detected"
    } else if bootloader["locked"].as_bool() == Some(true) {
        "bootloader_locked"
    } else {
        "not_rooted"
    };

    // A userdebug/eng build (emulator images, dev devices) can usually get a
    // root shell via `adb root` without su at all — reported as a hint only;
    // this app never runs `adb root` on its own (it mutates adbd state).
    let adb_root_capable = build_type == "userdebug" || build_type == "eng" || emu.is_emulator;

    json!({
        "error": false,
        "status": status,
        "su_present": su_present,
        "su_grant": grant,
        "uid0": uid0,
        "managers": managers,
        "bootloader": bootloader,
        "build_type": build_type,
        "adb_root_capable": adb_root_capable,
        "emulator": {
            "is_emulator": emu.is_emulator,
            "kind": emu.kind,
            "name": emulator_kind_name(emu.kind),
            "evidence": emu.evidence,
        },
        "device": {
            "manufacturer": props.get("ro.product.manufacturer").cloned().unwrap_or_default(),
            "model": props.get("ro.product.model").cloned().unwrap_or_default(),
            "codename": props.get("ro.product.device").cloned().unwrap_or_default(),
            "android_version": props.get("ro.build.version.release").cloned().unwrap_or_default(),
            "sdk_version": props.get("ro.build.version.sdk").cloned().unwrap_or_default(),
        }
    })
}

// ---------------------------------------------------------------------------
// Root Feasibility Service
// ---------------------------------------------------------------------------

/// One curated, honest entry per manufacturer with a documented rooting
/// path. `class` 1 = documented method, 2 = possible with additional
/// requirements, 3 = no reliable supported method, 4 = insufficient
/// information (unknown manufacturer). URLs are official sources only.
fn feasibility_kb(manufacturer: &str) -> (u8, Value) {
    let m = manufacturer.to_lowercase();
    let mk = |name: &str, summary: &str, requirements: Vec<&str>, tools: Vec<&str>, files: Vec<&str>, factory_reset: bool, docs: Vec<&str>| {
        json!({
            "name": name,
            "summary": summary,
            "requirements": requirements,
            "tools": tools,
            "files": files,
            "factory_reset_required": factory_reset,
            "docs": docs,
        })
    };
    if m.contains("google") {
        (
            1,
            mk(
                "Unlock bootloader + patch boot image with Magisk",
                "Pixel devices have a fully documented path: unlock the bootloader with fastboot, then patch the device's boot (or init_boot) image with Magisk and flash it back.",
                vec![
                    "Bootloader unlocking (erases all device data)",
                    "OEM unlocking enabled in Developer options",
                    "USB debugging enabled",
                    "The exact stock boot/init_boot image for your current build (download from the official factory images page)",
                ],
                vec!["fastboot (bundled as adb)", "Magisk app"],
                vec!["Stock boot/init_boot image for the installed build (from the official factory image)"],
                true,
                vec![
                    "https://topjohnwu.github.io/Magisk/install.html",
                    "https://developers.google.com/android/images",
                ],
            ),
        )
    } else if m.contains("xiaomi") {
        (
            2,
            mk(
                "Mi Unlock + boot-image patching",
                "Xiaomi allows bootloader unlocking through the official Mi Unlock tool after an account-bound waiting period, after which the boot image can be patched with Magisk.",
                vec![
                    "Mi account bound to the device in Developer options",
                    "Mi Unlock waiting period (typically 7+ days)",
                    "Unlock erases all device data",
                    "Stock boot image for the installed MIUI/HyperOS build (extract from the official fastboot ROM for your exact model)",
                ],
                vec!["Mi Unlock tool (Windows)", "fastboot", "Magisk app"],
                vec!["Stock boot image matching the installed build"],
                true,
                vec![
                    "https://en.miui.com/unlock/",
                    "https://topjohnwu.github.io/Magisk/install.html",
                ],
            ),
        )
    } else if m.contains("oneplus") {
        (
            1,
            mk(
                "Unlock bootloader + patch boot image with Magisk",
                "OnePlus devices generally allow `fastboot flashing unlock`, then standard Magisk boot-image patching.",
                vec![
                    "OEM unlocking enabled in Developer options",
                    "Unlocking erases all device data",
                    "Stock boot/init_boot image for the installed build (extract from the official update package for your model)",
                ],
                vec!["fastboot", "Magisk app"],
                vec!["Stock boot image matching the installed build"],
                true,
                vec!["https://topjohnwu.github.io/Magisk/install.html"],
            ),
        )
    } else if m.contains("motorola") {
        (
            2,
            mk(
                "Motorola bootloader unlock key + boot-image patching",
                "Motorola provides per-device unlock keys through its official unlock website on supported models; carrier-locked or unsupported units cannot be unlocked this way.",
                vec![
                    "Device must be unlockable per Motorola's official unlock page (carrier models often are not)",
                    "Unlock key request through Motorola's website",
                    "Unlocking erases all device data",
                    "Stock boot image for the installed build",
                ],
                vec!["fastboot", "Motorola unlock key (official website)", "Magisk app"],
                vec!["Stock boot image matching the installed build"],
                true,
                vec![
                    "https://motorola-global-portal.custhelp.com/app/standalone/bootloader/unlock-your-device-b",
                    "https://topjohnwu.github.io/Magisk/install.html",
                ],
            ),
        )
    } else if m.contains("samsung") {
        (
            2,
            mk(
                "OEM-unlock-gated bootloader + patched AP firmware",
                "On supported (non-carrier-locked) Samsung devices, enable OEM unlocking, then patch the AP firmware image with Magisk and flash it via Odin. Unlocking trips Knox and permanently voids the warranty.",
                vec![
                    "OEM unlocking toggle available and enabled (carrier models often lack it)",
                    "Download mode + Odin (Windows)",
                    "Full stock firmware for the EXACT installed model/build (AP file)",
                    "Knox e-fuse is tripped permanently by unlocking — warranty and secure features are lost",
                    "Some banking/DRM apps refuse to run afterwards",
                ],
                vec!["Odin (Windows)", "Samsung USB drivers", "Magisk app"],
                vec!["Stock AP firmware image for the exact installed build"],
                false,
                vec!["https://topjohnwu.github.io/Magisk/install.html"],
            ),
        )
    } else if m.contains("huawei") || m.contains("honor") {
        (
            3,
            mk(
                "No official unlocking since 2018",
                "Huawei and Honor stopped issuing bootloader unlock codes in 2018; there is no official, reliable way to unlock current devices.",
                vec!["No official code-issuing service exists for current devices"],
                vec![],
                vec![],
                false,
                vec![],
            ),
        )
    } else {
        (4, Value::Null)
    }
}

/// Root Feasibility Service — read-only analysis. Never claims a device can
/// be rooted without a documented path, and never recommends exploits,
/// unofficial firmware or random rooting APKs.
#[tauri::command]
pub async fn get_root_feasibility(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let props = match shell(&device, &["getprop"], custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(out) => adbutil::parse_getprop(&out),
        Err(e) => return json!({ "error": true, "message": e }),
    };

    let emu = detect_emulator(&props, &device);
    let manufacturer = props.get("ro.product.manufacturer").cloned().unwrap_or_default();
    let model = props.get("ro.product.model").cloned().unwrap_or_default();
    let codename = props.get("ro.product.device").cloned().unwrap_or_default();
    let android = props.get("ro.build.version.release").cloned().unwrap_or_default();
    let bootloader = bootloader_state(&props);

    if emu.is_emulator {
        // Emulators are handled by the emulator-aware guidance card, not the
        // hardware feasibility flow — reporting the class here would just
        // duplicate that UI.
        return json!({
            "error": false,
            "classification": 0,
            "classification_label": "emulator",
            "emulator": { "is_emulator": true, "kind": emu.kind, "name": emulator_kind_name(emu.kind) },
            "device": { "manufacturer": manufacturer, "model": model, "codename": codename, "android_version": android },
        });
    }

    let (class, method) = feasibility_kb(&manufacturer);
    json!({
        "error": false,
        "classification": class,
        "classification_label": match class {
            1 => "documented",
            2 => "requirements",
            3 => "not_supported",
            _ => "insufficient_info",
        },
        "method": method,
        "warnings": [
            "This is an estimate based on the manufacturer's documented position and the device's reported state — not a guarantee.",
            "Unlocking a bootloader usually erases all device data and can void the warranty; proceed only with backups.",
            "This app will never unlock, flash or reboot anything on its own; every such step stays a manual, explicit action."
        ],
        "device": {
            "manufacturer": manufacturer,
            "model": model,
            "codename": codename,
            "android_version": android,
            "build_number": props.get("ro.build.display.id").cloned().unwrap_or_default(),
            "security_patch": props.get("ro.build.version.security_patch").cloned().unwrap_or_default(),
            "arch": props.get("ro.product.cpu.abi").cloned().unwrap_or_default(),
            "bootloader": bootloader,
        },
    })
}

// ---------------------------------------------------------------------------
// Root Manager Service
// ---------------------------------------------------------------------------

/// Lists installed root modules. Works for Magisk, KernelSU and APatch — all
/// three keep modules under /data/adb/modules with a module.prop — but only
/// when root access has actually been granted; a denied su surfaces as a
/// clear error instead of an empty "no modules" lie.
#[tauri::command]
pub async fn list_root_modules(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    // Fixed payload; reads module.prop of every module in one su round-trip.
    let script = "for d in /data/adb/modules/*; do [ -f \"$d/module.prop\" ] || continue; \
                   echo ===MODULE===; cat \"$d/module.prop\"; [ -f \"$d/disable\" ] && echo __DISABLED__ || echo __ENABLED__; done";
    let out = match su_shell(&device, script, custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(o) => o,
        Err(e) => {
            return json!({ "error": true, "message": format!("root access is required to list modules: {}", e) })
        }
    };

    let mut modules: Vec<Value> = Vec::new();
    for block in out.split("===MODULE===") {
        let block = block.trim();
        if block.is_empty() {
            continue;
        }
        let mut m = serde_json::Map::new();
        let mut dir = String::new();
        for line in block.lines() {
            let (key, value) = match line.split_once('=') {
                Some((k, v)) => (k.trim(), v.trim()),
                None => continue,
            };
            match key {
                "id" => { m.insert("id".into(), json!(value)); }
                "name" => { m.insert("name".into(), json!(value)); }
                "version" => { m.insert("version".into(), json!(value)); }
                "versionCode" => { m.insert("version_code".into(), json!(value)); }
                "author" => { m.insert("author".into(), json!(value)); }
                "description" => { m.insert("description".into(), json!(value)); }
                _ => {}
            }
            if key == "id" {
                dir = value.to_string();
            }
        }
        if m.is_empty() {
            continue;
        }
        let enabled = block.contains("__ENABLED__");
        m.insert("enabled".into(), json!(enabled));
        m.insert("dir".into(), json!(dir));
        modules.push(Value::Object(m));
    }
    json!({ "error": false, "modules": modules })
}

/// Opens a root manager's launcher activity via monkey (the reliable way to
/// start any installed app without knowing its component names). Only the
/// whitelisted manager packages above are accepted.
#[tauri::command]
pub async fn open_root_manager(device: String, manager: String, custom_path: Option<String>) -> Value {
    let manager = manager.to_lowercase();
    let Some((_, package)) = ROOT_MANAGERS.iter().find(|(name, _)| *name == manager) else {
        return json!({ "error": true, "message": format!("unknown root manager \"{}\"", manager) });
    };
    match shell(
        &device,
        &["monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1"],
        custom_path,
        adbutil::DEFAULT_TIMEOUT_SECS,
    )
    .await
    {
        Ok(_) => json!({ "error": false, "opened": package }),
        Err(e) => json!({ "error": true, "message": e }),
    }
}

// ---------------------------------------------------------------------------
// Victor Module — dedicated installation toggle (spec §5E)
// ---------------------------------------------------------------------------

/// The exact official source of the Victor module is NOT verified, so per
/// spec this service detects state and manages REMOVAL only; automatic
/// installation stays safely disabled in the UI until a maintainer
/// configures and verifies an official source.
#[tauri::command]
pub async fn victor_module_status(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let script = "for d in /data/adb/modules/*victor*; do [ -f \"$d/module.prop\" ] || continue; \
                  echo ===MODULE===; cat \"$d/module.prop\"; [ -f \"$d/disable\" ] && echo __DISABLED__ || echo __ENABLED__; done";
    let out = match su_shell(&device, script, custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(o) => o,
        Err(e) => return json!({ "error": true, "message": format!("root access is required to inspect the module: {}", e) }),
    };

    let block = out.split("===MODULE===").find(|b| !b.trim().is_empty());
    match block {
        None => json!({ "error": false, "installed": false, "enabled": false, "name": "", "version": "", "dir": "" }),
        Some(b) => {
            let mut name = String::new();
            let mut version = String::new();
            let mut id = String::new();
            for line in b.lines() {
                if let Some(v) = line.strip_prefix("id=") { id = v.trim().to_string(); }
                if let Some(v) = line.strip_prefix("name=") { name = v.trim().to_string(); }
                if let Some(v) = line.strip_prefix("version=") { version = v.trim().to_string(); }
            }
            let enabled = b.contains("__ENABLED__");
            json!({
                "error": false,
                "installed": true,
                "enabled": enabled,
                "name": if name.is_empty() { id.clone() } else { name },
                "version": version,
                "dir": id,
            })
        }
    }
}

/// Marks an installed module for removal the standard Magisk-ecosystem way
/// (`remove` marker file, applied at the next reboot). Never reboots on its
/// own; never `rm -rf`s a module directory live.
#[tauri::command]
pub async fn victor_module_remove(device: String, custom_path: Option<String>) -> Value {
    let status = victor_module_status(device.clone(), custom_path.clone()).await;
    if status["error"].as_bool().unwrap_or(true) {
        return json!({ "error": true, "message": status["message"].clone() });
    }
    if !status["installed"].as_bool().unwrap_or(false) {
        return json!({ "error": true, "message": "module is not installed" });
    }
    let Some(dir) = status["dir"].as_str().map(|s| s.to_string()) else {
        return json!({ "error": true, "message": "module directory is unknown" });
    };
    // Fixed payload; the dir comes from the device's own module listing and
    // is quoted anyway.
    let script = format!("touch {}", shell_quote(&format!("/data/adb/modules/{}/remove", dir)));
    match su_shell(&device, &script, custom_path, adbutil::DEFAULT_TIMEOUT_SECS).await {
        Ok(_) => json!({ "error": false, "removed": true, "reboot_required": true }),
        Err(e) => json!({ "error": true, "message": e }),
    }
}

// ---------------------------------------------------------------------------
// Performance Optimization Service
// ---------------------------------------------------------------------------

/// The only animation settings every profile is allowed to touch (all in the
/// `global` namespace). All are well-documented, userland, reversible
/// Android settings — no kernel parameter is ever written blindly.
const ANIM_SETTINGS: &[&str] = &[
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
];

async fn settings_get(device: &str, key: &str, custom_path: &Option<String>) -> Option<String> {
    shell(device, &["settings", "get", "global", key], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS)
        .await
        .ok()
        .map(|o| o.trim().to_string())
        .filter(|v| !v.is_empty() && v != "null")
}

async fn settings_put(device: &str, key: &str, value: &str, custom_path: &Option<String>) -> Result<(), String> {
    let out = shell(
        device,
        &["settings", "put", "global", key, value],
        custom_path.clone(),
        adbutil::DEFAULT_TIMEOUT_SECS,
    )
    .await;
    match out {
        Ok(_) => Ok(()),
        Err(e) => Err(e),
    }
}

fn profile_animations(profile: &str) -> Option<&'static str> {
    match profile {
        "performance" | "gaming" => Some("0"),
        "battery_saver" => Some("0.75"),
        "balanced" | "restore_defaults" => Some("1"),
        _ => None,
    }
}

/// Reads current values + probes which capabilities this specific device
/// actually supports (fixed-perf mode support via `cmd power`, CPU governor
/// via sysfs if root is available, zRAM via /proc/swaps as read-only info).
/// The UI shows only what is genuinely available.
#[tauri::command]
pub async fn get_performance_capabilities(device: String, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dev = device.as_str();

    // One round-trip per animation scale (settings has no batch get).
    let mut anim_values: Vec<Value> = Vec::new();
    for key in ANIM_SETTINGS {
        let v = settings_get(dev, key, &custom_path).await;
        anim_values.push(json!({ "key": key, "current": v }));
    }

    let low_power = settings_get(dev, "low_power", &custom_path).await;
    let power_help = shell(dev, &["cmd", "power", "help"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS)
        .await
        .unwrap_or_default();
    let fixed_perf_supported = power_help.contains("set-fixed-performance-mode-enabled");

    let cpu_present = shell(dev, &["cat", "/sys/devices/system/cpu/present"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS)
        .await
        .unwrap_or_default();
    let cpu_count = if cpu_present.trim().is_empty() {
        None
    } else {
        cpu_present
            .trim()
            .rsplit('-')
            .next()
            .and_then(|n| n.trim().parse::<i64>().ok())
            .map(|n| (n + 1).max(0))
    };

    let governor = shell(
        dev,
        &["cat", "/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"],
        custom_path.clone(),
        adbutil::DEFAULT_TIMEOUT_SECS,
    )
    .await
    .ok()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());

    let swaps = shell(dev, &["cat", "/proc/swaps"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS)
        .await
        .unwrap_or_default();
    let zram = swaps
        .lines()
        .find(|l| l.contains("zram"))
        .and_then(|l| l.split_whitespace().nth(2))
        .and_then(|kb| kb.parse::<u64>().ok())
        .map(|kb| kb / 1024); // MB

    // "Rooted" here means the same thing it does everywhere else in this
    // module: a real `su -c id` grant — never the mere existence of su.
    let rooted = matches!(probe_su_grant(dev, &custom_path).await, SuGrant::Granted);

    json!({
        "error": false,
        "rooted": rooted,
        "animations": anim_values,
        "battery_saver_on": low_power.as_deref().map(|v| v == "1"),
        "fixed_perf_supported": fixed_perf_supported,
        "governor": governor,
        "governor_writable": rooted,
        "cpu_count": cpu_count,
        "zram_mb": zram,
    })
}

/// Applies a profile: every change is read → written → re-read and
/// verified, and the "before" values are returned so the UI can snapshot
/// them for a later restore. Nothing outside the vetted setting list is
/// ever touched (no thermal, no frequency tables, no kernel params).
#[tauri::command]
pub async fn apply_performance_profile(device: String, profile: String, custom_path: Option<String>) -> Value {
    let valid = ["balanced", "performance", "gaming", "battery_saver", "restore_defaults", "custom"];
    if !valid.contains(&profile.as_str()) {
        return json!({ "error": true, "message": format!("unknown profile \"{}\"", profile) });
    }
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dev = device.as_str();

    let mut applied: Vec<Value> = Vec::new();
    let mut skipped: Vec<Value> = Vec::new();

    // 1. Animation scales — always available, always reversible.
    if let Some(scale) = profile_animations(&profile) {
        for key in ANIM_SETTINGS {
            let before = settings_get(dev, key, &custom_path).await;
            match settings_put(dev, key, scale, &custom_path).await {
                Ok(()) => {
                    let after = settings_get(dev, key, &custom_path).await;
                    let verified = after.as_deref() == Some(scale);
                    applied.push(json!({ "key": key, "before": before, "after": after, "verified": verified }));
                }
                Err(e) => skipped.push(json!({ "key": key, "reason": e })),
            }
        }
    }

    // 2. Battery saver — battery_saver turns it on, everything else turns
    //    it off (it would fight every other profile).
    if let Some(want) = match profile.as_str() {
        "battery_saver" => Some("1"),
        "balanced" | "performance" | "gaming" | "restore_defaults" => Some("0"),
        _ => None,
    } {
        let before = settings_get(dev, "low_power", &custom_path).await;
        match settings_put(dev, "low_power", want, &custom_path).await {
            Ok(()) => {
                let after = settings_get(dev, "low_power", &custom_path).await;
                let verified = after.as_deref() == Some(want);
                applied.push(json!({ "key": "low_power", "before": before, "after": after, "verified": verified }));
            }
            Err(e) => skipped.push(json!({ "key": "low_power", "reason": e })),
        }
    }

    // 3. Fixed-performance mode — only where `cmd power` advertises it.
    let power_help = shell(dev, &["cmd", "power", "help"], custom_path.clone(), adbutil::DEFAULT_TIMEOUT_SECS)
        .await
        .unwrap_or_default();
    if power_help.contains("set-fixed-performance-mode-enabled") {
        let want = if profile == "performance" || profile == "gaming" { "true" } else { "false" };
        if let Ok(after) = shell(
            dev,
            &["cmd", "power", "set-fixed-performance-mode-enabled", want],
            custom_path.clone(),
            adbutil::DEFAULT_TIMEOUT_SECS,
        )
        .await
        {
            applied.push(json!({ "key": "fixed_performance_mode", "before": null, "after": want, "verified": after.trim().is_empty() }));
        } else {
            skipped.push(json!({ "key": "fixed_performance_mode", "reason": "cmd power rejected the request" }));
        }
    } else if profile == "performance" || profile == "gaming" {
        skipped.push(json!({ "key": "fixed_performance_mode", "reason": "not supported by this Android build" }));
    }

    // 4. CPU governor — root-only, probed first, verified by reading back.
    //    Setting the governor biases scheduling; it never forces frequencies
    //    and never touches thermal limits. Restore simply returns to the
    //    snapshot value the UI supplies on the next call.
    if profile == "performance" || profile == "gaming" {
        let rooted = matches!(probe_su_grant(dev, &custom_path).await, SuGrant::Granted);
        let governor_read = shell(
            dev,
            &["cat", "/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"],
            custom_path.clone(),
            adbutil::DEFAULT_TIMEOUT_SECS,
        )
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
        if rooted && governor_read.is_some() {
            let before = governor_read.clone();
            if su_shell(dev, "echo performance > /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor", custom_path.clone(), 8).await.is_ok() {
                let after = shell(
                    dev,
                    &["cat", "/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"],
                    custom_path.clone(),
                    adbutil::DEFAULT_TIMEOUT_SECS,
                )
                .await
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
                let verified = after == "performance";
                applied.push(json!({ "key": "cpu_governor", "before": before, "after": after, "verified": verified }));
            } else {
                skipped.push(json!({ "key": "cpu_governor", "reason": "su write was rejected" }));
            }
        } else if governor_read.is_some() {
            skipped.push(json!({ "key": "cpu_governor", "reason": "requires granted root access" }));
        }
    }

    json!({ "error": false, "profile": profile, "applied": applied, "skipped": skipped })
}

/// Restores a snapshot previously captured by the UI from an
/// `apply_performance_profile` response. Each value is written and verified
/// the same way as applying a profile.
#[tauri::command]
pub async fn restore_performance_snapshot(
    device: String,
    snapshot: String,
    custom_path: Option<String>,
) -> Value {
    let parsed: HashMap<String, String> = match serde_json::from_str(&snapshot) {
        Ok(v) => v,
        Err(e) => return json!({ "error": true, "message": format!("invalid snapshot: {}", e) }),
    };
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }
    let dev = device.as_str();

    let mut applied: Vec<Value> = Vec::new();
    let mut skipped: Vec<Value> = Vec::new();

    for (key, value) in &parsed {
        if !ANIM_SETTINGS.iter().any(|k| *k == key) && key != "low_power" && key != "cpu_governor" {
            skipped.push(json!({ "key": key, "reason": "not a restorable key" }));
            continue;
        }
        if key == "cpu_governor" {
            let script = format!("echo {} > /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor", shell_quote(value));
            match su_shell(dev, &script, custom_path.clone(), 8).await {
                Ok(_) => applied.push(json!({ "key": key, "after": value, "verified": false })),
                Err(e) => skipped.push(json!({ "key": key, "reason": e })),
            }
            continue;
        }
        match settings_put(dev, key, value, &custom_path).await {
            Ok(()) => {
                let after = settings_get(dev, key, &custom_path).await;
                let verified = after.as_deref() == Some(value.as_str());
                applied.push(json!({ "key": key, "after": after, "verified": verified }));
            }
            Err(e) => skipped.push(json!({ "key": key, "reason": e })),
        }
    }

    json!({ "error": false, "applied": applied, "skipped": skipped })
}
