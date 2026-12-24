# mdwell

**简体中文** · [English](README.en.md)

**轻量、够用、不丢稿的 Markdown 所见即所得编辑器。**

输入 Markdown，当场就看到排好版的效果：标题、列表、表格、公式、Mermaid 图表都在原地渲染，光标移过去才露出源码。安装包约 12 MB，基于系统自带的 WebKit，不内置 Chromium。

![mdwell 截图](docs/images/screenshot.png)

**特色**

- **轻量**：Tauri v2 + Rust，核心解析用 Rust/WASM，无 Electron 运行时
- **所见即所得，源码始终是唯一数据源**：预览只影响显示，保存时写回原文，不重排、不改编码
- **表格好用**：单元格直接编辑，右键增删行列，插入时可选行列数，连按两次 ⌘A 选中整表
- **不丢稿**：自动保存、外部修改冲突检测、非 UTF-8 文件会提示且不会静默乱码覆盖、关闭前三键确认
- **多语言界面**：简体中文、繁體中文、English、日本語、한국어、Español、Français、Deutsch、Português (Brasil)、Русский，应用内切换，默认跟随系统
- **中文友好**：中文输入法、GB18030 等编码
- **为 macOS 打磨**：原生菜单与 ⌘ 快捷键、Finder 双击打开、深色模式、PDF 走系统打印面板

当前优先支持 macOS（Apple 芯片与 Intel 通用）。

## 内存占用

同样打开一篇约 53 KB 的 Markdown 文档（含标题、表格、公式），空闲 60 秒后，用 macOS 的物理内存占用（footprint）统计各软件全部相关进程的合计：

| 软件 | 内存合计 |
|---|---|
| mdwell 0.1.4 | 约 160 MB |
| MarkText 0.24.0（Electron） | 约 358 MB |

- 测试环境：Apple 芯片 Mac、macOS 最新稳定版，各测一次，不是严格基准，数字会随文档、版本和系统状态波动。
- mdwell 的数字包含它使用的系统 WebKit 进程；空闲、未打开大文档时约 80 MB。
- 仅作参考，欢迎自己复测：用 `footprint <进程号>` 逐个进程相加。

## 功能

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
- 简体中文和 English 之外的界面译文由 AI 辅助完成，欢迎通过 issue 指出问题。

## 许可证与第三方声明

- 本项目使用 [MIT License](LICENSE)
- 第三方组件与许可证见 [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md)
