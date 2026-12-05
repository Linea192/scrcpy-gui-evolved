# 📖 ScrcpyGUI v4 - User Guide

This guide provides everything you need to know to get started with ScrcpyGUI, from initial setup to advanced feature usage.

---

## 📋 Table of Contents
1. [Prerequisites](#-prerequisites)
2. [Installation Guide](#-installation-guide)
3. [Android Device Setup](#-android-device-setup)
4. [Connecting Your Device](#-connecting-your-device)
5. [Feature Guide](#-feature-guide)
6. [Troubleshooting](#-troubleshooting)

---

## 🛠 Prerequisites

Before using ScrcpyGUI, ensure you have the following:

- **Android Device**: Running Android 5.0 or higher (Android 12+ required for Camera Mode, Android 11+ for Desktop Mode).
- **USB Cable**: A high-quality data cable (avoid charging-only cables).
- **PC**: Windows, macOS, or Linux.
- **Scrcpy Binaries**: **Already included** — the installers ship with the complete official scrcpy runtime (scrcpy, adb, scrcpy-server and all required libraries). You can still provide your own binaries via a custom folder at any time.

---

## 🚀 Installation Guide

### 🪟 Windows
1. Download the latest `*-setup.exe` (or `.msi`) from the [Releases](https://github.com/kil0bit-kb/scrcpy-gui/releases) page. Prefer the **portable** `*-portable.zip` if you want no installation at all — just extract and run.
2. Run the installer. No admin rights are required (per-user install), and everything the app needs — including `scrcpy`, `adb` and `scrcpy-server` — is installed with it.
3. Verify the bundled runtime at any time: the installed `scrcpy-bin` folder next to `ScrcpyGUI.exe` contains a `DEPS-INFO.txt` listing the exact scrcpy version, source URL and SHA-256 checksums.
4. **Smart Setup & Automated Updates**: The app continuously checks your bundled/local `scrcpy` against Genymobile's latest official release and offers a beautiful one-click update modal when a newer one is available.

### 🍎 macOS
1. Download the `.dmg` file matching your architecture (**Intel** or **Apple Silicon/M1/M2**).
2. Drag the **ScrcpyGUI** icon into your **Applications** folder.
3. **Security Note**: Since the app is not signed by Apple, you may need to:
   - Go to **System Settings > Privacy & Security**.
   - Scroll down to "Security" and click **Open Anyway**.

### 🐧 Linux
1. Download the `.AppImage` or `.deb` package. Both bundle the official scrcpy runtime (`scrcpy`, `adb`, `scrcpy-server`), so no separate scrcpy/adb installation is needed.
2. **AppImage**: Right-click -> Properties -> Permissions -> **Allow executing file as program**. Double-click to run.
3. **Dependencies**: Ensure you have the following installed if you encounter issues:
   ```bash
   sudo apt install libgtk-3-dev libwebkit2gtk-4.1-dev
   ```

---

## 📱 Android Device Setup

You must enable **Developer Options** and **USB Debugging** on your phone for ScrcpyGUI to communicate with it.

### 1. Enable Developer Options
1. Open **Settings** on your Android device.
2. Go to **About Phone** (usually at the bottom).
3. Find the **Build Number** and tap it **7 times** rapidly.
4. You will see a toast message: "You are now a developer!"

### 2. Enable USB Debugging
1. Go back to the main **Settings** menu.
2. Go to **System > Developer Options** (or search for it).
3. Toggle ON **USB Debugging**.
4. **Important for Mice/Keyboards**: If you see options like **Install via USB** or **USB Debugging (Security Settings)**, enable them too.

---

## 🌐 Connecting Your Device

### USB Connection (Recommended)
1. Plug your phone into your PC via USB.
2. A prompt will appear on your phone: "Allow USB Debugging?".
3. Check **Always allow from this computer** and tap **Allow**.
4. In ScrcpyGUI, click the **Refresh** button in the header if the device doesn't appear automatically.

### Wireless Connection (Android 11+)
1. Ensure both your Phone and PC are on the **same Wi-Fi network**.
2. In **Developer Options**, toggle ON **Wireless Debugging**.
3. Tap on the **Wireless Debugging** text to enter its settings.
4. In ScrcpyGUI, click the **🌐 Wireless Connect** button in the sidebar.
5. Tap **Pair device with pairing code** on your phone.
6. Enter the **IP Address**, **Port**, and **Pairing Code** shown on your phone into ScrcpyGUI.
7. Once paired, ScrcpyGUI will remember your device for future one-click connections!

---

## 🎮 Feature Guide

### ⌨️ HID Keyboard & Mouse (OTG Mode)
ScrcpyGUI v4 features advanced hardware simulation (HID) for a lag-free experience.
- **HID Keyboard**: Simulates a real USB keyboard. This is the **only way** to fix issues with Polish accents, special characters, and international layouts.
- **HID Mouse**: Provides a high-precision, native cursor feel. Eliminates the "double cursor" or lag found in standard mirroring.
- **Pure HID (No Mirror)**: Perfect for when you only want to use your PC as a "controller" for your phone (e.g., typing long messages or playing games while looking at the phone screen).

### 📹 Pro Camera Mode (Webcam)
Turn your phone into a professional, hardware-controlled webcam.
1. Change **Capture Source** to **Camera**.
2. **Scan Lenses**: Click the **Refresh Lenses** button. ScrcpyGUI will instantly scan your phone and populate a spacious dropdown with all physical camera lenses, native resolutions, and zoom capabilities.
3. **Select Camera**: Select your desired lens (e.g., Ultra-Wide, Front, or Main Back) from the list.
4. **Advanced Controls**:
   - **Camera Torch**: Toggle your device's physical flashlight on or off directly from the GUI.
   - **Camera Zoom**: Adjust the dynamic zoom level slider (1.0x to 5.0x) to frame your feed perfectly.
   - **Failsafe Resolution**: Standard high-megapixel phone lenses can crash scrcpy if launched at their native 4:3 photo resolution (e.g., `4080x3060`) due to hardware video encoder limits. ScrcpyGUI automatically maps your selected resolution and defaults to a safe 1080p standard size (`1920x1080`), ensuring a crash-free experience.
   - **FPS**: Set to **Auto** (recommended) to let your device run at its native capture frame rate, or select **30 FPS**.
5. **OBS Integration**: Open **OBS Studio**, add a "Window Capture" source, and select the ScrcpyGUI window. Use OBS's **Virtual Camera** to use your phone in Zoom, Teams, or Discord.

### 🖥️ Desktop Mode (Virtual Display)
Turn your Android device into a secondary workspace or virtual monitor.
1. Change **Capture Source** to **Desktop**.
2. **Flex Display**: Toggle ON **Flex Display**. Dragging and resizing the scrcpy client window borders on your computer will dynamically scale the resolution and aspect ratio of your phone's virtual display on the fly to fit your window perfectly with no black bars.
3. **Background Color**: Customize the window borders or letterbox border colors by typing in a hex value (e.g., `#2b2d42`) with a live preview swatch.
4. **Keep Active**: Enable **Keep Active** to simulate activity and prevent the virtual display from turning off or sleeping during mirroring sessions.

### 🖥 Graphics Renderer (Render API)
You can choose which graphics renderer scrcpy should request for video display.

- **Auto**: Recommended default. Lets scrcpy choose the best renderer.
- **Manual Selection**: Options like Direct3D, OpenGL, OpenGL ES, Metal, or Software may appear.

Renderer choices are **capability-aware**:

- ScrcpyGUI reads what your installed scrcpy build advertises.
- ScrcpyGUI filters options by your host OS.
- Unsupported options are hidden automatically (e.g. Metal is only shown on macOS).

### 📂 File Transfers & APKs
- **Install Apps**: Just drag an `.apk` file from your PC and drop it anywhere into the ScrcpyGUI window.
- **Transfer Files**: Drag any file into the window to automatically push it to your device's `/sdcard/Download/` folder.

### 🧭 Main Sections (Tabs)

The main navigation bar below the header switches between the app's sections. Your last tab is remembered between launches, and the device sidebar stays available on every tab.

#### 🏠 Home
- A live overview of the selected device: model, manufacturer, Android version and API level, battery level and charging state, screen resolution and density, architecture, build number and security patch, plus the connection type (USB / wireless / emulator).
- Everything shown is read from the device itself — press **Refresh** for a fresh read.

#### 🛡️ Root
- **Root Status**: real detection — "Rooted" is only ever reported from an actual `su` grant (`su -c id` returning `uid=0`), never from the existence of a `su` file. Distinguishes *root available but not authorized* (the prompt is waiting on the device) from *root manager detected* (Magisk / KernelSU / APatch installed) and *bootloader locked*.
- **Emulator Detection**: AVD, Genymotion, BlueStacks, LDPlayer, Nox and MEmu are recognized from device properties, and the tab shows environment-specific rooting instructions instead of generic advice.
- **Feasibility Checker**: for physical devices, an honest per-manufacturer estimate (documented method / possible with requirements / no reliable method / insufficient information) with requirements, tools, files and official documentation links. It never claims every device can be rooted, and it never unlocks or flashes anything.
- **Root Modules**: with granted root, list installed modules with their versions and enabled state; open your root manager from here.
- **Performance Optimization**: a dedicated toggle with **Balanced / Performance / Gaming / Battery Saver / Custom** profiles. Before applying, the current values are snapshotted; every change is applied only where the device supports it, verified by reading it back, and **Restore** brings the snapshot back. Thermal protections are never touched.
- **Victor Module**: the toggle reflects the module's *real* installation state. Automatic installation stays disabled until the module's official source is configured and verified — configure the source in the field provided.

#### 🖥️ DEX
- **Enable DEX** starts a desktop workspace on the device: a resizable scrcpy virtual display (choose a preset or custom size and DPI, keep-awake included). Stop it with the same toggle.
- **App Launcher**: list installed apps, search them, launch them straight onto the desktop display and stop them again. If no desktop session is running, the launcher says so instead of pretending.
- **Media Controls**: play/pause, next/previous and volume keys delivered to the active media session, exactly like hardware media keys, plus a "now playing" check.
- **File Manager**: browse the device's shared storage (`/sdcard`), navigate folders, create folders, delete (with confirmation), download files to your PC and upload files to the device's Downloads.

#### ⚙️ Settings
- Everything in one place: the five themes, light/dark/system colour mode, all eight languages, the scrcpy engine status and binary folder, the setup guide restart and the connection-history reset.

---

## 🔧 Troubleshooting

- **Device not found?**: Try a different USB port or cable. Ensure "USB Debugging" is still active.
- **Laggy video?**: Lower the **Bitrate** (8M-12M is usually perfect) or the **Resolution**.
- **ADB Error?**: If commands are failing, click the **Kill ADB** button in the sidebar. This resets the connection bridge without closing the app.
- **Binary Error?**: If the app says it cannot find scrcpy, use the **Downloader** in the top right corner.

---

*Found a bug or have a suggestion? Open an issue on [GitHub](https://github.com/kil0bit-kb/scrcpy-gui/issues)!*
