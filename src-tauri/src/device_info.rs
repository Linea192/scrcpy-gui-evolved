//! Device Detection Service — the real device facts behind the Home tab.
//!
//! One `getprop` dump plus one combined `dumpsys battery` / `wm size` /
//! `wm density` call produce the whole overview, so opening the Home tab
//! costs two adb spawns instead of one per fact.

use crate::adbutil::{self, shell};
use serde_json::{json, Value};

fn prop_or_empty(map: &std::collections::HashMap<String, String>, key: &str) -> String {
    map.get(key).cloned().unwrap_or_default()
}

/// Battery facts from `dumpsys battery` output. Charging detection accepts
/// the common status codes (2=charging, 3=discharging, 4=not charging,
/// 5=full) and the "powered" flags some OEM builds report instead.
fn parse_battery(output: &str) -> (Option<i32>, Option<bool>, Option<bool>) {
    let mut level: Option<i32> = None;
    let mut status: Option<i32> = None;
    let mut powered = false;
    for line in output.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("level:") {
            level = rest.trim().parse().ok();
        } else if let Some(rest) = line.strip_prefix("status:") {
            status = rest.trim().parse().ok();
        } else if (line.starts_with("AC powered:")
            || line.starts_with("USB powered:")
            || line.starts_with("Wireless powered:"))
            && line.ends_with("true")
        {
            powered = true;
        }
    }
    let charging = match status {
        Some(2) => Some(true),
        Some(3) | Some(4) => Some(false),
        // Unknown status codes: fall back to the power-source flags.
        _ if level.is_some() => Some(powered),
        _ => None,
    };
    (level, charging, Some(powered))
}

/// Parses `wm size` / `wm density` output, preferring the "Override" line
/// (the resolution Android actually renders at, e.g. after display-size
/// changes) over the "Physical" line.
fn parse_wm_field(output: &str) -> Option<String> {
    let mut physical: Option<String> = None;
    let mut override_: Option<String> = None;
    for line in output.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("Physical ") {
            physical = rest.strip_prefix("size: ").or_else(|| rest.strip_prefix("density: ")).map(|s| s.to_string());
        } else if let Some(rest) = line.strip_prefix("Override ") {
            override_ = rest.strip_prefix("size: ").or_else(|| rest.strip_prefix("density: ")).map(|s| s.to_string());
        }
    }
    override_.or(physical)
}

/// Connection kind inferred from the adb serial shape — `IP:port` is a
/// wireless connection, `emulator-*` is an emulator transport, everything
/// else is USB. (mDNS serials are long `adb-...` names; adb rewrites them
/// to the real `IP:port` once connected, so no special case is needed.)
fn connection_kind(serial: &str) -> &'static str {
    if serial.starts_with("emulator-") {
        "emulator"
    } else if serial.contains(':') {
        "wireless"
    } else {
        "usb"
    }
}

#[tauri::command]
pub async fn get_device_overview(device: String, custom_path: Option<String>) -> Value {
    run_overview(&device, custom_path).await
}

async fn run_overview(device: &str, custom_path: Option<String>) -> Value {
    if device.trim().is_empty() {
        return json!({ "error": true, "message": "no device selected" });
    }

    let props = match shell(
        device,
        &["getprop"],
        custom_path.clone(),
        adbutil::DEFAULT_TIMEOUT_SECS,
    )
    .await
    {
        Ok(out) => adbutil::parse_getprop(&out),
        Err(e) => return json!({ "error": true, "message": e }),
    };

    let combined = shell(
        device,
        &[
            "dumpsys battery; echo ===WM_SIZE===; wm size; echo ===WM_DENSITY===; wm density",
        ],
        custom_path,
        adbutil::DEFAULT_TIMEOUT_SECS,
    )
    .await
    .unwrap_or_default();

    let mut battery_text = combined.as_str();
    let wm_size_text = combined
        .find("===WM_SIZE===")
        .and_then(|i| combined.get(i + "===WM_SIZE===".len()..))
        .and_then(|rest| rest.find("===WM_DENSITY===").map(|j| &rest[..j]))
        .unwrap_or("");
    let wm_density_text = combined
        .find("===WM_DENSITY===")
        .map(|i| &combined[i + "===WM_DENSITY===".len()..])
        .unwrap_or("");
    if let Some(i) = combined.find("===WM_SIZE===") {
        battery_text = &combined[..i];
    }

    let (level, charging, powered) = parse_battery(battery_text);

    let manufacturer = prop_or_empty(&props, "ro.product.manufacturer");
    let model = prop_or_empty(&props, "ro.product.model");
    let codename = prop_or_empty(&props, "ro.product.device");
    let brand = prop_or_empty(&props, "ro.product.brand");
    let android = prop_or_empty(&props, "ro.build.version.release");
    let sdk = prop_or_empty(&props, "ro.build.version.sdk");
    let patch = prop_or_empty(&props, "ro.build.version.security_patch");
    let build_id = prop_or_empty(&props, "ro.build.display.id");
    let abilist = prop_or_empty(&props, "ro.product.cpu.abilist");
    let abi = if abilist.is_empty() {
        prop_or_empty(&props, "ro.product.cpu.abi")
    } else {
        abilist.split(',').next().unwrap_or("").to_string()
    };
    let serial_prop = prop_or_empty(&props, "ro.serialno");
    let build_type = prop_or_empty(&props, "ro.build.type");

    json!({
        "error": false,
        "device": device,
        "connection": connection_kind(device),
        "manufacturer": manufacturer,
        "brand": brand,
        "model": model,
        "codename": codename,
        "android_version": android,
        "sdk_version": sdk,
        "security_patch": patch,
        "build_id": build_id,
        "build_type": build_type,
        "abi": abi,
        "serial_prop": serial_prop,
        "battery": {
            "level": level,
            "charging": charging,
            "powered": powered,
        },
        "display": {
            "resolution": parse_wm_field(wm_size_text),
            "density": parse_wm_field(wm_density_text),
        },
    })
}
