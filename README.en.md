# mdwell

[简体中文](README.md) · **English**

**A lightweight WYSIWYG Markdown editor that keeps your text safe.**

Type Markdown and see it rendered in place: headings, lists, tables, math and Mermaid diagrams appear right where you write, and the source shows up only when the cursor is on it. The installer is about 12 MB, built on the system WebKit — no bundled Chromium.

![mdwell screenshot](docs/images/screenshot.png)

**Highlights**

- **Lightweight**: Tauri v2 + Rust, with the core parser in Rust/WASM and no Electron runtime
- **WYSIWYG, with your source as the single source of truth**: the preview only changes how things look; saving writes your original text back without reformatting or changing the encoding
- **Good tables**: edit cells directly, add or remove rows and columns from the right-click menu, pick the size when inserting, press ⌘A twice to select the whole table
- **Won't lose your work**: autosave, external-change conflict detection, clear warnings for non-UTF-8 files (never silently overwritten with garbled text), a three-button confirmation when closing unsaved tabs
- **Multilingual UI**: 简体中文, 繁體中文, English, 日本語, 한국어, Español, Français, Deutsch, Português (Brasil), Русский — switch in the app; follows the system language by default
- **CJK-friendly**: IME input, GB18030 and other legacy encodings
- **Made for macOS**: native menus and ⌘ shortcuts, open from Finder, dark mode, PDF export through the system print panel

macOS first (Apple silicon and Intel, universal build).

## Memory usage

Opening the same ~53 KB Markdown document (headings, a table, math), idle for 60 seconds, measured as macOS physical footprint summed over every process of each app:

| App | Total memory |
|---|---|
| mdwell 0.1.4 | ~160 MB |
| MarkText 0.24.0 (Electron) | ~358 MB |

- Apple silicon Mac, current stable macOS, one run each. This is not a rigorous benchmark; numbers vary with document, version and system state.
- mdwell's figure includes the system WebKit processes it uses; with no large document open it idles at around 80 MB.
- For reference only — please re-measure yourself with `footprint <pid>` and add the processes up.

## Features

- **Live preview**: headings, bold/italic/strikethrough, inline code, links, quotes, lists and task lists, horizontal rules
- **Tables**: edit in place; add/remove rows and columns via right-click or the "＋" at the top right; choose rows × columns when inserting; press ⌘A twice inside a cell to select the whole table, Delete to remove it
- **Math**: inline `$…$` and block `$$…$$` (KaTeX)
- **Mermaid**: ```mermaid code blocks are rendered; click to go back to the source
- **Code blocks**: language labels and source editing
- **Images**: paste, drop or insert from the menu; saved to an `assets/` folder next to the document; shown in preview and in macOS print/PDF (keep exported HTML next to its `assets/` folder). https images in a document are loaded over the network when rendered
- **Tabs and autosave**: autosave 1.5 s after editing; conflict detection for external changes; the file's encoding (UTF-8/UTF-16/GB18030 …) and line endings are preserved
- **Editing**: find/replace, source mode, undo/redo (toolbar buttons + ⌘Z/⇧⌘Z, one character at a time), focus mode, typewriter mode
- **Files**: folder tree, outline, recent files, export to HTML, export to PDF (macOS print panel)
- **macOS integration**: native menus and ⌘ shortcuts, open from Finder (including a cold start), dark mode, IME
- **One-command update**: `npm run update:mac` pulls, builds, replaces `/Applications/mdwell.app` and reopens it

## Build from source (macOS)

You need:

- Xcode Command Line Tools
- Rust (the version is pinned in `rust-toolchain.toml`)
- Node.js 20.19+ (24 recommended)
- One-time build targets:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin wasm32-unknown-unknown
npm ci
npm run build:mac
```

Output:

- App: `target/universal-apple-darwin/release/bundle/macos/mdwell.app`
- Installer: `target/universal-apple-darwin/release/bundle/dmg/*.dmg`

Build logs and update details: [docs/MACOS.md](docs/MACOS.md) (Chinese).

## One-command update

From the repository root:

```bash
npm run update:mac
```

The script checks that the working tree is clean, pulls the latest code, installs dependencies if needed, builds, moves the old app to the Trash, installs the new one into `/Applications` and reopens it. Options: `--no-open`, `--force`, `--dry-run`. See [docs/MACOS.md](docs/MACOS.md).

## First launch (not notarized)

The installer is not signed with an Apple Developer ID and is not notarized. If Gatekeeper blocks the first launch:

1. Right-click the app in Finder → "Open" → confirm; or
2. Open "System Settings → Privacy & Security" and click "Open Anyway" at the bottom.

## Known limitations

- Quitting from the Dock menu, or logging out / shutting down, does not trigger the save confirmation — save before you quit.
- The app is not Developer ID signed or notarized; see above for the first launch.
- https images in a document are loaded over the network when rendered.
- Translations other than Simplified Chinese and English were produced with AI assistance; corrections are welcome via issues.

## License and third-party notices

- Released under the [MIT License](LICENSE)
- Third-party components and licenses: [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md)
