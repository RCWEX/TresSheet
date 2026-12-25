<div align="center">

# TresSheet

**A lightweight, standalone spreadsheet editor for Godot `.tres` resources**

[简体中文](./README.md) | English

![Main grid and multi-selection copy/paste](https://github.com/user-attachments/assets/5634dd08-8757-4ada-8841-87e1829b123c)

| Texture Preview & Flattened SubResource Grid | 2D Filtering & SubResource Side Drawer |
| :---: | :---: |
| ![Texture preview](https://github.com/user-attachments/assets/33c19724-b48b-44bd-bb66-f4d8ac5f8ef8) | ![SubResource drawer](https://github.com/user-attachments/assets/492e2d3b-d128-4367-84c5-34b7e3ce9695) |

</div>

---

## Why TresSheet?

Editing dozens of `.tres` resource files one by one inside the Godot Inspector is tedious and makes side-by-side balancing difficult. Managing data in external spreadsheets like Excel often leads to sync issues with your GDScript classes.

**TresSheet** is a lightweight (~10 MB), standalone desktop spreadsheet editor for Godot `.tres` files. **No Godot plugin installation required, and zero clutter in your `addons/` folder.** Just open your Godot project directory and edit your resources like a native spreadsheet.

## Positioning & Best Fit

TresSheet is designed as a lightweight native `.tres` sheet editor for small-to-medium indie games—ready to use out of the box without setting up an Excel export pipeline. It is especially well-suited for entity configs of a few dozen entries per table that include icons, inline `SubResource`s, typed dictionaries, or component references. Its support for Godot's native localization `.csv` files serves strictly as a standard plain-text bridge (so you can inspect and tweak translations while tuning `.tres` data), rather than a heavyweight `.xlsx` import/export suite or translation management platform. For traditional table-driven projects with thousands of pure-numeric rows, an Excel/CSV export workflow is still recommended.

## Features

- **Zero-Intrusion & Portable**: Standalone Tauri v2 desktop app—edit game data without even launching the Godot Editor.
- **Native `.tres` Read/Write**: Parses your `.gd` resource scripts, `enum`s, and `@export_group` sections. Supports inline **`SubResource`** editing, typed **`Dictionary[K, V]`**, primitives, booleans, strings, arrays, enums, and resource pickers with `Texture2D` thumbnail previews.
- **Flexible SubResource, Array & Dictionary Flattening**: Inline `SubResource`s, arrays, and typed `Dictionary[K, V]` fields can be **flattened directly into the main grid** (by field, index, or entry) for side-by-side comparison and batch copy/paste, or edited in the **side drawer panel** for focused inspection; flattened expand states persist per project and sheet. Typed dictionaries also support same-sheet `String` / `StringName` key autocomplete and one-click filling of all enum keys for `Dictionary[Enum, V]`.
- **Lightweight Godot Localization `.csv` Integration**: Automatically detects Godot's native localization `.csv` files in the project, allowing locale preview switching and inline editing directly from the toolbar. Includes a multi-locale translation popover for inspecting/editing all locales or adding new keys, RFC 4180 lossless write-back, and a unified undo stack and diff-review save flow shared with `.tres` edits.
- **Clean Data-First Layout & Bilingual UI**: Toggle between Transposed (fields as rows) and Classic (files as rows) views, set custom property display aliases, sort files freely, and spot overrides at a glance with dimmed default-value styling. Ships with full **Simplified Chinese / English** UI—auto-detects your system language on first launch and hot-switches from the **Display Settings** header or the welcome screen.
- **Excel-Like Workflow**:
  - **Keyboard Navigation & Split Hit-Zones**: Click to focus, double-click or press `F2` to edit, press `Enter` to confirm and move down, and navigate smoothly with Arrow keys and `Tab`. Boolean cells split checkbox toggle vs. focus selection, and enum cells split label vs. arrow hit-zones to avoid accidental dropdown opens when selecting.
  - **Smooth Viewport Scrolling**: Supports vertical wheel scrolling, `Shift + Wheel` horizontal scrolling, and smooth arrow-key panning when no cell is focused (`Esc`).
  - **Multi-Selection & Batch Paste**: Supports drag-select, `Shift+Click` range select, and `Ctrl+Click` discrete selection. Supports **1-to-N broadcast paste** and **block-to-block paste** (including full single-cell and multi-cell copy/paste for array cells), with strict type validation (incompatible cells are safely skipped) and deep cloning for reference types.
  - **Safe & Clear Feedback**: Emerald highlight for copy source regions, layered `Esc` dismissal, and single-step `Ctrl+Z` / `Ctrl+Y` undo/redo across batch edits, resets, and localization `.csv` changes.
- **2D Orthogonal Filtering**: Split **Search fields** (supports `#` toggle or `#` prefix to filter strictly by group name) and **Search files** inputs for instant cross-filtering.
- **Quick Context Actions**: Right-click files to clone `.tres` or copy raw text; right-click cells to edit, copy, paste, reset to default, open the translations popover, or fill all missing enum keys on an enum dictionary.

## Getting Started

1. Download the latest Windows archive (current release: `v1.1.0`) from **[Releases](../../releases)** and extract it.
2. Run `TresSheet.exe` (workspace mappings, flattened expand states, and settings are stored portably in a local `data/` folder beside the executable).
3. Select your Godot project folder and click **`+ New`** in the sidebar to create a sheet mapping (linking a Resource class to its `.tres` directory). If the project contains Godot native localization `.csv` files, they are detected automatically for toolbar locale preview and inline editing.
4. To switch the interface language at any time, use the toggle on the welcome screen or in the **Display Settings** popover header.

## Current Limitations

- Editing **untyped** `Dictionary` fields is currently not supported (typed `Dictionary[K, V]` is supported; for fixed field schemas, strongly typed `SubResource` classes are still recommended).
- Pre-built binaries are currently provided for Windows only; macOS and Linux users can build from source below.

## Disclaimer

- **Always back up your project or commit to Git first**: While tested daily on a Godot 4.x project, edge cases in custom `.gd` / `.tres` syntax may exist. Please verify on a backed-up project before editing production data.
- **Windows SmartScreen Warning**: Because this free open-source binary is not code-signed, Windows may show a SmartScreen prompt on first launch (click **More info → Run anyway**). You are welcome to inspect the full source code or build it yourself.
- **As-Is Notice**: Built as a personal workflow tool with AI assistance and shared freely under the MIT License. Provided "as-is" with casual maintenance—issues and PRs are welcome!

## Build from Source

Requires [Node.js](https://nodejs.org/) and [Rust](https://www.rust-lang.org/) (Tauri v2 prerequisites):

```bash
npm install
npm run tauri dev    # Run in dev mode
npm run tauri build  # Build release binary
```

## License

[MIT](./LICENSE)
