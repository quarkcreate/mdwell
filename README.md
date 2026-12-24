# mdwell

一款轻量的 Markdown 所见即所得编辑器：**Tauri v2 + CodeMirror 6 + Rust/WASM**。原始 Markdown 始终是唯一数据源，实时预览只影响显示、保存时写回原编码。当前优先支持 macOS。

## 功能

- **轻量**：安装包约 12 MB；基于系统自带的 WebKit，不内置 Chromium，不依赖 Node/Electron 运行时；核心解析用 Rust/WASM
- **实时预览**：标题、粗体/斜体/删除线、行内代码、链接、引用、列表/任务列表、分割线
- **表格**：单元格直接编辑；右键或右上角「＋」增删行列；插入时可选择行列数；单元格内连按两次 ⌘A 选中整表，Delete 删除整表
- **数学公式**：行内 `$…$` 与块级 `$$…$$`（KaTeX）
- **Mermaid**：```mermaid 代码块渲染，点击可回到源码编辑
- **代码块**：支持语言标签与源码编辑
- **图片**：粘贴、拖入或菜单插入，保存到文档旁的 `assets/`；预览与 macOS 打印/PDF 中可显示（导出 HTML 时请让页面与 `assets/` 保持相对位置）。文档中的 https 图片会在渲染时联网加载
- **多标签与自动保存**：编辑后 1.5 秒自动保存；外部修改冲突检测；保存编码（UTF-8/UTF-16/GB18030 等）与换行符保持不变
- **编辑**：查找/替换、源码模式、撤销/重做（工具栏按钮 + ⌘Z/⇧⌘Z，逐字回退）、专注模式、打字机模式
- **文件**：文件夹文件树、文档大纲、最近打开、导出 HTML、导出 PDF（macOS 原生打印面板）
- **macOS 集成**：原生菜单与 ⌘ 快捷键、Finder 双击打开（含冷启动）、深色模式、中文输入法
- **一键更新**：`npm run update:mac` 完成拉取 → 打包 → 替换 `/Applications/mdwell.app` → 重新打开

## 从源码构建（macOS）

需要：

- Xcode Command Line Tools
- Rust（仓库 `rust-toolchain.toml` 指定版本）
- Node.js 20.19+（推荐 24）
- 一次性添加编译目标：

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin wasm32-unknown-unknown
npm ci
npm run build:mac
```

产物：

- App：`target/universal-apple-darwin/release/bundle/macos/mdwell.app`
- 安装包：`target/universal-apple-darwin/release/bundle/dmg/*.dmg`

构建日志与一键更新细节见 [docs/MACOS.md](docs/MACOS.md)。

## 一键更新

在仓库根目录执行：

```bash
npm run update:mac
```

脚本会检查工作区是否干净、拉取最新代码、按需安装依赖并打包，把旧版本移到废纸篓后安装到 `/Applications`，最后重新打开。支持 `--no-open`、`--force`、`--dry-run`，详见 [docs/MACOS.md](docs/MACOS.md)。

## 首次打开（未公证）

安装包未做 Apple 开发者签名与公证。首次打开若被 Gatekeeper 拦截，可：

1. 在 Finder 中右键 App →「打开」→ 再次确认；或
2. 打开「系统设置 → 隐私与安全性」，在底部选择「仍要打开」。

## 已知限制

- Dock 右键「退出」或系统注销/关机不会触发保存确认，请先保存再退出。
- 应用未做 Developer ID 签名与公证，首次打开需按上面的方法放行。
- 文档中的 https 图片会在渲染时联网加载。

## 许可证与第三方声明

- 本项目使用 [MIT License](LICENSE)
- 第三方组件与许可证见 [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md)
