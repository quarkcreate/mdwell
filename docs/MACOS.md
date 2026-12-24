# macOS 版准备与适配审查（2026-12-14）

> 背景：Windows 本机无法交叉编译 Tauri macOS 包。出包路线二选一：
> A) GitHub Actions `macos-14` runner 出 universal2 dmg（workflow 已备好）；
> B) 用户自有 Mac 上本地构建。
> **本文与相关代码尚未在 macOS 上实测**；Mac 侧功能验收由用户在 Mac 上完成。

## 已做适配（不依赖出包）

| 项 | 处理 |
|---|---|
| 红绿灯关闭（X） | 走 Tauri `WindowEvent::CloseRequested` → Rust `prevent_close` + `app-close-requested` → 前端 `requestExit`（与菜单退出同一链路，逐标签保存/放弃/取消） |
| Cmd+Q / 系统退出 | macOS 走 `RunEvent::ExitRequested`：未确认前 `prevent_exit` 并通知前端；确认后前端调用 `exit_app`（置 `ALLOW_EXIT` 后 `app.exit(0)`）。避免 Cmd+Q 绕过保存确认 |
| Finder 双击 .md | macOS 文件打开走 `RunEvent::Opened` → `open-file` 事件；不依赖 argv。`fileAssociations` 已配置 md/markdown |
| 全局菜单 | 窗口内自绘菜单栏继续使用；Tauri 默认 macOS App 菜单（Quit/Hide）保留。原生菜单未镜像全部应用命令——撤销/查找等请用窗口内菜单或快捷键（WKWebView 原生 Edit 菜单对 CM6 历史不一定生效，见风险） |
| WKWebView 中文 IME | 代码沿用组合期冻结装饰/回写（`view.composing` 与表格 `composing`）；**必须在真实 Mac + 系统拼音下人工回归** |
| universal2 | `npm run build:mac` = `tauri build --target universal-apple-darwin`；CI 安装 `aarch64-apple-darwin`、`x86_64-apple-darwin`、`wasm32-unknown-unknown` |
| Info.plist 最低版本 | `src-tauri/tauri.macos.conf.json`：`minimumSystemVersion = 10.15` |
| 签名 | ad-hoc（`signingIdentity: "-"`），未做 Developer ID 签名/公证 |
| dmg 打包 | macOS 专属配置：`targets: ["app","dmg"]`，dmg 窗口 660×400、应用到 180,170、Applications 到 480,170 |

## GitHub Actions（路线 A）

- 文件：`.github/workflows/macos-dmg.yml`（`workflow_dispatch` 手动触发）
- 产物：`mdwell_<version>_universal.dmg`、`mdwell.app.zip`、`SHA256SUMS.txt`
- 前提：代码推到 GitHub 仓库；无需签名 secrets（未签名构建）

## 用户自有 Mac（路线 B）

```bash
# 需要：Xcode Command Line Tools、Rust(stable)、Node 24
rustup target add aarch64-apple-darwin x86_64-apple-darwin wasm32-unknown-unknown
npm ci
npm run build:mac
# 产物：
# target/universal-apple-darwin/release/bundle/dmg/*.dmg
# target/universal-apple-darwin/release/bundle/macos/mdwell.app
```

## 未签名包首次运行

Gatekeeper 会拦截（「无法验证开发者」）。任选其一：

```bash
xattr -cr "/Applications/mdwell.app"
open "/Applications/mdwell.app"
```

或：右键 App →「打开」→ 弹窗再点「打开」。

## Mac 验收清单（用户执行）

1. 安装 dmg → 启动；双击 .md 用 mdwell 打开（文件关联）
2. 微软拼音/系统拼音：标题、粗体、列表、表格单元格内输入；候选窗跟随；组合期不丢字
3. 表格：富文本显示、点格编辑、右上角 `＋` 增删行列、无操作不改文件
4. 多标签自动保存：A 输入后立刻切 B，A 落盘
5. 退出：红绿灯 X 与 Cmd+Q 都弹保存确认；取消保留；保存后退出
6. 导出 HTML/PDF（打印对话框）；暗色模式；Retina 显示
7. 大文件/编码回退（GB18030 文件、UTF-16 BOM）

## 已知风险 / 未覆盖

- **未在 macOS 编译或运行过**：`ExitRequested`/`Opened` 分支、universal2、dmg、WKWebView IME 均待 Mac 实测
- 未签名/未公证：Gatekeeper 需手动绕过；企业分发需 Developer ID + notarization
- 原生全局菜单未镜像窗口内菜单；macOS 菜单栏 Edit 的撤销可能不作用于 CodeMirror 历史（建议用窗口内菜单/Ctrl+Z 等价快捷键）
- 红绿灯位置未自定义（使用系统标题栏；未做 `titleBarStyle: Overlay`）
- 未做 Mac App Store/沙箱、自动更新、`NSDocumentsFolderUsageDescription` 等隐私描述（当前仅读写用户主动选择/拖入的文件）
- 性能门槛（2MB 滚动、100KB 输入 p95）未在 Apple Silicon 实测

## 一键更新（本机）

在仓库根执行：`npm run update:mac`（拉取 → 打包 → 替换 `/Applications/mdwell.app` → 重新打开）。

- `npm run update:mac -- --no-open`：装完不自动打开
- `npm run update:mac -- --force`：已是最新提交也强制重新打包
- `npm run update:mac -- --dry-run`：只打印步骤，不拉取/打包/替换

前提：私有仓库拉取建议先 `gh auth login`（脚本用一次性凭据，不改 git 配置）；工作区有未提交改动会直接停止。旧版本会移到废纸篓保留，运行中的 App 会先请求正常退出（最多等 30 秒），构建日志在 `target/update-mac.log`。
