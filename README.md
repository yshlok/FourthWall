# FourthWall

**FourthWall** is an Adobe After Effects CEP extension (`v0.18.0`) built for fast timeline editing, keyframe graph shaping, preset shortcuts, adaptive FFmpeg duplicate-frame detection, and native Render Queue exporting.

> **Compatibility:** Adobe After Effects `17.0` (`2020`) and newer (`AEFT [17.0,99.9]`, CSXS 9+).

---

## Features

### 1. Layers
- **Create Layer:** One-click creation for **Null**, **Adjustment**, **Solid**, **Camera**, and **Text** layers, with optional automatic parenting of selected layers.
- **Layer Shortcuts:**
  - **New Comp** & **Comp Settings** dialogs
  - **Precomp Tog** (precompose selected layers together) & **Precomp Sep** (precompose each selected layer separately)
  - **Unprecomp**
  - **Sequence** (sequence selected layers back-to-back)
  - **Tracking** (add a Tracking animator to selected text layers)
  - **Overlay** (switch selected layers to Overlay blending mode)
  - **Audio Keys** (convert selected layer audio to keyframes)
  - **Split Scene** (shortcut to After Effects' native **Scene Edit Detection…** command)
  - **Frame Blend** (enable Pixel Motion frame blending on selected layers)
  - **Motion Blur** (enable motion blur on selected layers)
- **Align:** 6-way edge/center alignment (**Left**, **H-Center**, **Right**, **Top**, **V-Center**, **Bottom**) targeted to either **Composition** or **Selection**.
- **Clear Disk Cache:** One-click trigger for After Effects' `All Disk Cache…` command.

### 2. Flow (Cubic Bézier Curve Editor)
- Interactive 2-handle cubic Bézier graph with live numeric coordinates (`X1, Y1, X2, Y2`), overshoot support, and persistent last-used curve across AE restarts.
- **Reverse** (mirrors the current easing curve), **Read** (samples easing from two adjacent keyframes), and **Apply**.
- Built-in & custom saved **Curve Library** (`Ease in & out`, `Ease in`, `Ease out`, `Linear`, plus user-saved curves).

### 3. Presets
- One-click `.ffx` preset shortcut manager with live search, drag-and-drop / keyboard reordering (**Arrange**), and toggleable **Stack effects** mode (keep existing effects/animators vs replace).

### 4. Export
- **Remove Dead Frames:**
  - **Detect:** Adaptive YUV420p streaming analysis (`Exact`, `Fine`, `Balanced`, or `Aggressive` sensitivity) that filters out encoder grain and B-frame flicker to keep only genuinely moving frames, with fast PTS packet seeking on long videos.
  - **Regroup:** Packs detected Time Remap keyframes cleanly onto consecutive composition frames.
  - **Precompose:** Precomposes selected layers cleanly.
- **Render Queue Export:**
  - Always applies **Best Settings** for Render Settings.
  - **Output Module:** Choose natively between **AVI (Lossless)** *(default)*, **H.264**, **JPEG Sequence**, **PNG Sequence**, **QuickTime**, **MP3**, and **WAV**.
  - **Output To:** Pick and remember a render destination folder (or reset to project/AE default).
  - Queues each selected clip/precomp separately at its exact frame-snapped length using the active comp's dimensions and look (named after each layer/precomp), or queues the full work area when nothing is selected.

---

## Installation

1. **Copy the extension** into your Adobe CEP extensions directory (or run `Install FourthWall.bat`):
   - Windows: `%APPDATA%\Adobe\CEP\extensions\FourthWall`
2. **FFmpeg requirement** (needed only for **Detect**):
   - Place `ffmpeg.exe` inside `FourthWall\bin\ffmpeg.exe` (or ensure `ffmpeg` is available on `PATH`).
3. **Enable unsigned CEP extensions** (Windows Registry, `HKCU:\Software\Adobe\CSXS.9` through `CSXS.15`):
   - Set string value `PlayerDebugMode` = `1`.
4. Restart After Effects and open **Window → Extensions → FourthWall**.
