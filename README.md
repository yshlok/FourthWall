# FourthWall

**FourthWall** is an Adobe After Effects CEP extension (`v0.16.4`) built for fast timeline editing, keyframe graph shaping, preset shortcuts, and FFmpeg-powered dead-frame / scene-cut analysis.

> **Compatibility:** Adobe After Effects `17.0` (`2020`) and newer (`AEFT [17.0,99.9]`, CSXS 9+).

---

## Features

### 1. Layers
- **Create Layer & Export:** One-click creation for **Null**, **Adjustment**, **Solid**, **Camera**, and **Text** layers (with optional parenting of selected layers), plus **Export** to queue one or more selected layers in the Render Queue (AVI by default when available) trimmed strictly to each layer's frame-snapped length at the active comp's dimensions.
- **Layer Shortcuts:**
  - **New Comp** & **Comp Settings** dialogs
  - **Precomp Tog** (precompose selected layers together) & **Precomp Sep** (precompose each selected layer separately)
  - **Unprecomp**
  - **Sequence** (sequence selected layers back-to-back)
  - **Tracking** (add a Tracking animator to selected text layers)
  - **Overlay** (switch selected layers to Overlay blending mode)
  - **Audio Keys** (convert selected layer audio to keyframes)
  - **Split Scene** (FFmpeg scene-cut detection and automatic layer splitting, with fast exact packet seeking on long videos)
  - **Frame Blend** (enable Pixel Motion frame blending on selected layers)
  - **Motion Blur** (enable motion blur on selected layers)
- **Align:** 6-way edge/center alignment (**Left**, **H-Center**, **Right**, **Top**, **V-Center**, **Bottom**) targeted to either **Composition** or **Selection**.
- **Remove Dead Frames:**
  - **Detect:** Scans selected video footage with FFmpeg (`Exact duplicates`, `Near duplicates`, or `High` sensitivity) and places Time Remapping keyframes on unique frames — featuring fast PTS packet seeking so short trims inside long (20–50+ min) videos scan quickly.
  - **Regroup:** Packs detected Time Remap keyframes cleanly onto consecutive composition frames.
  - **Precompose:** Precomposes selected layers right alongside Detect/Regroup.
- **Clear Disk Cache:** One-click trigger for After Effects' `All Disk Cache…` command.

### 2. Flow (Cubic Bézier Curve Editor)
- Interactive 2-handle cubic Bézier graph with live numeric coordinates (`X1, Y1, X2, Y2`), overshoot support, and persistent last-used curve across AE restarts.
- **Reverse** (mirrors the current easing curve), **Read** (samples easing from two adjacent keyframes), and **Apply**.
- Built-in & custom saved **Curve Library** (`Ease in & out`, `Ease in`, `Ease out`, `Linear`, plus user-saved curves).

### 3. Presets
- One-click `.ffx` preset shortcut manager with live search, drag-and-drop / keyboard reordering (**Arrange**), and toggleable **Stack effects** mode (keep existing effects/animators vs replace).

---

## Processing Scope
FourthWall performs **no video rendering, frame interpolation, or media file export** — all layer/curve/preset actions run directly via After Effects ExtendScript. The only external tool invocations are read-only FFmpeg memory pipes used by **Detect** and **Split Scene**.

---

## Installation

1. **Copy the extension** into your Adobe CEP extensions directory:
   - Windows: `%APPDATA%\Adobe\CEP\extensions\FourthWall`
2. **FFmpeg requirement** (only needed for **Detect** and **Split Scene**):
   - Place `ffmpeg.exe` inside `FourthWall\bin\ffmpeg.exe` (or ensure `ffmpeg` is available on `PATH`).
3. **Enable unsigned CEP extensions** (Windows Registry, `HKCU:\Software\Adobe\CSXS.9` through `CSXS.15`):
   - Set string value `PlayerDebugMode` = `1`.
4. Restart After Effects and open **Window → Extensions → FourthWall**.
